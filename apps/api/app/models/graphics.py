"""Graphics, alarms, trends (DATABASE_SCHEMA §10, Phase 5).

Graphics: a graphic is a *definition* — `{elements: [{element_id,
label, x, y, io_point_id?}]}` — plus its bindings to IO points.
There is NO rendering engine in this backend; the definition +
bindings list IS the deliverable (a frontend renders it).

Alarms: definitions + current state. History (state transitions) is
derived from `audit_records` (see `app/api/v1/alarms.py`).

Trends: definitions + raw series rows (`trend_series`, scoped
transitively via `trends`, DATABASE_SCHEMA §1.3). All offline — no
live polling, no polling code anywhere in this module.
"""
from datetime import datetime
from decimal import Decimal
import uuid

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampedBase, _utcnow

GRAPHIC_TYPES = ("floor_plan", "system_schematic", "dashboard", "other")
GRAPHIC_STATUSES = ("draft", "in_review", "approved", "superseded", "archived")
ALARM_SEVERITIES = ("critical", "high", "medium", "low", "info")
ALARM_STATES = ("active", "acknowledged", "resolved", "suppressed")
TREND_QUALITIES = ("good", "suspect", "bad")


class Graphic(TimestampedBase):
    __tablename__ = "graphics"
    __table_args__ = (
        CheckConstraint(
            "graphic_type IN ('floor_plan','system_schematic','dashboard','other')",
            name="ck_graphics_type"),
        CheckConstraint(
            "status IN ('draft','in_review','approved','superseded','archived')",
            name="ck_graphics_status"),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    system_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("systems.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    graphic_type: Mapped[str] = mapped_column(String(32), nullable=False)
    definition: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(32), default="draft", nullable=False)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Alarm(TimestampedBase):
    __tablename__ = "alarms"
    __table_args__ = (
        CheckConstraint(
            "severity IN ('critical','high','medium','low','info')",
            name="ck_alarms_severity"),
        CheckConstraint(
            "state IN ('active','acknowledged','resolved','suppressed')",
            name="ck_alarms_state"),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    io_point_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True, index=True
    )
    equipment_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("equipment.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    severity: Mapped[str] = mapped_column(String(16), default="medium", nullable=False)
    state: Mapped[str] = mapped_column(String(16), default="active", nullable=False)
    condition: Mapped[str | None] = mapped_column(Text, nullable=True)
    threshold_value: Mapped[Decimal | None] = mapped_column(Numeric(19, 4), nullable=True)
    acknowledged_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Trend(TimestampedBase):
    __tablename__ = "trends"
    __table_args__ = (
        CheckConstraint(
            "interval_seconds IS NULL OR interval_seconds > 0",
            name="ck_trends_interval"),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    io_point_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    interval_seconds: Mapped[int | None] = mapped_column(nullable=True)
    unit: Mapped[str | None] = mapped_column(String(32), nullable=True)
    analysis_result: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TrendSeries(Base):
    """One sampled value. No `organisation_id` of its own — scoped
    transitively via `trends` (DATABASE_SCHEMA §1.3). No `created_at`/
    `created_by` on this high-volume table; ingestion time is
    `sampled_at`. No soft-delete.

    Duplicate `(trend_id, sampled_at)` is an UPSERT on ingest (the
    later sample updates `value`/`quality`) — enforced by the unique
    index below (migration 0007) and documented in API §25.
    """

    __tablename__ = "trend_series"
    __table_args__ = (
        Index("uq_trend_series_trend_sampled_at", "trend_id", "sampled_at", unique=True),
        Index("ix_trend_series_trend_time", "trend_id", "sampled_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True,
                                    default=lambda: str(uuid.uuid4()))
    trend_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("trends.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sampled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    value: Mapped[Decimal | None] = mapped_column(Numeric(19, 4), nullable=True)
    quality: Mapped[str | None] = mapped_column(String(16), nullable=True)
