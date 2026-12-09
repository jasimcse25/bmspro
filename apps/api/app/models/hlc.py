"""HLC records (DATABASE_SCHEMA §7.3, Phase 3).

"HLC" is a high-level check/logic record linked to a control sequence
and to IO points (via the `hlc_io_points` link table). The exact
expansion of "HLC" is STILL unconfirmed by Md — this module uses the
schema's wording and nothing else; see IMPLEMENTATION_STATUS.md
(Phase 3 handover note). If Md confirms a different meaning, the table
is revised by migration, not by silent reinterpretation.
"""
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampedBase, _utcnow

HLC_STATUSES = ("open", "in_progress", "resolved", "verified", "closed", "rejected")
HLC_CHECK_TYPES = ("logic", "interlock", "alarm", "energy", "other")


class HlcRecord(TimestampedBase):
    __tablename__ = "hlc_records"
    # Mirrors migration 0004's partial unique index (DATABASE_SCHEMA §7.3).
    __table_args__ = (
        Index("uq_hlc_project_reference", "project_id", "reference", unique=True,
              sqlite_where=text("deleted_at IS NULL"),
              postgresql_where=text("deleted_at IS NULL")),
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
