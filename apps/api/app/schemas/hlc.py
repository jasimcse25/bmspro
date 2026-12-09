"""HLC (high-level check/logic record) API schemas (API_SPECIFICATION §18).

The exact expansion of "HLC" is STILL unconfirmed by Md — this module
uses the schema's "high-level check/logic record" wording and nothing
else (see IMPLEMENTATION_STATUS.md, Phase 3 handover note).
"""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.hlc import HLC_CHECK_TYPES, HLC_STATUSES


class HlcCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1)
    description: str | None = None
    check_type: str | None = Field(default=None, pattern="|".join(HLC_CHECK_TYPES))
    control_sequence_id: str | None = None
    io_point_ids: list[str] = Field(default_factory=list)


class HlcUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1)
    description: str | None = None
    check_type: str | None = Field(default=None, pattern="|".join(HLC_CHECK_TYPES))
    status: str | None = Field(default=None, pattern="|".join(HLC_STATUSES))
    result: str | None = None
    control_sequence_id: str | None = None
    io_point_ids: list[str] | None = None


class HlcRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    control_sequence_id: str | None = None
    reference: str
    title: str
    description: str | None = None
    check_type: str | None = None
    status: str
    result: str | None = None
    io_point_ids: list[str] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None
