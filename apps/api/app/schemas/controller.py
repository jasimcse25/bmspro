from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class ControllerCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)
    code: str | None = None
    controller_type: str = "other"
    # At least one of building_id / system_id / equipment_id is required
    # (enforced in the router — a controller belongs to a building or a
    # system, per DATABASE_SCHEMA §6.2 Phase 2 note).
    building_id: str | None = None
    system_id: str | None = None
    equipment_id: str | None = None
    vendor: str | None = None
    model: str | None = None
    firmware_version: str | None = None
    network_address: str | None = None
    description: str | None = None
    metadata: dict = Field(default_factory=dict)


class ControllerUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    code: str | None = None
    controller_type: str | None = None
    building_id: str | None = None
    system_id: str | None = None
    equipment_id: str | None = None
    vendor: str | None = None
    model: str | None = None
    firmware_version: str | None = None
    network_address: str | None = None
    description: str | None = None
    metadata: dict | None = None


class ControllerRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    building_id: str | None = None
    system_id: str | None = None
    equipment_id: str | None = None
    name: str
    code: str | None = None
    controller_type: str
    vendor: str | None = None
    model: str | None = None
    firmware_version: str | None = None
    network_address: str | None = None
    description: str | None = None
    metadata: dict = Field(default_factory=dict, validation_alias="controller_metadata")
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None
