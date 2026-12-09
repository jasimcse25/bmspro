from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class EquipmentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)
    code: str | None = None
    tag: str | None = None
    equipment_type: str = "other"
    system_id: str  # required: equipment belongs to a system (Phase 2)
    building_id: str | None = None
    manufacturer: str | None = None
    model: str | None = None
    location: str | None = None
    description: str | None = None
    metadata: dict = Field(default_factory=dict)


class EquipmentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    code: str | None = None
    tag: str | None = None
    equipment_type: str | None = None
    system_id: str | None = None
    building_id: str | None = None
    manufacturer: str | None = None
    model: str | None = None
    location: str | None = None
    description: str | None = None
    metadata: dict | None = None


class EquipmentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    system_id: str | None = None
    building_id: str | None = None
    name: str
    code: str | None = None
    tag: str | None = None
    equipment_type: str
    manufacturer: str | None = None
    model: str | None = None
    location: str | None = None
    description: str | None = None
    metadata: dict = Field(default_factory=dict, validation_alias="equipment_metadata")
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None
