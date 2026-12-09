from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class BuildingCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)
    code: str | None = None
    address: str | None = None
    floors: int | None = Field(default=None, ge=0)
    floor_area_m2: float | None = Field(default=None, ge=0)
    description: str | None = None
    metadata: dict = Field(default_factory=dict)


class BuildingUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    code: str | None = None
    address: str | None = None
    floors: int | None = Field(default=None, ge=0)
    floor_area_m2: float | None = Field(default=None, ge=0)
    description: str | None = None
    metadata: dict | None = None


class BuildingRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    name: str
    code: str | None = None
    address: str | None = None
    floors: int | None = None
    floor_area_m2: float | None = None
    description: str | None = None
    metadata: dict = Field(default_factory=dict, validation_alias="building_metadata")
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None
