"""HVAC profile + template schemas (API_SPECIFICATION §20, Phase 4)."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.hvac import HVAC_PROFILE_TYPES


class HvacProfileCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1)
    profile_type: str = Field(pattern="|".join(HVAC_PROFILE_TYPES))
    system_id: str | None = None
    equipment_id: str | None = None
    settings: dict = Field(default_factory=dict)


class HvacProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1)
    profile_type: str | None = Field(default=None, pattern="|".join(HVAC_PROFILE_TYPES))
    system_id: str | None = None
    equipment_id: str | None = None
    settings: dict | None = None


class HvacProfileRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    system_id: str | None = None
    equipment_id: str | None = None
    name: str
    profile_type: str
    settings: dict = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class HvacTemplateRead(BaseModel):
    """A built-in template definition (code, not a DB row)."""

    key: str
    name: str
    description: str
    system_type: str
    equipment: list[dict]
    io_points: list[dict]
    sequence_outline: str


class HvacTemplateApplyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name_prefix: str | None = None
    building_id: str | None = None
    system_name: str | None = None


class HvacTemplateApplyResult(BaseModel):
    system_id: str
    equipment_ids: list[str]
    io_point_ids: list[str]
    profile_ids: list[str]
    control_sequence_id: str
