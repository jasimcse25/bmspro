"""Graphics / alarms / trends schemas (API_SPECIFICATION §§23–25, Phase 5)."""
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field

from app.models.graphics import (
    ALARM_SEVERITIES,
    ALARM_STATES,
    GRAPHIC_STATUSES,
    GRAPHIC_TYPES,
    TREND_QUALITIES,
)


# ------------------------------------------------------------------ graphics
class GraphicCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1)
    graphic_type: str = Field(pattern="|".join(GRAPHIC_TYPES))
    system_id: str | None = None
    definition: dict = Field(default_factory=dict)
    status: str = Field(default="draft", pattern="|".join(GRAPHIC_STATUSES))


class GraphicUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1)
    graphic_type: str | None = Field(default=None, pattern="|".join(GRAPHIC_TYPES))
    system_id: str | None = None
    definition: dict | None = None
    status: str | None = Field(default=None, pattern="|".join(GRAPHIC_STATUSES))


class GraphicRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    system_id: str | None = None
    name: str
    graphic_type: str
    definition: dict = Field(default_factory=dict)
    status: str
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


# -------------------------------------------------------------------- alarms
class AlarmCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1)
    severity: str = Field(default="medium", pattern="|".join(ALARM_SEVERITIES))
    io_point_id: str | None = None
    equipment_id: str | None = None
    condition: str | None = None
    threshold_value: Decimal | None = None


class AlarmUpdate(BaseModel):
    """Definition fields only. `state` is NOT settable here — use
    acknowledge / resolve (API §24); a `state` key is rejected by
    `extra='forbid'`."""
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1)
    severity: str | None = Field(default=None, pattern="|".join(ALARM_SEVERITIES))
    io_point_id: str | None = None
    equipment_id: str | None = None
    condition: str | None = None
    threshold_value: Decimal | None = None


class AlarmRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    io_point_id: str | None = None
    equipment_id: str | None = None
    name: str
    severity: str
    state: str
    condition: str | None = None
    threshold_value: Decimal | None = None
    acknowledged_by: str | None = None
    acknowledged_at: datetime | None = None
    resolved_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class AlarmHistoryEntry(BaseModel):
    event: str
    from_state: str | None = None
    to_state: str | None = None
    actor_id: str | None = None
    created_at: datetime


# -------------------------------------------------------------------- trends
class TrendCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1)
    io_point_id: str | None = None
    interval_seconds: int | None = Field(default=None, gt=0)
    unit: str | None = None


class TrendUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1)
    io_point_id: str | None = None
    interval_seconds: int | None = Field(default=None, gt=0)
    unit: str | None = None


class TrendRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    io_point_id: str | None = None
    name: str
    interval_seconds: int | None = None
    unit: str | None = None
    analysis_result: dict | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class TrendSample(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sampled_at: datetime
    value: Decimal | None = None
    quality: str | None = Field(default=None, pattern="|".join(TREND_QUALITIES))


class TrendSeriesIngestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    samples: list[TrendSample] = Field(default_factory=list)


class TrendSeriesIngestResponse(BaseModel):
    created: int
    updated: int
    skipped: int
    errors: list[dict]


class TrendSeriesItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    sampled_at: datetime
    value: Decimal | None = None
    quality: str | None = None


class TrendAnalysis(BaseModel):
    count: int
    min: float | None = None
    max: float | None = None
    mean: float | None = None
    stddev: float | None = None
    bad_quality_count: int = 0
    gaps: list[dict] = Field(default_factory=list)
    anomalies: list[dict] = Field(default_factory=list)
