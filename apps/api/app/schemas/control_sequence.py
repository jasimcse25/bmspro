"""Control-sequence (SDS/SOO) API schemas (API_SPECIFICATION §17)."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.control_sequence import SEQUENCE_STATUSES, SEQUENCE_TYPES


class ControlSequenceCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1)
    sequence_type: str = Field(pattern="|".join(SEQUENCE_TYPES))
    content: str = Field(min_length=1)
    system_id: str | None = None
    source_document_id: str | None = None


class ControlSequenceUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1)
    content: str | None = Field(default=None, min_length=1)


class ControlSequenceDraftRequest(BaseModel):
    """AI drafting request. The created sequence is ai_generated=True,
    status draft, unverified until a human approves it. No provider
    configured → 422 provider_not_configured (local drafting is not
    offered for control logic)."""

    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1)
    sequence_type: str = Field(pattern="|".join(SEQUENCE_TYPES))
    system_id: str | None = None
    source_document_id: str | None = None
    context: str | None = Field(default=None, max_length=20_000)
    provider: str | None = None  # preference only — routing may override
    model: str | None = None  # preference only — routing may override
    authorised_to_send_externally: bool = False


class ControlSequenceRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    system_id: str | None = None
    reference: str
    title: str
    sequence_type: str
    version: int
    content: str
    status: str
    source_document_id: str | None = None
    ai_generated: bool = False
    ai_session_id: str | None = None
    approved_by: str | None = None
    approved_at: datetime | None = None
    unverified: bool = False
    disclaimer: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class SequenceActionNote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str | None = Field(default=None, max_length=2000)
