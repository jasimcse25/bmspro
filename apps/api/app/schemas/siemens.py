"""Siemens / Desigo workspace schemas (API_SPECIFICATION §22, Phase 5).

OFFLINE / import-based only — no native Siemens ABT Site or Desigo
CC integration is claimed anywhere in these schemas or the routers
that use them.
"""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.siemens import DESIGO_ITEM_TYPES, SIEMENS_ITEM_TYPES


class WorkspaceItemCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=1, max_length=64)
    title: str | None = None
    item_type: str | None = None
    io_point_id: str | None = None
    equipment_id: str | None = None
    source: str | None = None
    payload: dict = Field(default_factory=dict)


class WorkspaceItemUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str | None = Field(default=None, min_length=1, max_length=64)
    title: str | None = None
    item_type: str | None = None
    io_point_id: str | None = None
    equipment_id: str | None = None
    source: str | None = None
    payload: dict | None = None


class WorkspaceItemRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    io_point_id: str | None = None
    equipment_id: str | None = None
    reference: str
    title: str | None = None
    item_type: str | None = None
    source: str | None = None
    payload: dict = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class ValidateRowsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rows: list[dict] = Field(default_factory=list)


class ValidateRowsResponse(BaseModel):
    total_rows: int
    rows_with_issues: int
    issues: list[dict]


class ImportSummary(BaseModel):
    created: int
    skipped: int
    errors: list[dict]


SIEMENS_COLUMNS = ["reference", "title", "item_type", "io_point_tag", "io_point_id",
                   "equipment_tag", "equipment_id", "source"]
DESIGO_COLUMNS = SIEMENS_COLUMNS


def item_types_for(workspace: str) -> tuple[str, ...]:
    return SIEMENS_ITEM_TYPES if workspace == "siemens" else DESIGO_ITEM_TYPES
