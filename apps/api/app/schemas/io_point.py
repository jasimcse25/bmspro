from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

# DATABASE_SCHEMA §6.3 point types; Phase 0 free-form values are still
# accepted for compatibility and normalised by the service layer.
POINT_TYPES = ("AI", "AO", "DI", "DO", "AV", "BV", "MV", "analog_input", "digital_input", "analog_output", "digital_output")


class IoPointCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)
    tag: str | None = None
    point_type: str = "AI"
    controller_id: str | None = None
    equipment_id: str | None = None
    system_id: str | None = None
    signal_type: str | None = None
    engineering_unit: str | None = None
    unit: str | None = None
    description: str | None = None
    is_critical: bool = False


class IoPointUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    tag: str | None = None
    point_type: str | None = None
    controller_id: str | None = None
    equipment_id: str | None = None
    system_id: str | None = None
    signal_type: str | None = None
    engineering_unit: str | None = None
    unit: str | None = None
    description: str | None = None
    is_critical: bool | None = None


class IoPointRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    controller_id: str | None = None
    equipment_id: str | None = None
    system_id: str | None = None
    name: str
    tag: str | None = None
    point_type: str
    signal_type: str | None = None
    engineering_unit: str | None = None
    unit: str | None = None
    description: str | None = None
    is_critical: bool = False
    metadata: dict = Field(default_factory=dict, validation_alias="point_metadata")
    created_at: datetime
    updated_at: datetime
