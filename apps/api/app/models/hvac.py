"""HVAC profiles (DATABASE_SCHEMA §9.1, Phase 4).

Engineering data only (schedules, setpoints, operating modes) — never
a live control path. `settings` is JSON validated by the API
(`profile_type` determines the expected shape loosely; the API
requires a JSON object). Built-in HVAC *templates* (AHU, FCU, VAV,
chiller plant, pump set) live in code (`app/hvac/templates.py`), not
in a `hvac_templates` DB table — see DATABASE_SCHEMA §9.1.
"""
from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase

HVAC_PROFILE_TYPES = ("schedule", "setpoint", "operating_mode", "other")


class HvacProfile(TimestampedBase):
    __tablename__ = "hvac_profiles"

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    system_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("systems.id", ondelete="SET NULL"), nullable=True, index=True
    )
    equipment_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("equipment.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    profile_type: Mapped[str] = mapped_column(String(32), nullable=False)
    settings: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
