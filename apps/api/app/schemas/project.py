from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field


class ProjectCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)
    code: str | None = None
    description: str | None = None
    status: str = "draft"
    client_name: str | None = None
    site_address: str | None = None
    started_at: date | None = None
    target_completion_at: date | None = None


class ProjectUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    code: str | None = None
    description: str | None = None
    status: str | None = None
    client_name: str | None = None
    site_address: str | None = None
    started_at: date | None = None
    target_completion_at: date | None = None


class ProjectRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    name: str
    code: str | None = None
    description: str | None = None
    status: str
    client_name: str | None = None
    site_address: str | None = None
    started_at: date | None = None
    target_completion_at: date | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None
