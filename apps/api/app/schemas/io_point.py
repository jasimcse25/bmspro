from datetime import datetime

from pydantic import BaseModel, ConfigDict


class IoPointCreate(BaseModel):
    name: str
    point_type: str = "analog_input"
    unit: str | None = None
    description: str | None = None
    project_id: str | None = None  # required for the flat POST; set from path on nested POST


class IoPointUpdate(BaseModel):
    name: str | None = None
    point_type: str | None = None
    unit: str | None = None
    description: str | None = None


class IoPointRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    name: str
    point_type: str
    unit: str | None = None
    description: str | None = None
    created_at: datetime
    updated_at: datetime
