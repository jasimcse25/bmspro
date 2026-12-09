"""Siemens / Desigo workspace items (DATABASE_SCHEMA §§9.4–9.5, Phase 5).

OFFLINE / import-based data organisation only. **No native Siemens
ABT Site or Desigo CC integration is claimed or built** — there is no
live connection to any Siemens/Desigo system, no socket/network client
code in this module or in the workspace routers, and no endpoint here
contacts a device. Items are project data (manual or imported from a
file) optionally linked to IO points / equipment by tag within the
same project + organisation.

The two tables are deliberately separate (not one generic table) so
Siemens and Desigo semantics can diverge without coupling.
"""
from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase

SIEMENS_ITEM_TYPES = ("datapoint", "program", "device", "note")
DESIGO_ITEM_TYPES = ("datapoint", "graphic", "trend", "alarm", "note")


class SiemensItem(TimestampedBase):
    __tablename__ = "siemens_items"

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
    reference: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str | None] = mapped_column(Text, nullable=True)
    item_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    source: Mapped[str | None] = mapped_column(String(64), nullable=True)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class DesigoItem(TimestampedBase):
    __tablename__ = "desigo_items"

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
    reference: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str | None] = mapped_column(Text, nullable=True)
    item_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    source: Mapped[str | None] = mapped_column(String(64), nullable=True)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
