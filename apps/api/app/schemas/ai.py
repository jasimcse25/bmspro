"""AI session / provider API schemas (API_SPECIFICATION §28).

Every AI result in an API response carries the labelling fields
(`ai_generated`, `unverified`, `disclaimer`) — see
`AI_PROVIDER_ARCHITECTURE.md` §14. The disclaimer wording is fixed in
Phase 3 (see `app/ai/gateway.py::DISCLAIMER`).
"""
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.ai.gateway import TASK_TYPES

DISCLAIMER = "AI-generated engineering assistance. Verify before use. Do not deploy to live equipment."


class AiSessionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task_type: str = Field(pattern="|".join(TASK_TYPES))
    project_id: str | None = None
    document_id: str | None = None
    input: str | None = Field(default=None, max_length=100_000)
    provider: str | None = None  # preference only — routing may override
    model: str | None = None  # preference only — routing may override
    structured_schema: dict[str, Any] | None = None  # generate_structured_output only
    authorised_to_send_externally: bool = False


class AiSessionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str | None = None
    user_id: str
    task_type: str
    provider: str | None = None
    model: str | None = None
    status: str
    input_summary: str | None = None
    output_summary: str | None = None
    result: dict[str, Any] | None = None
    document_id: str | None = None
    authorised_to_send_externally: bool = False
    fallback_used: bool = False
    prompt_template_version: str | None = None
    error_message: str | None = None
    ai_generated: bool = False
    unverified: bool = False
    disclaimer: str | None = None
    extraction_mode: str | None = None
    started_at: datetime | None = None
    completed_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class AiUsageRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    provider: str
    model: str
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None
    cost_estimate: float | None = None
    currency: str | None = None
    latency_ms: int | None = None
    status: str
    created_at: datetime


class ProviderRead(BaseModel):
    provider: str
    model: str | None = None
    healthy: bool
    latency_ms: int | None = None
    detail: str | None = None
    last_checked_at: str | None = None


class AnalyseDocumentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document_id: str
    project_id: str | None = None
    # Optional task hint (API_SPECIFICATION §28: `{document_id, task?}`).
    # Only "analyse_document" is meaningful here; any other value is 400.
    task: str | None = None
    authorised_to_send_externally: bool = False


class ReviewRequirementsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: str
    requirement_ids: list[str] | None = None  # None = all non-deleted project requirements
    authorised_to_send_externally: bool = False


class ExplainIssueRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: str
    # Phase 5: a real QA/QC issue id — the endpoint resolves the
    # issue and uses its title/description/severity/status as the
    # session input (API §28). When issue_id is given, description
    # is optional extra context; without issue_id it is required.
    issue_id: str | None = None
    description: str | None = Field(default=None, max_length=20_000)
    authorised_to_send_externally: bool = False
