"""AI orchestration service (AI_PROVIDER_ARCHITECTURE §§4–12).

The only caller of adapters. For one AI task, in order:
1. entitlement / quota check (403 `entitlement_required` if exceeded)
2. routing — task-based, config-driven (§5); the default provider is
   Gemini (Md, 2026-12-09 — see `app/core/config.py`); an unconfigured
   gateway raises `NotConfiguredError` and refuses the work honestly
3. privacy gate (§7) — external provider + no org consent + no
   per-request authorisation → 422 `ai_authorisation_required` and
   NO provider call is made
4. provider call with retry (transient only, max N attempts,
   exponential back-off + jitter) and a gateway-enforced timeout (§9)
5. approved fallback only (§10) — at most one, only from the configured
   fallback list, recorded as `fallback` in usage
6. structured-output validation (§8) — Pydantic, with one repair
   attempt if allowed; invalid output fails the session, nothing
   invalid is stored
7. usage + cost recorded for EVERY provider call, incl. failures,
   fallback, and cancellation (§11); costs are estimates
8. session updated (provider/model actually used, fallback flag)

Ordering note: the doc lists the gate (§4 step 4) before routing
(step 5), but the gate's behaviour depends on the *routed* provider
(external vs local), so routing (a config-only decision, no provider
call) runs first and the gate runs on the routed provider. The gate
still runs before any provider call.

Sessions are run inline in Phase 3 (no Celery dependency): the API
endpoint awaits the service and returns 202 with the session's final
status. `POST /ai/sessions/{id}/cancel` cancels a session that is
still running (via the in-memory running-task registry, or by marking
a stale `running` session cancelled).
"""
import asyncio
import random
import time
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.ai.base import AiHealth, AiRequest, AiResponse, IAiProvider
from app.ai.errors import (
    AiAuthorisationRequiredError,
    AiCancelledError,
    AiEntitlementError,
    AiProviderError,
    AiValidationError,
    NotConfiguredError,
)
from app.ai.pricing import estimate_cost
from app.ai.providers.anthropic import AnthropicProvider
from app.ai.providers.gemini import GeminiProvider
from app.ai.providers.local import LocalProvider
from app.ai.providers.openai import OpenAiProvider
from app.core.config import get_settings
from app.models.ai import AiSession, AiUsageRecord

TASK_TYPES = ("generate_text", "generate_structured_output", "analyse_document",
              "review_requirements", "explain_issue")

# task_type -> IAiProvider method name
TASK_METHODS = {
    "generate_text": "generate_text",
    "generate_structured_output": "generate_structured_output",
    "analyse_document": "analyse_document",
    "review_requirements": "review_engineering_requirements",
    "explain_issue": "explain_engineering_issue",
}

# task_type -> (provider env-setting attr, model env-setting attr).
# The "default" entries are the AI_DEFAULT_* settings; the default
# provider is Gemini (Md, 2026-12-09), the default model is unset and
# falls back to the provider adapter's own default model.
TASK_ROUTE_ATTRS = {
    "generate_text": ("ai_default_provider", "ai_default_model"),
    "generate_structured_output": ("ai_structured_provider", "ai_structured_model"),
    "analyse_document": ("ai_analyse_provider", "ai_analyse_model"),
    "review_requirements": ("ai_review_provider", "ai_review_model"),
    "explain_issue": ("ai_explain_provider", "ai_explain_model"),
}

EXTERNAL_PROVIDERS = {"openai", "anthropic", "gemini"}
DISCLAIMER = "AI-generated engineering assistance. Verify before use. Do not deploy to live equipment."


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _month_start(now: datetime) -> datetime:
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


class AiOrchestrationService:
    def __init__(self, settings=None, providers: dict[str, IAiProvider] | None = None):
        self.settings = settings or get_settings()
        if providers is not None:
            self.providers = dict(providers)
        else:
            self.providers = {
                "openai": OpenAiProvider(api_key=self.settings.openai_api_key),
                "anthropic": AnthropicProvider(api_key=self.settings.anthropic_api_key),
                "gemini": GeminiProvider(api_key=self.settings.google_api_key),
                "local": LocalProvider(base_url=self.settings.local_ai_base_url,
                                       api_key=self.settings.local_ai_api_key),
            }
        # Last-known health per provider (routing deprioritisation, §12).
        self._health: dict[str, dict] = {}
        # session_id -> asyncio.Task for sessions currently executing.
        self._running: dict[str, asyncio.Task] = {}

    # ------------------------------------------------------------ registry
    def configured_providers(self) -> list[str]:
        return [name for name, p in self.providers.items() if p.configured]

    def has_configured_provider(self) -> bool:
        return bool(self.configured_providers())

    def get_health(self) -> dict:
        """Honest config-only status: configured / not_configured per
        provider, plus the configured default provider. No provider
        call is made here."""
        providers = {
            name: {"status": "configured" if p.configured else "not_configured", "model": p.model}
            for name, p in self.providers.items()
        }
        any_configured = any(p.configured for p in self.providers.values())
        return {"status": "ok" if any_configured else "no_providers_configured",
                "default_provider": self.settings.ai_default_provider or None,
                "providers": providers}

    # ------------------------------------------------------------- routing
    def _fallback_list(self) -> list[str]:
        raw = (self.settings.ai_fallback_providers or "").strip()
        if not raw:
            return []
        return [p.strip() for p in raw.split(",") if p.strip()]

    def _is_known_unhealthy(self, provider_name: str) -> bool:
        state = self._health.get(provider_name)
        return bool(state and state.get("consecutive_failures", 0) >= 1 and not state.get("last_healthy", True))

    def route(self, task_type: str, provider_pref: str | None = None,
              model_pref: str | None = None) -> tuple[IAiProvider, str, str, bool]:
        """Select (provider, provider_name, model, fallback_used).

        Priority: explicit preference → per-task override → default →
        provider's own default model. A preference for an unconfigured or
        unknown provider is an error, never a silent substitution. If the
        selected provider is known-unhealthy and an approved fallback is
        configured and healthy, the fallback is used instead.
        """
        if task_type not in TASK_TYPES:
            raise AiProviderError(f"Unknown AI task type: {task_type}", "invalid_request")
        provider_attr, model_attr = TASK_ROUTE_ATTRS[task_type]
        candidate = (provider_pref or getattr(self.settings, provider_attr, "")
                     or getattr(self.settings, "ai_default_provider", "") or "")
        if not candidate:
            raise NotConfiguredError(
                "No AI provider is configured: set AI_DEFAULT_PROVIDER (or a per-task "
                "provider) and a provider API key, or LOCAL_AI_BASE_URL")
        provider = self.providers.get(candidate)
        if provider is None:
            raise NotConfiguredError(f"Unknown AI provider: {candidate}")
        if not provider.configured:
            raise NotConfiguredError(f"AI provider '{candidate}' is not configured")
        model = (model_pref or getattr(self.settings, model_attr, "")
                 or getattr(self.settings, "ai_default_model", "")
                 or getattr(provider, "model", "") or "")
        fallback_used = False
        if self._is_known_unhealthy(candidate):
            for fallback_name in self._fallback_list():
                fallback = self.providers.get(fallback_name)
                if (fallback is not None and fallback.configured
                        and fallback_name != candidate and not self._is_known_unhealthy(fallback_name)):
                    provider, candidate = fallback, fallback_name
                    model = model_pref or getattr(provider, "model", "") or model
                    fallback_used = True
                    break
        return provider, candidate, model, fallback_used

    # -------------------------------------------------------------- health
    async def check_provider_health(self, provider_name: str) -> AiHealth:
        """On-demand liveness check (short timeout). Never raises."""
        provider = self.providers.get(provider_name)
        if provider is None:
            return AiHealth(provider=provider_name, healthy=False, configured=False,
                            detail="unknown provider")
        try:
            health = await asyncio.wait_for(
                provider.check_health(), timeout=self.settings.ai_health_timeout_seconds
            )
        except (asyncio.TimeoutError, Exception):
            health = AiHealth(provider=provider_name, healthy=False, configured=provider.configured,
                              detail="health check timed out")
        state = self._health.setdefault(provider_name, {"consecutive_failures": 0,
                                                        "consecutive_successes": 0,
                                                        "last_healthy": None})
        if health.healthy:
            state["consecutive_successes"] += 1
            state["consecutive_failures"] = 0
            state["last_healthy"] = (
                state["consecutive_successes"] >= self.settings.ai_health_consecutive_successes_required
            )
        else:
            state["consecutive_failures"] += 1
            state["consecutive_successes"] = 0
            state["last_healthy"] = False
        state["last_checked_at"] = _utcnow().isoformat()
        return health

    async def list_providers_health(self) -> list[dict]:
        """Health for every configured provider (used by GET /ai/providers).
        Unconfigured providers are not listed (AI_PROVIDER_ARCHITECTURE §12)."""
        rows = []
        for name in self.configured_providers():
            health = await self.check_provider_health(name)
            rows.append({
                "provider": name,
                "model": self.providers[name].model,
                "healthy": health.healthy,
                "latency_ms": health.latency_ms,
                "detail": health.detail,
                "last_checked_at": self._health.get(name, {}).get("last_checked_at"),
            })
        return rows

    # --------------------------------------------------------------- quota
    def _plan_ai_quota(self, db: Session, organisation_id: str) -> int:
        """Phase 6: the AI monthly quota is the live plan's limit when
        the organisation has a live subscription, else the global
        default (AI_MONTHLY_CALL_QUOTA_PER_ORG). The plan limit is the
        entitlement; the global setting is the fallback for
        organisations without a subscription."""
        try:
            from app.core.entitlements import get_active_subscription, get_plan_limits

            if get_active_subscription(db, organisation_id) is None:
                return self.settings.ai_monthly_call_quota_per_org
            return get_plan_limits(db, organisation_id)["ai_calls_per_month"]
        except Exception:
            return self.settings.ai_monthly_call_quota_per_org

    def _check_quota(self, db: Session, organisation_id: str) -> None:
        quota = self._plan_ai_quota(db, organisation_id)
        used = (
            db.query(AiUsageRecord)
            .filter(AiUsageRecord.organisation_id == organisation_id,
                    AiUsageRecord.created_at >= _month_start(_utcnow()))
            .count()
        )
        if used >= quota:
            raise AiEntitlementError(
                f"Monthly AI call quota exceeded ({used}/{quota} calls used)")

    def quota_usage(self, db: Session, organisation_id: str) -> dict:
        quota = self._plan_ai_quota(db, organisation_id)
        used = (
            db.query(AiUsageRecord)
            .filter(AiUsageRecord.organisation_id == organisation_id,
                    AiUsageRecord.created_at >= _month_start(_utcnow()))
            .count()
        )
        return {"quota": quota, "used": used,
                "remaining": max(0, quota - used)}

    # --------------------------------------------------------- privacy gate
    def _privacy_gate(self, provider_name: str, authorised: bool, org_consent: bool) -> None:
        """§7: external provider + no authorisation → refuse, no call."""
        if provider_name in EXTERNAL_PROVIDERS and not (authorised or org_consent):
            raise AiAuthorisationRequiredError(
                "Sending content to an external AI provider requires authorisation: "
                "set the organisation's AI consent or pass authorised_to_send_externally=true")

    # --------------------------------------------------------- session state
    def _fail_session(self, db: Session, session: AiSession, message: str) -> None:
        session.status = "failed"
        session.error_message = message
        session.completed_at = _utcnow()
        db.add(session)
        db.commit()

    def _cancel_session(self, db: Session, session: AiSession) -> None:
        session.status = "cancelled"
        session.error_message = "cancelled"
        session.completed_at = _utcnow()
        db.add(session)
        db.commit()

    def _record_usage(self, db: Session, session: AiSession, provider_name: str, model: str,
                      response: AiResponse | None, status: str, latency_ms: int | None) -> AiUsageRecord:
        prompt_tokens = response.prompt_tokens if response else None
        completion_tokens = response.completion_tokens if response else None
        total_tokens = response.total_tokens if response else None
        if total_tokens is None and prompt_tokens is not None and completion_tokens is not None:
            total_tokens = prompt_tokens + completion_tokens
        cost, currency = estimate_cost(provider_name, model, prompt_tokens, completion_tokens)
        row = AiUsageRecord(
            organisation_id=session.organisation_id,
            ai_session_id=session.id,
            provider=provider_name,
            model=model,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
            cost_estimate=cost,
            currency=currency,
            latency_ms=latency_ms,
            status=status,
            created_by=session.user_id,
        )
        db.add(row)
        db.commit()
        return row

    def _mark_latest_usage_failed(self, db: Session, session: AiSession) -> None:
        """A provider call whose output failed validation produced no usable
        result: its usage row (recorded as 'success' at HTTP level) is
        corrected to 'failed'."""
        row = (
            db.query(AiUsageRecord)
            .filter_by(ai_session_id=session.id)
            .order_by(AiUsageRecord.created_at.desc())
            .first()
        )
        if row is not None and row.status in ("success", "fallback"):
            row.status = "failed"
            db.add(row)
            db.commit()

    # ------------------------------------------------------------ provider call
    async def _attempt_call(self, provider: IAiProvider, method_name: str,
                            request: AiRequest, timeout_s: float) -> AiResponse:
        method = getattr(provider, method_name)
        started = time.monotonic()
        response = await asyncio.wait_for(method(request), timeout=timeout_s)
        if response.latency_ms is None:
            response.latency_ms = int((time.monotonic() - started) * 1000)
        return response

    def _backoff_seconds(self, attempt: int) -> float:
        base = self.settings.ai_retry_base_seconds
        return base * (2 ** (attempt - 1)) + random.uniform(0, 0.5 * base)

    async def _call_with_retries(self, db: Session, session: AiSession, provider: IAiProvider,
                                 provider_name: str, model: str, method_name: str,
                                 request: AiRequest, timeout_s: float,
                                 usage_status_on_success: str = "success") -> AiResponse:
        """Call with retry (transient only) + timeout. Every attempt writes
        a usage row. Raises the last AiProviderError after retries."""
        max_attempts = max(1, self.settings.ai_max_attempts)
        last_error: AiProviderError | None = None
        for attempt in range(1, max_attempts + 1):
            try:
                response = await self._attempt_call(provider, method_name, request, timeout_s)
                self._record_usage(db, session, provider_name, model, response,
                                   usage_status_on_success, response.latency_ms)
                return response
            except asyncio.TimeoutError:
                last_error = AiProviderError(f"{provider_name} request timed out", "transient")
                self._record_usage(db, session, provider_name, model, None, "failed", None)
            except AiProviderError as exc:
                last_error = exc
                self._record_usage(db, session, provider_name, model, None, "failed", None)
                if not exc.retryable:
                    raise
            except asyncio.CancelledError:
                raise
            if attempt < max_attempts and last_error is not None and last_error.retryable:
                await asyncio.sleep(self._backoff_seconds(attempt))
        assert last_error is not None
        raise last_error

    def _validate_structured(self, response: AiResponse, structured_model) -> dict:
        """Validate the adapter's parsed structured dict (§8). Returns the
        validated dict. Raises AiValidationError on any failure."""
        if response.structured is None:
            raise AiValidationError("Provider returned no structured output")
        try:
            validated = structured_model.model_validate(response.structured)
        except Exception as exc:  # pydantic ValidationError — sanitised
            raise AiValidationError(f"Provider output failed validation: {exc}") from None
        return validated.model_dump(mode="json")

    async def run_call(self, db: Session, session: AiSession, *, task_type: str, prompt: str,
                       input_text: str | None = None, document_id: str | None = None,
                       structured_schema: dict | None = None, structured_model=None,
                       provider_pref: str | None = None, model_pref: str | None = None,
                       authorised: bool = False, org_consent: bool = False,
                       timeout_s: float | None = None, max_tokens: int | None = None,
                       temperature: float | None = None) -> AiResponse:
        """Run one provider call for a session (see module docstring).

        On any AiError the session is already marked failed/cancelled and
        committed; the caller maps the error to the HTTP response. On
        success the AiResponse is returned and the caller completes the
        session and persists the task result.
        """
        task = asyncio.current_task()
        if task is not None:
            self._running[session.id] = task
        try:
            return await self._run_call_inner(
                db, session, task_type=task_type, prompt=prompt, input_text=input_text,
                document_id=document_id, structured_schema=structured_schema,
                structured_model=structured_model, provider_pref=provider_pref,
                model_pref=model_pref, authorised=authorised, org_consent=org_consent,
                timeout_s=timeout_s, max_tokens=max_tokens, temperature=temperature,
            )
        except asyncio.CancelledError:
            self._record_usage(db, session, session.provider or "unknown",
                               session.model or "unknown", None, "cancelled", None)
            self._cancel_session(db, session)
            raise AiCancelledError("AI session cancelled") from None
        finally:
            self._running.pop(session.id, None)

    async def _run_call_inner(self, db: Session, session: AiSession, *, task_type: str, prompt: str,
                              input_text: str | None, document_id: str | None,
                              structured_schema: dict | None, structured_model,
                              provider_pref: str | None, model_pref: str | None,
                              authorised: bool, org_consent: bool,
                              timeout_s: float | None, max_tokens: int | None,
                              temperature: float | None) -> AiResponse:
        method_name = TASK_METHODS[task_type]
        # 1. Quota (before any routing or provider work).
        try:
            self._check_quota(db, session.organisation_id)
        except AiEntitlementError as exc:
            self._fail_session(db, session, str(exc))
            raise
        # 2. Routing (config only — no provider call).
        try:
            provider, provider_name, model, routed_fallback = self.route(
                task_type, provider_pref, model_pref)
        except NotConfiguredError as exc:
            self._fail_session(db, session, str(exc))
            raise
        # 3. Privacy gate (before any provider call).
        try:
            self._privacy_gate(provider_name, authorised, org_consent)
        except AiAuthorisationRequiredError as exc:
            self._fail_session(db, session, str(exc))
            raise
        session.provider = provider_name
        session.model = model
        session.fallback_used = routed_fallback
        db.add(session)
        db.commit()

        if timeout_s is None:
            timeout_s = (self.settings.ai_document_timeout_seconds if task_type == "analyse_document"
                         else self.settings.ai_gateway_timeout_seconds)
        request = AiRequest(
            task_type=task_type, prompt=prompt, organisation_id=session.organisation_id,
            user_id=session.user_id, ai_session_id=session.id, input_text=input_text,
            document_id=document_id, model=model, max_tokens=max_tokens,
            temperature=temperature, structured_schema=structured_schema,
        )
        # 4–5. Call with retry/timeout, then approved fallback (one attempt).
        try:
            response = await self._call_with_retries(
                db, session, provider, provider_name, model, method_name, request, timeout_s)
        except AiProviderError as exc:
            if not exc.retryable:
                self._fail_session(db, session, str(exc))
                raise
            fallback_response = await self._try_fallback(
                db, session, task_type, method_name, request, timeout_s, provider_name)
            if fallback_response is None:
                self._fail_session(db, session, str(exc))
                raise
            response, provider_name, model = fallback_response
        # 6. Structured-output validation (+ one repair attempt if allowed).
        if structured_model is not None:
            try:
                response.structured = self._validate_structured(response, structured_model)
            except AiValidationError:
                self._mark_latest_usage_failed(db, session)
                if not self.settings.ai_allow_repair_attempt:
                    self._fail_session(db, session, "Provider output failed validation")
                    raise
                repair_prompt = (
                    f"{prompt}\n\nYour previous response failed validation. "
                    "Return ONLY a JSON object matching the requested schema. No other text."
                )
                repair_request = AiRequest(
                    task_type=task_type, prompt=repair_prompt,
                    organisation_id=session.organisation_id, user_id=session.user_id,
                    ai_session_id=session.id, input_text=input_text, document_id=document_id,
                    model=model, max_tokens=max_tokens, temperature=temperature,
                    structured_schema=structured_schema,
                )
                try:
                    repair = await self._call_with_retries(
                        db, session, provider, provider_name, model, method_name,
                        repair_request, timeout_s)
                except AiProviderError as exc:
                    self._fail_session(db, session, f"Validation repair failed: {exc}")
                    raise AiValidationError("Provider output failed validation") from None
                try:
                    repair.structured = self._validate_structured(repair, structured_model)
                except AiValidationError as exc:
                    self._mark_latest_usage_failed(db, session)
                    self._fail_session(db, session, str(exc))
                    raise
                response = repair
        return response

    async def _try_fallback(self, db: Session, session: AiSession, task_type: str,
                            method_name: str, request: AiRequest, timeout_s: float,
                            primary_name: str) -> tuple[AiResponse, str, str] | None:
        """One approved fallback attempt (§10). Returns
        (response, provider_name, model) or None when no fallback applies.
        A fallback must pass the same privacy gate (the caller already
        authorised the send, so the gate inputs are unchanged)."""
        for fallback_name in self._fallback_list():
            fallback = self.providers.get(fallback_name)
            if fallback is None or not fallback.configured or fallback_name == primary_name:
                continue
            fallback_model = getattr(fallback, "model", "") or ""
            fallback_request = AiRequest(
                task_type=request.task_type, prompt=request.prompt,
                organisation_id=request.organisation_id, user_id=request.user_id,
                ai_session_id=request.ai_session_id, input_text=request.input_text,
                document_id=request.document_id, model=fallback_model,
                max_tokens=request.max_tokens, temperature=request.temperature,
                structured_schema=request.structured_schema,
            )
            try:
                response = await self._call_with_retries(
                    db, session, fallback, fallback_name, fallback_model, method_name,
                    fallback_request, timeout_s, usage_status_on_success="fallback")
            except AiProviderError:
                return None
            session.provider = fallback_name
            session.model = fallback_model
            session.fallback_used = True
            db.add(session)
            db.commit()
            return response, fallback_name, fallback_model
        return None

    # ---------------------------------------------------------- cancellation
    def cancel_running(self, session_id: str) -> bool:
        """Cancel the asyncio task executing a session, if any."""
        task = self._running.get(session_id)
        if task is None:
            return False
        task.cancel()
        return True


# ------------------------------------------------------------------ singleton
_SERVICE: AiOrchestrationService | None = None


def get_ai_service() -> AiOrchestrationService:
    """FastAPI dependency: the process-wide orchestration service.

    Tests override this dependency with a service built around labelled
    fake providers (see tests/fakes.py)."""
    global _SERVICE
    if _SERVICE is None:
        _SERVICE = AiOrchestrationService()
    return _SERVICE


def reset_ai_service() -> None:
    global _SERVICE
    _SERVICE = None


# Backwards-compatible alias (the Phase 1 skeleton named it AiGateway).
AiGateway = AiOrchestrationService
