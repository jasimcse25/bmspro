# BMS Engineering Pro AI — AI Provider Architecture

| Field | Value |
|---|---|
| **Date** | 2026-12-09 |
| **Status** | Phase 4 — Implemented (backend, 2026-12-09; frontend is a sibling workstream — see `IMPLEMENTATION_STATUS.md`) |
| **Version** | 0.3.0 (Phase 4) |
| **Companion docs** | `FINAL_ARCHITECTURE.md` (product/stack), `DATABASE_SCHEMA.md` (`ai_sessions`, `ai_usage_records`), `API_SPECIFICATION.md` (§28 AI endpoints), `TENANT_SECURITY_DESIGN.md` (privacy, audit, isolation) |

> **Two rules govern everything in this document:**
>
> 1. **All AI calls go through the central gateway.** No module and no frontend calls a provider directly.
> 2. **AI output is unverified engineering assistance until a human reviews it.** It is never an approved engineering deliverable, and no AI-generated control logic is ever deployed to live equipment.

---

## Table of Contents

1. [Overview and Principles](#1-overview-and-principles)
2. [The `IAiProvider` Interface](#2-the-iaiprovider-interface)
3. [Adapters](#3-adapters)
4. [Orchestration Service](#4-orchestration-service)
5. [Routing Rules and Model Selection](#5-routing-rules-and-model-selection)
6. [Credential Handling](#6-credential-handling)
7. [Privacy and Authorisation Gate](#7-privacy-and-authorisation-gate)
8. [Structured-Output Validation](#8-structured-output-validation)
9. [Retry, Timeout, Cancellation, and Error Reporting](#9-retry-timeout-cancellation-and-error-reporting)
10. [Fallback Rules](#10-fallback-rules)
11. [Usage and Cost Tracking](#11-usage-and-cost-tracking)
12. [Health Checks](#12-health-checks)
13. [AI Sessions and the API Surface](#13-ai-sessions-and-the-api-surface)
14. [Human Review and Disclaimers](#14-human-review-and-disclaimers)
15. [What AI Must Never Do](#15-what-ai-must-never-do)
16. [Testing the Gateway](#16-testing-the-gateway)
17. [Phase 3 Implementation Notes](#17-phase-3-implementation-notes)

---

## 1. Overview and Principles

```
  Frontend (Next.js) ──► FastAPI /api/v1/ai ──► AI module (gateway)
                                                    │
                          ┌─────────────────────────┼─────────────────────────┐
                          │ Orchestration service   │                         │
                          │  • routing              │                         │
                          │  • privacy gate         │                         │
                          │  • validation           │                         │
                          │  • retry / timeout      │                         │
                          │  • fallback (approved)  │                         │
                          │  • usage / cost         │                         │
                          └────────────┬────────────┘                         │
                                       │ IAiProvider (one interface,
                                       │  four adapters)
              ┌────────────────────────┼────────────────────────┐
              ▼                        ▼                        ▼
     OpenAI adapter        Anthropic adapter        Google Gemini adapter
              │                        │                        │
              └────────────────────────┼────────────────────────┘
                                       ▼
                        OpenAI-compatible local adapter
                        (optional, self-hosted endpoint)
```

**Principles:**

1. **Single entry point.** The `ai` module owns every provider interaction. Other modules request AI work through the orchestration service (in-process call) or through the `/api/v1/ai` endpoints — never by importing a provider SDK.
2. **Provider-agnostic core.** Business logic depends on `IAiProvider`, not on any vendor SDK. Swapping or adding a provider is an adapter change, not a core change.
3. **Config-driven routing.** Which provider/model serves which task is configuration (per deployment + per-organisation allowlist), not hard-coded branching in every call site.
4. **No credentials outside the backend.** Provider credentials are resolved server-side (see §6) and never leave the backend process.
5. **Authorisation before transmission.** Confidential content is never sent to an external provider without authorisation (§7).
6. **Validated output.** Structured output is validated against a Pydantic schema before it is stored or returned (§8). Unvalidated provider JSON is never trusted.
7. **Observable cost.** Every call records tokens, latency, and estimated cost (§11), tied to an `ai_session` and an organisation, so usage can be billed, limited, and audited.
8. **Human in the loop.** AI output is labelled unverified (§14) and must be reviewed before it becomes an engineering artefact (requirement, sequence, or any deliverable).

---

## 2. The `IAiProvider` Interface

Every adapter implements this interface. The interface is defined in the backend `ai` module (e.g. `apps/api/app/modules/ai/providers/base.py`). Method names below are the **contract** — adapters, the orchestration service, tests, and the API all use these names. Signatures are given in Python (the backend language); the semantics are language-independent.

```python
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Optional
from uuid import UUID


@dataclass
class AiRequest:
    """One provider call. Carried through the gateway; never contains credentials."""
    task_type: str                      # e.g. "generate_text", "analyse_document"
    prompt: str                         # The (sanitised) prompt / instruction
    input_text: Optional[str] = None    # Source text (document extract, requirements, issue)
    document_id: Optional[UUID] = None  # Source document, if any
    organisation_id: UUID               # Tenant — always set
    user_id: UUID                       # Requesting user — always set
    ai_session_id: UUID                 # Session this call belongs to — always set
    model: Optional[str] = None         # Explicit model override (routing may override)
    max_tokens: Optional[int] = None
    temperature: Optional[float] = None
    structured_schema: Optional[dict[str, Any]] = None  # JSON Schema for structured output
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass
class AiResponse:
    """One provider response. `raw` is retained only server-side for debugging."""
    text: str                           # Primary text output
    structured: Optional[dict[str, Any]] = None  # Parsed structured output, if requested
    provider: str                       # e.g. "openai"
    model: str                          # Actual model used
    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None
    total_tokens: Optional[int] = None
    latency_ms: Optional[int] = None
    finish_reason: Optional[str] = None
    raw: Optional[dict[str, Any]] = None  # Raw provider payload (server-side only; never returned to the client)


@dataclass
class AiHealth:
    provider: str
    healthy: bool
    latency_ms: Optional[int] = None
    detail: Optional[str] = None        # Short, non-sensitive detail (no credentials)
```

```python
class IAiProvider(ABC):
    """Interface every AI provider adapter must implement."""

    provider_name: str  # e.g. "openai", "anthropic", "gemini", "local"

    @abstractmethod
    async def check_health(self) -> AiHealth:
        """Lightweight liveness check (e.g. list-models / a minimal call).
        Must not send customer content and must complete quickly (short timeout).
        Must never raise for an unhealthy provider — return AiHealth(healthy=False)."""
        ...

    @abstractmethod
    async def generate_text(self, request: AiRequest) -> AiResponse:
        """Free-text generation. Used for drafting, summarising, and explanation
        where no strict schema is required."""
        ...

    @abstractmethod
    async def generate_structured_output(
        self, request: AiRequest
    ) -> AiResponse:
        """Generation constrained to `request.structured_schema` (JSON Schema).
        The adapter must use the provider's structured-output / JSON mode where
        supported, and must always return `structured` as a parsed dict.
        The gateway validates `structured` against the Pydantic model (§8)."""
        ...

    @abstractmethod
    async def analyse_document(self, request: AiRequest) -> AiResponse:
        """Analyse a document's extracted text (`request.input_text`, with
        `request.document_id` for audit). Returns a structured summary /
        extraction. The gateway enforces the privacy gate (§7) before calling
        this method for an external provider."""
        ...

    @abstractmethod
    async def review_engineering_requirements(
        self, request: AiRequest
    ) -> AiResponse:
        """Review a set of requirements (passed as structured text in
        `request.input_text`). Returns findings: gaps, conflicts, ambiguities,
        and suggestions — as structured output where a schema is supplied.
        Findings are advisory; they do not change requirement status."""
        ...

    @abstractmethod
    async def explain_engineering_issue(
        self, request: AiRequest
    ) -> AiResponse:
        """Explain an engineering issue (QA/QC issue, alarm, test failure, or a
        free-text description in `request.input_text`) in plain language, with
        likely causes and suggested next steps. Explanations are advisory only."""
        ...
```

### 2.1 Contract rules

- **All six methods are required** on every adapter, including the local adapter. An adapter that cannot meaningfully implement a method raises a documented `AiProviderNotSupportedError` for that method (which the gateway treats as a routing failure, not as a success with empty output).
- **Methods are `async`.** Adapters must not block the event loop; SDK calls run in a thread pool or via the SDK's async client.
- **No credentials in `AiRequest` / `AiResponse`.** Credentials are resolved inside the adapter from the credential store (§6) at call time.
- **No customer content in exceptions.** Provider errors are sanitised before they reach logs or the API (see §9).
- **Cancellation:** every method must accept cancellation (via the asyncio task / a cancellation token passed in `request.metadata` by the gateway) and stop promptly; a cancelled call records `status='cancelled'` in usage (§11).
- **Timeouts are enforced by the gateway** (§9), not left to provider defaults.

---

## 3. Adapters

| Adapter | Provider | Notes |
|---|---|---|
| `OpenAiProvider` | OpenAI | Uses the official OpenAI SDK / HTTP API. Structured output via the provider's JSON/structured-output mode where available. |
| `AnthropicProvider` | Anthropic | Uses the official Anthropic SDK / HTTP API. |
| `GeminiProvider` | Google Gemini | Uses the official Google SDK / HTTP API. |
| `LocalCompatibleProvider` | OpenAI-compatible local endpoint | Optional. Points at a self-hosted / on-prem OpenAI-compatible endpoint (base URL + optional key from deployment config). Implements the same `IAiProvider` interface. It is **not** an external provider for the privacy gate (§7), but its availability, model list, and data handling are the deployer's responsibility. |

### 3.1 Adapter rules

- Each adapter lives in its own module (`providers/openai.py`, `providers/anthropic.py`, `providers/gemini.py`, `providers/local.py`) and depends only on `IAiProvider`, the credential resolver, and its vendor SDK.
- Adapters translate provider-specific errors into the gateway's error taxonomy (§9) — they never leak a vendor SDK exception type to callers.
- Adapters do **not** decide routing, fallback, or authorisation. Those are gateway responsibilities.
- Adapters do **not** read the database directly (except through the credential resolver). They receive everything they need in `AiRequest`.
- A new provider is added by implementing `IAiProvider` + registering it in the provider registry. No other module changes.

### 3.2 Provider registry

The gateway holds a registry: `provider_name → adapter instance` (constructed at startup from deployment config). Only providers present in config are registered; an unconfigured provider is not callable. The API's `GET /api/v1/ai/providers` lists only registered providers (see `API_SPECIFICATION.md` §28).

---

## 4. Orchestration Service

The orchestration service (`AiOrchestrationService`, in the `ai` module) is the only caller of adapters. Its responsibilities, in order for a single AI task:

```
1. Receive task (from an API endpoint or another module's service)
2. Create / load the ai_session (DATABASE_SCHEMA.md §12.1)
3. Check entitlements (AI quota / enabled feature) — deny with 403 entitlement_required if exceeded
4. Run the privacy gate (§7) — refuse (422) before any provider call if authorisation is missing
5. Route: select provider + model (§5)
6. Build the AiRequest (prompt assembly, input sanitisation, schema attachment)
7. Call the adapter with retry / timeout / cancellation (§9)
8. On failure: approved fallback (§10) or report the error
9. Validate structured output (§8)
10. Record usage / cost (§11) for every provider call (success, failure, fallback, cancellation)
11. Update the ai_session (status, output summary, provider/model actually used)
12. Return the result, labelled unverified (§14)
```

The service is also responsible for:

- **Prompt assembly:** combining the task instruction, the input, and any retrieved context into the prompt. Prompts are versioned (a prompt-template version is recorded on the session) so results are reproducible and regressions are traceable. Prompt templates live in the `ai` module, not scattered across call sites.
- **Input sanitisation:** stripping or truncating inputs that exceed the model's context or the deployment's limits; never including credentials, tokens, or unrelated tenants' data in a prompt.
- **Session lifecycle:** `running → completed | failed | cancelled`. A session is never left `running` after its task ends; a watchdog / timeout marks stale sessions `failed`.
- **Concurrency:** per-organisation concurrency limits (deployment config) so one tenant cannot starve others.

---

## 5. Routing Rules and Model Selection

Routing is **task-based** and **config-driven**. The rules below are the Phase 0 baseline; the exact provider/model table is deployment config, fixed at Phase 3 launch (see `FINAL_ARCHITECTURE.md` §18, question 3).

### 5.1 Task → provider mapping (baseline)

| Task (`task_type` / `IAiProvider` method) | Routing consideration |
|---|---|
| `generate_text` | Default provider; cheapest model that meets the quality bar for drafting. |
| `generate_structured_output` | Provider/model with the strongest structured-output support. If the routed provider lacks reliable structured output, route to one that has it — do not silently return unvalidated JSON. |
| `analyse_document` | Provider/model with the largest context window needed for the document size; long documents are chunked by the gateway, not sent whole beyond the limit. |
| `review_engineering_requirements` | Provider/model configured for reasoning/review quality; structured output preferred. |
| `explain_engineering_issue` | Default provider; low-latency model preferred (interactive use). |

### 5.2 Routing inputs (in priority order)

1. **Organisation allowlist:** the organisation's entitlements / deployment config may restrict which providers/models that org may use (Enterprise: dedicated credentials may imply a single provider). A request for a disallowed provider is rejected, not silently rerouted to a disallowed one.
2. **Task requirements:** structured output, context length, latency.
3. **Explicit caller preference:** `POST /api/v1/ai/sessions` accepts an optional `provider`/`model` *preference*. It is a preference, not a command: the gateway may override it for task requirements, allowlist, health, or quota — and records the provider/model actually used on the session.
4. **Health:** an unhealthy provider (failing `check_health` or recent failures) is deprioritised (see §12).
5. **Cost:** among equally suitable providers, the cheaper configured option is preferred. Cost is a tie-breaker, never a reason to send confidential content to an unauthorised provider.

**Default provider (Phase 4, decided by Md 2026-12-09): Gemini.** When no per-task override and no per-request preference applies, routing uses `AI_DEFAULT_PROVIDER` (default `gemini`); when no model is configured (`AI_DEFAULT_MODEL` empty), the routed provider's adapter default applies — for Gemini that is `gemini-3.5-flash-lite` (built into `app/ai/providers/gemini.py`, not hardcoded in config). **Phase 5 (2026-12-09): the built-in default changed from `gemini-2.0-flash`** — verified live 404 "no longer available" for this new AI Studio project (`gemini-2.5-flash` is likewise 404, "no longer available to new users"); Google's recommendation for new users is `gemini-3.5-flash-lite`, verified live via `generateContent` (HTTP 200, correct reply). Md can change the model later with one `AI_DEFAULT_MODEL` config line. With no `GOOGLE_API_KEY` the default route refuses honestly with `NotConfiguredError` ("AI provider 'gemini' is not configured") and no provider call is made.

### 5.3 Model selection

- Models are named in deployment config (e.g. `AI_DEFAULT_MODEL`, `AI_STRUCTURED_MODEL`, per-task overrides). Model names are **not** hard-coded in call sites.
- If a configured model is retired by the provider, the gateway fails that route with a clear error (and the approved fallback, §10) rather than silently substituting a different model and recording the wrong one.
- The model actually used is recorded on the `ai_session` and on every `ai_usage_records` row.

---

## 6. Credential Handling

- **Storage:** Provider API keys / credentials live in **environment variables or a secret store** (deployment decision — see `DEPLOYMENT_ARCHITECTURE.md`), resolved server-side at startup / call time. They are **never** in the repo, never in the frontend, never in a database column in plaintext, and never in logs.
- **Per-deployment resolution:** SaaS uses platform-managed credentials. Enterprise Private Cloud uses **dedicated AI credentials** (the customer's own provider keys or a dedicated platform sub-account), resolved from that deployment's secret store.
- **Per-organisation credentials (future):** v1 does not store per-organisation provider keys in the database. If that is ever required, it needs a dedicated encrypted-credential design and a security review — do not add a `provider_api_key` column ad hoc.
- **Access:** Only the adapter (via the credential resolver) reads the credential, in the backend process. No API endpoint returns a credential or a credential's existence beyond "provider X is configured" (the health endpoint's `healthy` flag).
- **Rotation:** Credentials are rotatable without a code deploy (restart / reload of config). Rotation is an operational task (see `DEPLOYMENT_ARCHITECTURE.md`).
- **Local adapter:** its base URL and optional key come from deployment config (`AI_LOCAL_BASE_URL`, `AI_LOCAL_API_KEY`). The base URL must be an explicit allowlisted value, not a client-supplied URL.

### 6.1 Explicit proxy config (Phase 6, 2026-12-09)

Provider HTTP clients are built with `trust_env=False` (see
`app/ai/providers/_http.py`): ambient proxy environment variables
are never read, because the dev VM's egress-proxy env contains a
`NO_PROXY` value with bracketed IPv6 entries (`[::1]`) that httpx
cannot parse, which broke every adapter call at client construction.
A deployment that needs an egress proxy configures it **explicitly**
with `AI_HTTP_PROXY` / `AI_HTTPS_PROXY` (settings in
`app/core/config.py`, empty by default, documented in
`.env.example`): when `AI_HTTPS_PROXY` is set it wins, else
`AI_HTTP_PROXY`, passed as httpx `proxy=`; when neither is set the
client is built exactly as before (no `proxy` kwarg). The proxy
value is deployment config, never a credential — the VM's runtime
egress-proxy credentials are never written to any file or test.
Unit test: `tests/test_phase6.py` asserts the proxy is honoured in
client construction (present when set, absent when unset) via a
fake httpx client — **no live proxied provider call was made**.
- **Quota per plan (Phase 6):** the gateway monthly quota is the
  live subscription's plan `ai_calls_per_month` when a live
  subscription exists, else the global default 1000
  (`AI_MONTHLY_CALL_QUOTA_PER_ORG`). See `API_SPECIFICATION.md` §33
  and `DATABASE_SCHEMA.md` §13.2.

---

## 7. Privacy and Authorisation Gate

This is the most important safety control in the AI subsystem. It runs **in the gateway, before any provider call**.

### 7.1 The rule

> **Never send confidential files (or other confidential content) to an external provider without authorisation.**

"External provider" means OpenAI, Anthropic, Google Gemini, or any provider whose servers are outside the deployment's trust boundary. The optional local adapter is **not** an external provider for this gate (its endpoint is inside the deployment's boundary), but the gate still records the routing decision.

### 7.2 Authorisation sources (any one suffices, in this order)

1. **Organisation-level consent:** `organisations.ai_consent_external_providers = TRUE` (see `DATABASE_SCHEMA.md` §4.1). Set by an `owner`/`admin` through the organisation settings API. This is the standing authorisation for the organisation.
2. **Per-request confirmation:** the API caller passes `authorised_to_send_externally: true` for that specific session (see `API_SPECIFICATION.md` §28.1). This is recorded on the `ai_sessions` row (`authorised_to_send_externally`).
3. **Non-confidential content:** the gateway may determine that the content is not confidential (e.g. a generic, non-customer prompt with no document attached). This determination must be explicit in the task definition — the default assumption for any document, requirement, or issue content is **confidential**.

### 7.3 Gate behaviour

- If the routed provider is **external** and no authorisation source applies → the gateway **refuses**: the API returns `422 ai_authorisation_required`, **no provider call is made**, no usage row is created for a provider call, and the session is marked `failed` with the sanitised reason `authorisation_required`.
- If the routed provider is the **local** adapter → the gate passes (records `authorised_to_send_externally` as not-required / local), and the call proceeds.
- The gate decision (which source, which provider, which document) is written to the `ai_sessions` row and to `audit_records` (`ai_call` with the authorisation flag).
- The frontend must surface the `422` as an explicit consent prompt, not as a generic error, and must never auto-retry with authorisation the user did not give.

### 7.4 Data minimisation

- Only the content the task needs is sent: the relevant document extract (not the whole file store), the relevant requirements (not the whole project), the relevant issue (not the whole QA list).
- Full document *files* are never sent to a provider; the gateway sends extracted text (and, where the provider supports it and the gate allows it, a bounded excerpt). The original file stays in object storage.
- Provider responses are stored as summaries / structured results on the session, not as verbatim dumps of confidential input.

---

## 8. Structured-Output Validation

- Every `generate_structured_output` (and every other method called with a `structured_schema`) returns a parsed dict from the adapter.
- The **gateway validates that dict against the Pydantic model** for the task (e.g. `RequirementExtractionResult`, `DocumentAnalysisResult`) **before** storing or returning it.
- Validation failure handling:
  1. One repair attempt: re-prompt the provider with the validation error (sanitised, no credentials) and the schema, if the deployment config allows a repair attempt for that task.
  2. If repair fails or is not allowed → the session is `failed` with `validation_failed`; no invalid structured data is stored as if it were valid, and no invalid data is returned as a success.
- Validation is **not** optional and is **not** left to the frontend. The frontend's Zod schemas are a second layer.
- The Pydantic models for AI structured output live in the `ai` module and are versioned with the prompt templates (§4).

---

## 9. Retry, Timeout, Cancellation, and Error Reporting

| Concern | Rule |
|---|---|
| Timeout | Every provider call has a gateway-enforced timeout (per-task, deployment config; e.g. 60s for interactive, longer for document analysis). Provider SDK defaults are not relied upon. A timeout is a failure, recorded in usage, and may trigger fallback (§10). |
| Retry | Transient failures (rate limit `429`, transient `5xx`, network timeout) are retried with exponential back-off + jitter, up to a configured maximum (e.g. 3 attempts). Non-transient failures (auth `401/403`, invalid request `400`, authorisation gate) are **not** retried. Retries are recorded (each attempt is a usage row if the provider was reached). |
| Cancellation | The API's `POST /api/v1/ai/sessions/{id}/cancel` cancels the running asyncio task. The adapter must stop promptly. The session becomes `cancelled`; usage records the attempt as `cancelled`. Cancelling must not leave a provider call running unobserved. |
| Error taxonomy | Adapters translate vendor errors into: `transient`, `rate_limited`, `auth_error` (credential/config — never exposed in detail to the client), `invalid_request`, `provider_unavailable`, `unsupported` (method not supported by that adapter). The gateway acts on the taxonomy, not on vendor strings. |
| Error reporting (client) | The API returns the envelope in `API_SPECIFICATION.md` §4 (`provider_unavailable`, `internal_error`, `ai_authorisation_required`). Messages are generic; no provider payload, key, or stack trace is returned. |
| Error reporting (server) | Full sanitised error (provider, model, taxonomy, latency, request id, session id) is logged server-side with the request id. Logs never contain prompts/responses in full, credentials, or tokens. |

---

## 10. Fallback Rules

- **Fallback is approved, not automatic.** A fallback provider/model may be used only when it is **explicitly listed as an approved fallback** for that task in deployment config. An unlisted provider is never a fallback.
- **Trigger:** the primary provider fails with a transient / unavailable error after retries (§9), or is unhealthy (§12). Authorisation failures, validation failures, and invalid requests **do not** trigger fallback.
- **Transparency:** fallback use is recorded — the session's `provider`/`model` reflect the provider actually used, a usage row is created with `status='fallback'`, and the API response indicates `fallback_used: true` (and which provider served the request) where the client displays it.
- **Privacy:** fallback must satisfy the same privacy gate (§7) and the same organisation allowlist (§5.2). A fallback to a provider the organisation has not authorised is not permitted.
- **Cost:** fallback may be more expensive; the cost is recorded honestly (§11). There is no silent cost escalation — the usage record shows it.
- **No fallback loop:** at most one fallback attempt per task (primary → one approved fallback). If the fallback also fails, the session is `failed`.

---

## 11. Usage and Cost Tracking

Every provider call creates an `ai_usage_records` row (`DATABASE_SCHEMA.md` §12.2):

| Field | Source |
|---|---|
| `provider`, `model` | Actually used (after routing/fallback) |
| `prompt_tokens`, `completion_tokens`, `total_tokens` | Provider response usage (NULL if the provider does not report it) |
| `cost_estimate`, `currency` | Computed from the deployment's price table for that provider/model (a config table, updated when the provider changes prices; estimates are labelled estimates, not invoices) |
| `latency_ms` | Measured by the gateway |
| `status` | `success` / `failed` / `fallback` / `cancelled` |
| `ai_session_id`, `organisation_id` | The session / tenant |

**Rules:**

- Usage is recorded for **every** call, including failures and cancellations (with tokens NULL where unknown).
- Usage is the basis for entitlement enforcement (AI monthly quota) and for the billing usage summary (`API_SPECIFICATION.md` §29).
- Usage records are immutable and are never deleted by the API.
- Cost estimates are computed server-side from a price table; the price table is deployment config, not hard-coded per call site.

---

## 12. Health Checks

- `IAiProvider.check_health()` (§2) is the per-provider liveness check. It sends **no customer content** and uses a short timeout.
- The gateway runs health checks on a schedule (deployment config, e.g. every 5 minutes) and on demand (`GET /api/v1/ai/providers/{provider}/health`, `owner`/`admin` only).
- Health results feed routing (§5.2): an unhealthy provider is deprioritised until it recovers. Health flapping is debounced (a provider is not marked healthy on a single success after failures until it passes consecutively — Phase 3 fixes the count).
- `GET /api/v1/ai/providers` returns health without credentials and without customer content.
- A provider that is not configured is not listed as unhealthy — it is not listed at all.

---

## 13. AI Sessions and the API Surface

See `API_SPECIFICATION.md` §28 for the endpoint contract. This section states the backend behaviour behind it:

- `POST /api/v1/ai/sessions` creates an `ai_sessions` row (`status='running'`) and enqueues the work (Celery for long tasks such as document analysis; inline for short interactive tasks where Phase 3 decides the threshold). The response is `202 {ai_session_id, status:'running'}`; the client polls `GET /api/v1/ai/sessions/{id}`.
- `GET /api/v1/ai/sessions/{id}` returns the session, its status, and — once completed — the result, labelled per §14. It never returns provider credentials or raw provider payloads.
- `POST /api/v1/ai/sessions/{id}/cancel` cancels a running session (§9).
- Convenience endpoints (`analyse-document`, `review-requirements`, `explain-issue`) are thin wrappers over session creation with a fixed `task_type`; they do not bypass the gate, routing, or usage tracking.
- AI-derived artefacts (extracted requirements, drafted sequences) are created as normal records with `ai_extracted` / `ai_generated = true` and the `ai_session_id` linked, so their provenance is traceable (see `DATABASE_SCHEMA.md` §§7.1–7.2).

---

## 14. Human Review and Disclaimers

- **Every AI output is unverified engineering assistance until reviewed.** The API labels it (`ai_generated: true`, `unverified: true`, disclaimer — see `API_SPECIFICATION.md` §28.2). The frontend must display the label wherever AI output appears.
- **Review is a human action.** Verifying a requirement, approving a sequence, or accepting an AI suggestion records the reviewing user and timestamp (`verified_by`/`verified_at`, `approved_by`/`approved_at`). AI output never self-approves.
- **No deployment to live equipment.** AI-generated control logic (sequences, setpoints, mappings) is never deployed to live equipment by this system. There is no API or job that writes AI output to a controller.
- **Disclaimer wording** (fixed in Phase 3; the fields in `API_SPECIFICATION.md` §28.2 are the contract): "AI-generated engineering assistance. Verify before use. Do not deploy to live equipment."

---

## 15. What AI Must Never Do

1. Call a provider directly outside the gateway.
2. Send confidential content to an external provider without authorisation (§7).
3. Expose provider credentials to the frontend, to logs, or to another tenant.
4. Treat its own output as verified, approved, or deployable.
5. Deploy, write, or transmit control logic to live equipment.
6. Access another organisation's documents, requirements, or sessions (tenant scoping applies to AI exactly as to every other module — see `TENANT_SECURITY_DESIGN.md` §9, test T-14).
7. Bypass entitlement / quota checks.
8. Store unvalidated structured output as if it were valid (§8).

---

## 16. Testing the Gateway

| Test type | Coverage |
|---|---|
| Unit (adapter) | Each adapter against a **mocked** provider SDK (labelled mocks, tests only): request mapping, response parsing, error translation, `check_health` behaviour. |
| Unit (gateway) | Routing (task → provider, allowlist, health deprioritisation), privacy gate (all §7.3 branches), structured validation (valid / invalid / repair), retry/timeout, fallback (approved / unapproved / fallback-fails), usage recording, cancellation. |
| Integration | Gateway + real (test-credential) provider in a staging-like environment, or a local-adapter endpoint, for at least one provider — proving the wire format, not just the mock. Test credentials only; never production keys. |
| Isolation | T-14 (§9 of `TENANT_SECURITY_DESIGN.md`): cross-tenant AI access is refused before any provider call. |
| Cost | A test that asserts a usage row is created for every call type (success, failure, fallback, cancellation) with the right provider/model/status. |

**Mocks only in labelled demos/tests.** A mock provider used in a demo or test is labelled as a mock and is never presented as a live provider. Production config must not point at a mock.

---

## 17. Phase 3 Implementation Notes

Implemented 2026-12-09 (backend only; see `IMPLEMENTATION_STATUS.md` "Phase 3 — backend" for verification). The Phase 0 decisions were honoured as follows:

- `IAiProvider` implemented exactly as §2 (all six async methods) in `apps/api/app/ai/base.py`, with two recorded deviations: IDs are canonical UUID **strings** (the codebase stores all ids as `String(36)`), and `AiRequest` required fields come first (the doc's sketch lists optional fields before required ones, which is invalid Python for a dataclass).
- Orchestration service `AiOrchestrationService` (`apps/api/app/ai/gateway.py`) with the gate, routing, quota, retry, usage and health logic; adapters in `apps/api/app/ai/providers/` (OpenAI, Anthropic, Gemini, local — real HTTP via httpx; no new dependencies).
- Routing table and fallback list are deployment config. **Phase 4 (2026-12-09): the default provider question is CLOSED — Gemini, decided by Md** (`ai_default_provider="gemini"` in `app/core/config.py`, `AI_DEFAULT_PROVIDER=gemini` in `.env.example`). No key is configured by default, so with no `GOOGLE_API_KEY` the gateway honestly reports Gemini `not_configured` and refuses AI work. `AI_DEFAULT_MODEL` stays empty: an unset model falls back to the Gemini adapter's built-in default model `gemini-3.5-flash-lite` (`app/ai/providers/gemini.py`) — no model version is hardcoded in config. **Phase 5 (2026-12-09): the default model question is CLOSED by evidence — `gemini-3.5-flash-lite`** (changed from `gemini-2.0-flash`, verified 404 "no longer available"; `gemini-2.5-flash` 404 for new users; `generateContent` on `gemini-3.5-flash-lite` verified live HTTP 200 by the parent via direct curl — NOT through the app in this VM, whose adapter cannot reach Google here; see `IMPLEMENTATION_STATUS.md`). Fallback list still open; approved fallback list `AI_FALLBACK_PROVIDERS` is empty by default = no fallback approved. Per-task env overrides: `AI_ANALYSE_*`, `AI_STRUCTURED_*`, `AI_REVIEW_*`, `AI_EXPLAIN_*`; default `AI_DEFAULT_PROVIDER`/`AI_DEFAULT_MODEL`.
- Disclaimer wording (fixed): "AI-generated engineering assistance. Verify before use. Do not deploy to live equipment."
- Timeouts: 60s interactive / 180s document analysis / 10s health (`AI_GATEWAY_TIMEOUT_SECONDS` / `AI_DOCUMENT_TIMEOUT_SECONDS` / `AI_HEALTH_TIMEOUT_SECONDS`). Retry: transient errors only, max 3 attempts (`AI_MAX_ATTEMPTS`), exponential backoff base 1.0s + jitter (`AI_RETRY_BASE_SECONDS`). Health-check interval 300s (`AI_HEALTH_CHECK_INTERVAL_SECONDS`); a provider is healthy only after 2 consecutive successes (`AI_HEALTH_CONSECUTIVE_SUCCESSES_REQUIRED`).
- Gate ordering nuance: the gate runs **after routing** (it depends on the routed provider being external) but still **before any provider call** — quota → route → gate → call. Phase 3 treats ALL AI tasks as confidential by default (the §7.2.3 non-confidential determination is not implemented — fail-closed).
- Sessions run **inline** in Phase 3 (no Celery); `POST /ai/sessions` returns 202 with the session's final status. The privacy gate was tested with a spy asserting zero provider calls on 422, before any external provider call (none has been made — no keys exist in this VM).
- Local extraction: with no provider configured, `analyse_document` uses deterministic local text parsing, labelled "local extraction, no AI provider" (`ai_generated: false`, no disclaimer) — never presented as AI output. SDS/SOO drafting has NO local fallback and refuses honestly (422 `provider_not_configured`) without a provider.
- Anthropic health check is a minimal 1-token `messages` call (Anthropic has no list-models endpoint); OpenAI health is `GET /v1/models`, Gemini health is `GET /v1beta/models`.
- Structured-output validation is Pydantic-based for the task flows (extraction/review); the generic `generate_structured_output` path validates against the caller-supplied JSON schema in the adapter but has no task Pydantic model — its result is returned as-is and labelled.
- Provider HTTP clients are built with `trust_env=False` (see `app/ai/providers/_http.py`): the VM's egress-proxy env contains a `NO_PROXY` value with bracketed IPv6 entries (`[::1]`) that httpx cannot parse, which broke every adapter call at client construction. Provider calls must not depend on ambient proxy env; a deployment that needs an egress proxy must configure it explicitly (Phase 6 — implemented: `AI_HTTP_PROXY` / `AI_HTTPS_PROXY`, §6.1).
- Quota: 1000 AI calls/month/org by default (`AI_MONTHLY_CALL_QUOTA_PER_ORG`), 403 `entitlement_required` when exceeded. **Phase 6:** the quota is the live subscription's plan limit when a live subscription exists (trial 100 / starter 500 / professional 5,000 / enterprise 50,000).
- Session record additions vs `DATABASE_SCHEMA.md` §12.1: `result_json`, `fallback_used`, `prompt_template_version` (see that section's Phase 3 note).

### 17.1 Phase 4 update (2026-12-09)

- **Default provider = Gemini** (Md, 2026-12-09) — see the routing bullet above. `GET /api/v1/ai/health` now also returns `default_provider` alongside the per-provider `configured`/`not_configured` status, so the frontend can show the configured default honestly. With no key, health reports Gemini `not_configured` and `POST /ai/sessions` fails with 422 `provider_not_configured` (session marked `failed`, no provider call).
- No routing, gate, quota, retry, or adapter code changed in Phase 4 beyond the default-provider config value and the `default_provider` field in `get_health()`.

---

*End of AI_PROVIDER_ARCHITECTURE.md — Phase 4, 2026-12-09.*
