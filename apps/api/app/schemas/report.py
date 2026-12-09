"""Report schemas (API_SPECIFICATION §30, Phase 4)."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.report import REPORT_TYPES


class ReportCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1)
    report_type: str = Field(pattern="|".join(REPORT_TYPES))
    parameters: dict = Field(default_factory=dict)


class ReportRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str | None = None
    name: str
    report_type: str
    status: str
    storage_key: str | None = None
    parameters: dict = Field(default_factory=dict)
    generated_by: str | None = None
    generated_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None
