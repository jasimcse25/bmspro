from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase


class Controller(TimestampedBase):
    """A controller (DATABASE_SCHEMA §6.2).

    Phase 2 decisions (recorded in DATABASE_SCHEMA §6.2):
    - `building_id` is added: a controller belongs to a building and/or
      a system (and optionally an equipment item). At least one of
      building_id / system_id / equipment_id is required at the API level.
    - `code` and `description` are added.
    - `project_id` is required (a controller always belongs to a project).
    """

    __tablename__ = "controllers"

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    building_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("buildings.id", ondelete="SET NULL"), nullable=True, index=True
    )
    system_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("systems.id", ondelete="SET NULL"), nullable=True, index=True
    )
    equipment_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("equipment.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    controller_type: Mapped[str] = mapped_column(String(64), nullable=False, default="other")
    vendor: Mapped[str | None] = mapped_column(String(255), nullable=True)
    model: Mapped[str | None] = mapped_column(String(255), nullable=True)
    firmware_version: Mapped[str | None] = mapped_column(String(64), nullable=True)
    network_address: Mapped[str | None] = mapped_column(String(255), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    controller_metadata: Mapped[dict] = mapped_column("metadata", JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
