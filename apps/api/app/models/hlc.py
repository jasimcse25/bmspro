"""HLC records (DATABASE_SCHEMA §7.3, Phase 3; revised Phase 4).

**HLC = Hot Loop Check** (confirmed by Md 2026-12-09 — see
DATABASE_SCHEMA §7.3 and IMPLEMENTATION_STATUS.md, Phase 4 notes).
A Hot Loop Check is a loop check performed with the control loop
energised/live, verifying the full loop sensor/input → controller
logic → actuator/output (including interlocks/alarms) for a control
sequence, linked to its IO points, with a per-check outcome, tester,
date, and notes.

Phase 3 built this table as a generic "high-level check/logic record".
Phase 4 migration 0005 revises it to Hot Loop Check semantics: the
`check_type` allowlist is now Hot Loop Check types (`full_loop`,
`input`, `output`, `interlock`, `alarm`, `other` — the Phase 3 values
`logic`/`energy` are dropped; no production data exists yet), and the
new columns `outcome` (pass/fail/partial/not_run), `performed_by`
(the tester) and `performed_at` (when the check was performed) record
the result of the live check. `result` remains the notes/outcome text.
"""
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampedBase, _utcnow

HLC_STATUSES = ("open", "in_progress", "resolved", "verified", "closed", "rejected")
# Hot Loop Check types (Phase 4 revision of the Phase 3 allowlist).
HLC_CHECK_TYPES = ("full_loop", "input", "output", "interlock", "alarm", "other")
HLC_OUTCOMES = ("pass", "fail", "partial", "not_run")


class HlcRecord(TimestampedBase):
    __tablename__ = "hlc_records"
    # Mirrors migration 0004's partial unique index (DATABASE_SCHEMA §7.3).
    __table_args__ = (
        Index("uq_hlc_project_reference", "project_id", "reference", unique=True,
              sqlite_where=text("deleted_at IS NULL"),
              postgresql_where=text("deleted_at IS NULL")),
        CheckConstraint("outcome IN ('pass','fail','partial','not_run')",
                        name="ck_hlc_outcome"),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    control_sequence_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("control_sequences.id", ondelete="SET NULL"), nullable=True, index=True
    )
    reference: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    check_type: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="open", nullable=False)
    result: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Phase 4 (migration 0005): Hot Loop Check outcome + who/when.
    outcome: Mapped[str] = mapped_column(String(16), default="not_run", nullable=False)
    performed_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    performed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class HlcIoPoint(Base):
    """Link table: an HLC record may reference many IO points.

    No `organisation_id` on the link table — scoping is via the joined
    parents; queries must join through `hlc_records` and filter by its
    `organisation_id` (DATABASE_SCHEMA §7.3)."""

    __tablename__ = "hlc_io_points"

    hlc_record_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("hlc_records.id", ondelete="CASCADE"), primary_key=True
    )
    io_point_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("io_points.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
