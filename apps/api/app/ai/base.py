"""The `IAiProvider` interface — the contract in
`AI_PROVIDER_ARCHITECTURE.md` §2, implemented exactly (method names and
semantics). Two deliberate, recorded deviations from the doc's dataclass
sketch:

- IDs are carried as canonical UUID *strings* (the codebase stores every
  id as `String(36)`; see `app/models/base.py`), not `uuid.UUID` objects.
- `AiRequest`'s required fields come first: the doc lists optional fields
  (`input_text`, `document_id`) before required ones (`organisation_id`,
  `user_id`, `ai_session_id`), which is not valid Python for a dataclass.

All six methods are async. No method may make a real call without
credentials — unconfigured adapters raise `NotConfiguredError` before
any HTTP call. No credentials, tokens, or customer content may appear in
exceptions raised by an adapter.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any


@dataclass
class AiRequest:
    """One provider call. Carried through the gateway; never contains credentials."""

    task_type: str  # e.g. "generate_text", "analyse_document"
    prompt: str  # The (sanitised) prompt / instruction
    organisation_id: str  # Tenant — always set
    user_id: str  # Requesting user — always set
    ai_session_id: str  # Session this call belongs to — always set
    input_text: str | None = None  # Source text (document extract, requirements, issue)
    document_id: str | None = None  # Source document, if any
    model: str | None = None  # Explicit model override (routing may override)
    max_tokens: int | None = None
    temperature: float | None = None
    structured_schema: dict[str, Any] | None = None  # JSON Schema for structured output
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass
class AiResponse:
    """One provider response. `raw` is retained only server-side for debugging."""

    text: str  # Primary text output
    provider: str  # e.g. "openai"
    model: str  # Actual model used
    structured: dict[str, Any] | None = None  # Parsed structured output, if requested
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None
    latency_ms: int | None = None
    finish_reason: str | None = None
    raw: dict[str, Any] | None = None  # Raw provider payload (server-side only; never returned)


@dataclass
class AiHealth:
    provider: str
    healthy: bool
    latency_ms: int | None = None
    detail: str | None = None  # Short, non-sensitive detail (no credentials)
    configured: bool = True  # False when the provider has no key/endpoint
    model: str | None = None


class IAiProvider(ABC):
    """Interface every AI provider adapter must implement."""

    provider_name: str = "base"  # e.g. "openai", "anthropic", "gemini", "local"

    @property
    def name(self) -> str:
        """Alias for `provider_name` (the Phase 1 skeleton used `name`)."""
        return self.provider_name

    @property
    @abstractmethod
    def configured(self) -> bool:
        """True only when the provider has everything it needs to call its API."""

    @abstractmethod
    async def check_health(self) -> AiHealth:
        """Lightweight liveness check. Must not send customer content and
        must complete quickly (short timeout). Must never raise for an
        unhealthy provider — return AiHealth(healthy=False)."""

    @abstractmethod
    async def generate_text(self, request: AiRequest) -> AiResponse:
        """Free-text generation. Used for drafting, summarising, and
        explanation where no strict schema is required."""

    @abstractmethod
    async def generate_structured_output(self, request: AiRequest) -> AiResponse:
        """Generation constrained to `request.structured_schema` (JSON Schema).
        The adapter must use the provider's structured-output / JSON mode
        where supported, and must always return `structured` as a parsed
        dict. The gateway validates `structured` against the Pydantic
        model (§8)."""

    @abstractmethod
    async def analyse_document(self, request: AiRequest) -> AiResponse:
        """Analyse a document's extracted text (`request.input_text`, with
        `request.document_id` for audit). Returns a structured summary /
        extraction. The gateway enforces the privacy gate (§7) before
        calling this method for an external provider."""

    @abstractmethod
    async def review_engineering_requirements(self, request: AiRequest) -> AiResponse:
        """Review a set of requirements (passed as structured text in
        `request.input_text`). Returns findings: gaps, conflicts,
        ambiguities, and suggestions — as structured output where a schema
        is supplied. Findings are advisory; they do not change requirement
        status."""

    @abstractmethod
    async def explain_engineering_issue(self, request: AiRequest) -> AiResponse:
        """Explain an engineering issue (QA/QC issue, alarm, test failure,
        or a free-text description in `request.input_text`) in plain
        language, with likely causes and suggested next steps.
        Explanations are advisory only."""
