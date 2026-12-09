"""Requirement API schemas (API_SPECIFICATION §16)."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.requirement import (
    REQUIREMENT_CATEGORIES,
    REQUIREMENT_PRIORITIES,
    REQUIREMENT_STATUSES,
)


class RequirementCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1)
    description: str | None = None
    category: str | None = Field(default=None, pattern="|".join(REQUIREMENT_CATEGORIES))
    priority: str | None = Field(default=None, pattern="|".join(REQUIREMENT_PRIORITIES))
    source_document_id: str | None = None


class RequirementUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1)
    description: str | None = None
    category: str | None = Field(default=None, pattern="|".join(REQUIREMENT_CATEGORIES))
    priority: str | None = Field(default=None, pattern="|".join(REQUIREMENT_PRIORITIES))
    status: str | None = Field(default=None, pattern="|".join(REQUIREMENT_STATUSES))


class RequirementRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    source_document_id: str | None = None
    reference: str
    title: str
    description: str | None = None
    category: str | None = None
    priority: str | None = None
    status: str
    ai_extracted: bool = False
    ai_session_id: str | None = None
    verified_by: str | None = None
    verified_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class RequirementReviewNote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str | None = Field(default=None, max_length=2000)
