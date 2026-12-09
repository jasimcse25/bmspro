"""HLC (Hot Loop Check) API schemas (API_SPECIFICATION §18).

HLC = Hot Loop Check, confirmed by Md 2026-12-09 (Phase 4 revision of
the Phase 3 "high-level check/logic record" wording). A Hot Loop Check
verifies the full live loop sensor/input → controller logic →
actuator/output for a control sequence; `outcome` records the
per-check result, `performed_by`/`performed_at` record the tester and
date, and `result` is the notes/outcome text.
"""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.hlc import HLC_CHECK_TYPES, HLC_OUTCOMES, HLC_STATUSES


class HlcCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1)
    description: str | None = None
    check_type: str | None = Field(default=None, pattern="|".join(HLC_CHECK_TYPES))
    control_sequence_id: str | None = None
    io_point_ids: list[str] = Field(default_factory=list)
    outcome: str = Field(default="not_run", pattern="|".join(HLC_OUTCOMES))
    performed_by: str | None = None
    performed_at: datetime | None = None


class HlcUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1)
    description: str | None = None
    check_type: str | None = Field(default=None, pattern="|".join(HLC_CHECK_TYPES))
    status: str | None = Field(default=None, pattern="|".join(HLC_STATUSES))
    result: str | None = None
    outcome: str | None = Field(default=None, pattern="|".join(HLC_OUTCOMES))
    performed_by: str | None = None
    performed_at: datetime | None = None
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
    outcome: str = "not_run"
    performed_by: str | None = None
    performed_at: datetime | None = None
    io_point_ids: list[str] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None
