"""Control sequences — SDS (Sequence Description) / SOO (Sequence of
Operation) (DATABASE_SCHEMA §7.2, Phase 3).

One row per sequence *version*. `UNIQUE (project_id, reference, version)`
where not soft-deleted. Lifecycle: draft → in_review → approved →
superseded. An approved version is never edited in place — a new version
is created instead, and approving it supersedes the previously approved
version of the same reference. `ai_generated=True` means the content was
drafted by the AI gateway (linked via `ai_session_id`); it is unverified
assistance until a human approves it (`approved_by`/`approved_at`).
"""
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase

SEQUENCE_TYPES = ("sds", "soo")
SEQUENCE_STATUSES = ("draft", "in_review", "approved", "superseded", "archived")


class ControlSequence(TimestampedBase):
    __tablename__ = "control_sequences"
    # Mirrors migration 0004's partial unique index (DATABASE_SCHEMA §7.2).
    __table_args__ = (
        Index("uq_sequences_project_reference_version", "project_id", "reference", "version",
              unique=True, sqlite_where=text("deleted_at IS NULL"),
              postgresql_where=text("deleted_at IS NULL")),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    system_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("systems.id", ondelete="SET NULL"), nullable=True
    )
    reference: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    sequence_type: Mapped[str] = mapped_column(String(16), nullable=False)
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="draft", nullable=False)
    source_document_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("documents.id", ondelete="SET NULL"), nullable=True
    )
    ai_generated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    ai_session_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("ai_sessions.id", ondelete="SET NULL"), nullable=True
    )
    approved_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
