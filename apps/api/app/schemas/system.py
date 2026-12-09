from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class SystemCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)
    code: str | None = None
    system_type: str = "other"
    building_id: str | None = None
    description: str | None = None
    metadata: dict = Field(default_factory=dict)


class SystemUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    code: str | None = None
    system_type: str | None = None
    building_id: str | None = None
    description: str | None = None
    metadata: dict | None = None


class SystemRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    building_id: str | None = None
    name: str
    code: str | None = None
    system_type: str
    description: str | None = None
    metadata: dict = Field(default_factory=dict, validation_alias="system_metadata")
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None
