"""Phase 3 AI gateway tests (AI_PROVIDER_ARCHITECTURE §16).

Unit tests for routing, the privacy gate, retry/timeout, fallback,
structured validation, usage/cost, cancellation, and no-credential
behaviour. All provider calls go through the LABELLED FAKE providers in
tests/fakes.py — no real provider is ever called here.
"""
import asyncio

import pytest

from app.ai.base import AiRequest
from app.ai.errors import (
    AiAuthorisationRequiredError,
    AiCancelledError,
    AiEntitlementError,
    AiProviderError,
    AiValidationError,
    NotConfiguredError,
)
from app.ai.gateway import AiOrchestrationService
from app.ai.providers.anthropic import AnthropicProvider
from app.ai.providers.gemini import GeminiProvider
from app.ai.providers.local import LocalProvider
from app.ai.providers.openai import OpenAiProvider
from app.ai.schemas import RequirementExtractionResult
from app.ai.tasks import new_session
from app.core.config import Settings
from app.models.ai import AiUsageRecord
from tests.conftest import TestingSession
from tests.fakes import FakeProvider

VALID_EXTRACTION = {
    "requirements": [
        {"text": "The AHU shall maintain 22°C ±1°C.", "source_section": "Control",
         "category": "performance", "confidence": 0.9}
    ]
}


@pytest.fixture
def db():
    session = TestingSession()
    try:
        yield session
    finally:
        session.close()


def _settings(**overrides):
    base = {
        "ai_default_provider": "fake",
        "ai_max_attempts": 3,
        "ai_retry_base_seconds": 0.01,
        "ai_monthly_call_quota_per_org": 1000,
        "ai_fallback_providers": "",
        "ai_allow_repair_attempt": True,
    }
    base.update(overrides)
    return Settings(**base)


def _service(db, org, user, providers, **settings_overrides):
    # Default routing points at the first injected provider, so tests
    # route to the fake they injected without repeating the name.
    settings_overrides.setdefault("ai_default_provider", next(iter(providers)))
    return AiOrchestrationService(settings=_settings(**settings_overrides), providers=providers)


def _new_session(db, org, user, task_type="generate_text"):
    return new_session(db, organisation_id=org["id"], user_id=user["user"]["id"],
                       task_type=task_type)


def _usage_rows(db, session_id):
    return (
        db.query(AiUsageRecord)
        .filter_by(ai_session_id=session_id)
        .order_by(AiUsageRecord.created_at)
        .all()
    )


# ------------------------------------------------------------ no credentials
def test_health_reports_not_configured_without_credentials():
    health = AiOrchestrationService().get_health()
    assert health["status"] == "no_providers_configured"
    assert set(health["providers"]) == {"openai", "anthropic", "gemini", "local"}
    assert all(p["status"] == "not_configured" for p in health["providers"].values())


async def test_each_provider_raises_before_any_http_call():
    request = AiRequest(task_type="generate_text", prompt="hello",
                        organisation_id="org", user_id="user", ai_session_id="sess")
    for provider in (OpenAiProvider(), AnthropicProvider(), GeminiProvider(), LocalProvider()):
        assert provider.configured is False
        health = await provider.check_health()
        assert health.healthy is False and health.configured is False
        with pytest.raises(NotConfiguredError):
            await provider.generate_text(request)


def test_local_provider_rejects_non_http_base_url():
    with pytest.raises(ValueError):
        LocalProvider(base_url="not-a-url")
    with pytest.raises(ValueError):
        LocalProvider(base_url="ftp://example.com/models")
    assert LocalProvider(base_url="").configured is False
    assert LocalProvider(base_url="http://localhost:11434").configured is True


# ------------------------------------------------------------------- routing
def test_route_requires_a_configured_provider():
    service = AiOrchestrationService(settings=_settings(ai_default_provider=""))
    with pytest.raises(NotConfiguredError, match="No AI provider is configured"):
        service.route("generate_text")


def test_route_unknown_provider_raises():
    service = _service(None, None, None, {"fake": FakeProvider()})
    with pytest.raises(NotConfiguredError, match="Unknown AI provider"):
        service.route("generate_text", provider_pref="nope")


def test_route_explicit_preference_and_model_win():
    fakes = {"fake": FakeProvider(), "fake2": FakeProvider(name="fake2")}
    service = _service(None, None, None, fakes)
    provider, name, model, fallback = service.route("generate_text", provider_pref="fake2",
                                                    model_pref="custom-model")
    assert name == "fake2" and model == "custom-model" and fallback is False
    provider, name, model, _ = service.route("generate_text")
    assert name == "fake" and model == "fake-model"


def test_route_per_task_override_wins_over_default():
    fakes = {"fake": FakeProvider(), "fake2": FakeProvider(name="fake2")}
    service = _service(None, None, None, fakes,
                       ai_review_provider="fake2", ai_review_model="review-model")
    _, name, model, _ = service.route("review_requirements")
    assert (name, model) == ("fake2", "review-model")
    _, name, _, _ = service.route("generate_text")
    assert name == "fake"


# -------------------------------------------------------------- privacy gate
async def test_privacy_gate_blocks_external_send_with_zero_provider_calls(db, user_a, org):
    """§7.3: unauthorised external send → 422-equivalent error, NO provider
    call (asserted by the spy, not just by the status), session failed,
    no usage row."""
    fake = FakeProvider(name="openai")
    service = _service(db, org, user_a, {"openai": fake})
    session = _new_session(db, org, user_a)
    with pytest.raises(AiAuthorisationRequiredError):
        await service.run_call(db, session, task_type="generate_text", prompt="secret spec",
                               authorised=False, org_consent=False)
    assert fake.calls == []
    assert _usage_rows(db, session.id) == []
    db.refresh(session)
    assert session.status == "failed"
    assert "authorisation" in (session.error_message or "").lower()


async def test_privacy_gate_passes_with_org_consent(db, user_a, org):
    fake = FakeProvider(name="openai")
    service = _service(db, org, user_a, {"openai": fake})
    session = _new_session(db, org, user_a)
    response = await service.run_call(db, session, task_type="generate_text", prompt="hi",
                                      authorised=False, org_consent=True)
    assert response.text == "Fake provider response."
    assert len(fake.calls) == 1
    assert len(_usage_rows(db, session.id)) == 1


async def test_privacy_gate_passes_with_per_request_authorisation(db, user_a, org):
    fake = FakeProvider(name="anthropic")
    service = _service(db, org, user_a, {"anthropic": fake},
                       ai_default_provider="anthropic")
    session = _new_session(db, org, user_a)
    await service.run_call(db, session, task_type="generate_text", prompt="hi",
                           authorised=True, org_consent=False)
    assert len(fake.calls) == 1


async def test_privacy_gate_local_provider_needs_no_authorisation(db, user_a, org):
    fake = FakeProvider(name="local")
    service = _service(db, org, user_a, {"local": fake}, ai_default_provider="local")
    session = _new_session(db, org, user_a)
    await service.run_call(db, session, task_type="generate_text", prompt="hi",
                           authorised=False, org_consent=False)
    assert len(fake.calls) == 1


# --------------------------------------------------------------------- quota
async def test_quota_enforced(db, user_a, org):
    fake = FakeProvider(name="openai")
    service = _service(db, org, user_a, {"openai": fake}, ai_monthly_call_quota_per_org=1)
    first = _new_session(db, org, user_a)
    await service.run_call(db, first, task_type="generate_text", prompt="one",
                           authorised=True, org_consent=False)
    assert len(_usage_rows(db, first.id)) == 1
    second = _new_session(db, org, user_a)
    calls_before = len(fake.calls)
    with pytest.raises(AiEntitlementError, match="quota"):
        await service.run_call(db, second, task_type="generate_text", prompt="two",
                               authorised=True, org_consent=False)
    assert len(fake.calls) == calls_before  # no second provider call
    db.refresh(second)
    assert second.status == "failed"


# ----------------------------------------------------------- retry / timeout
async def test_retry_transient_then_success(db, user_a, org):
    fake = FakeProvider(name="openai", fail_category="transient", fail_times=2)
    service = _service(db, org, user_a, {"openai": fake})
    session = _new_session(db, org, user_a)
    response = await service.run_call(db, session, task_type="generate_text", prompt="hi",
                                      authorised=True, org_consent=False)
    assert response.text == "Fake provider response."
    assert len(fake.calls) == 3
    rows = _usage_rows(db, session.id)
    assert [r.status for r in rows] == ["failed", "failed", "success"]


async def test_no_retry_on_auth_error(db, user_a, org):
    fake = FakeProvider(name="openai", fail_category="auth_error", fail_times=5)
    service = _service(db, org, user_a, {"openai": fake})
    session = _new_session(db, org, user_a)
    with pytest.raises(AiProviderError) as excinfo:
        await service.run_call(db, session, task_type="generate_text", prompt="hi",
                               authorised=True, org_consent=False)
    assert excinfo.value.category == "auth_error"
    assert len(fake.calls) == 1
    db.refresh(session)
    assert session.status == "failed"


async def test_timeout_is_transient_and_retried(db, user_a, org):
    fake = FakeProvider(name="openai", delay_seconds=0.5)
    service = _service(db, org, user_a, {"openai": fake}, ai_max_attempts=2)
    session = _new_session(db, org, user_a)
    with pytest.raises(AiProviderError) as excinfo:
        await service.run_call(db, session, task_type="generate_text", prompt="hi",
                               authorised=True, org_consent=False, timeout_s=0.05)
    assert excinfo.value.category == "transient"
    assert len(fake.calls) == 2


# ------------------------------------------------------------------ fallback
async def test_fallback_approved_and_recorded(db, user_a, org):
    primary = FakeProvider(name="openai", fail_category="transient", fail_times=99)
    fallback = FakeProvider(name="fallback")
    service = _service(db, org, user_a, {"openai": primary, "fallback": fallback},
                       ai_fallback_providers="fallback")
    session = _new_session(db, org, user_a)
    response = await service.run_call(db, session, task_type="generate_text", prompt="hi",
                                      authorised=True, org_consent=False)
    assert response.provider == "fallback"
    assert len(primary.calls) == 3  # retries exhausted on the primary
    assert len(fallback.calls) == 1
    db.refresh(session)
    assert session.provider == "fallback" and session.fallback_used is True
    rows = _usage_rows(db, session.id)
    assert rows[-1].status == "fallback"
    assert rows[-1].provider == "fallback"


async def test_fallback_not_used_when_unapproved(db, user_a, org):
    primary = FakeProvider(name="openai", fail_category="transient", fail_times=99)
    fallback = FakeProvider(name="fallback")
    service = _service(db, org, user_a, {"openai": primary, "fallback": fallback},
                       ai_fallback_providers="")
    session = _new_session(db, org, user_a)
    with pytest.raises(AiProviderError):
        await service.run_call(db, session, task_type="generate_text", prompt="hi",
                               authorised=True, org_consent=False)
    assert fallback.calls == []


# --------------------------------------------------- structured validation
async def test_structured_validation_success(db, user_a, org):
    fake = FakeProvider(name="openai", structured=VALID_EXTRACTION)
    service = _service(db, org, user_a, {"openai": fake})
    session = _new_session(db, org, user_a, task_type="analyse_document")
    response = await service.run_call(
        db, session, task_type="analyse_document", prompt="extract",
        structured_schema=RequirementExtractionResult.model_json_schema(),
        structured_model=RequirementExtractionResult,
        authorised=True, org_consent=False)
    assert response.structured["requirements"][0]["text"].startswith("The AHU")


async def test_structured_validation_failure_fails_session_and_stores_nothing(db, user_a, org):
    fake = FakeProvider(name="openai", structured={"bogus": True})
    service = _service(db, org, user_a, {"openai": fake})
    session = _new_session(db, org, user_a, task_type="analyse_document")
    with pytest.raises(AiValidationError):
        await service.run_call(
            db, session, task_type="analyse_document", prompt="extract",
            structured_schema=RequirementExtractionResult.model_json_schema(),
            structured_model=RequirementExtractionResult,
            authorised=True, org_consent=False)
    db.refresh(session)
    assert session.status == "failed"
    assert session.result_json is None  # nothing invalid stored
    rows = _usage_rows(db, session.id)
    assert len(rows) == 2  # primary + one repair attempt
    assert all(r.status == "failed" for r in rows)


# -------------------------------------------------------------- usage / cost
async def test_usage_row_records_provider_model_cost(db, user_a, org):
    fake = FakeProvider(name="openai")
    service = _service(db, org, user_a, {"openai": fake})
    session = _new_session(db, org, user_a)
    await service.run_call(db, session, task_type="generate_text", prompt="hi",
                           authorised=True, org_consent=False, model_pref="gpt-4o-mini")
    rows = _usage_rows(db, session.id)
    assert len(rows) == 1
    row = rows[0]
    assert (row.provider, row.model, row.status) == ("openai", "gpt-4o-mini", "success")
    assert (row.prompt_tokens, row.completion_tokens, row.total_tokens) == (10, 20, 30)
    # (10 * 0.15 + 20 * 0.60) / 1_000_000 = 0.0000135, stored at the
    # NUMERIC(19,6) column precision as 0.000013 — an estimate, labelled as such.
    assert float(row.cost_estimate) == pytest.approx(0.000013)
    assert row.currency == "USD"


# -------------------------------------------------------------- cancellation
async def test_cancellation_marks_session_and_usage_cancelled(db, user_a, org):
    fake = FakeProvider(name="openai", delay_seconds=5.0)
    service = _service(db, org, user_a, {"openai": fake})
    session = _new_session(db, org, user_a)
    task = asyncio.create_task(
        service.run_call(db, session, task_type="generate_text", prompt="hi",
                         authorised=True, org_consent=False)
    )
    await asyncio.sleep(0.1)
    task.cancel()
    with pytest.raises(AiCancelledError):
        await task
    db.refresh(session)
    assert session.status == "cancelled"
    rows = _usage_rows(db, session.id)
    assert len(rows) == 1 and rows[0].status == "cancelled"


# ------------------------------------------- Phase 4: Gemini default (Step 0b)
def test_default_provider_is_gemini():
    """Md, 2026-12-09: the default AI provider is Gemini (config
    default only — no key). An unset model falls back to the Gemini
    adapter's built-in default model, gemini-3.5-flash-lite (Phase 5:
    changed from gemini-2.0-flash, which returns 404 "no longer
    available" for this new AI Studio project)."""
    settings = Settings()
    assert settings.ai_default_provider == "gemini"
    assert settings.ai_default_model == ""
    assert GeminiProvider().model == "gemini-3.5-flash-lite"


def test_health_reports_gemini_default_and_not_configured_without_key():
    """With no key, the gateway honestly reports Gemini as the default
    and `not_configured` — no provider call is made."""
    health = AiOrchestrationService().get_health()
    assert health["default_provider"] == "gemini"
    assert health["status"] == "no_providers_configured"
    assert health["providers"]["gemini"]["status"] == "not_configured"
    assert health["providers"]["gemini"]["model"] == "gemini-3.5-flash-lite"


def test_route_defaults_to_gemini_and_refuses_without_key():
    service = AiOrchestrationService()
    with pytest.raises(NotConfiguredError, match="gemini.*is not configured"):
        service.route("generate_text")
