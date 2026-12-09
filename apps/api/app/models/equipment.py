from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase


class Equipment(TimestampedBase):
    """An equipment item (DATABASE_SCHEMA §6.1).

    Phase 2: `system_id` is required at the API level (a piece of
    equipment belongs to a system); the column stays nullable in the
    database per the Phase 0 schema. `code` and `description` are Phase 2
    additions; recorded in DATABASE_SCHEMA §6.1.
    """

    __tablename__ = "equipment"

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    system_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("systems.id", ondelete="SET NULL"), nullable=True, index=True
    )
    building_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("buildings.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    tag: Mapped[str | None] = mapped_column(String(128), nullable=True)
    equipment_type: Mapped[str] = mapped_column(String(64), nullable=False, default="other")
    manufacturer: Mapped[str | None] = mapped_column(String(255), nullable=True)
    model: Mapped[str | None] = mapped_column(String(255), nullable=True)
    location: Mapped[str | None] = mapped_column(Text, nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    equipment_metadata: Mapped[dict] = mapped_column("metadata", JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
