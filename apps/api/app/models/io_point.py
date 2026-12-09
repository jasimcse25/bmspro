from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase


class IoPoint(TimestampedBase):
    __tablename__ = "io_points"

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Parent ids are plain UUID strings in Phase 1: controllers/equipment/
    # systems tables land in Phase 2, so no FK exists yet (a FK to a
    # non-existent table would break Postgres DDL). Phase 2 adds the FKs.
    controller_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    equipment_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    system_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    # tag is the point tag, unique per project (DATABASE_SCHEMA §6.3).
    tag: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # point_type per schema: AI | AO | DI | DO | AV | BV | MV. Phase 0 used
    # free-form values (e.g. "analog_input"); both are accepted in v1 and
    # the API validates against the schema list when a value is given.
    point_type: Mapped[str] = mapped_column(String(64), nullable=False, default="AI")
    signal_type: Mapped[str | None] = mapped_column(String(64), nullable=True)
    engineering_unit: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Kept for Phase 0 compatibility; mirrors engineering_unit.
    unit: Mapped[str | None] = mapped_column(String(64), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_critical: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Attribute is point_metadata: `metadata` is reserved by SQLAlchemy's
    # Declarative API; the DB column stays `metadata`.
    point_metadata: Mapped[dict] = mapped_column("metadata", JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
