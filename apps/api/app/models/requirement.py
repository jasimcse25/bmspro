"""Requirements (DATABASE_SCHEMA §7.1, Phase 3).

`ai_extracted=True` means the row was created by AI extraction from a
document (linked via `ai_session_id`); it always requires human review
(`status` stays `draft` until a human verifies it). Requirements created
by the deterministic local extraction (no provider configured) carry
`ai_extracted=False` — local parsing is never presented as AI output;
the session result records the extraction mode instead.
"""
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase

REQUIREMENT_STATUSES = ("draft", "in_review", "approved", "implemented", "verified", "rejected")
REQUIREMENT_PRIORITIES = ("critical", "high", "medium", "low")
REQUIREMENT_CATEGORIES = ("functional", "performance", "safety", "interface", "other")


class Requirement(TimestampedBase):
    __tablename__ = "requirements"
    # Mirrors migration 0004's partial unique index (DATABASE_SCHEMA §7.1):
    # UNIQUE (project_id, reference) where not soft-deleted. Declared here
    # too so create_all-based tests enforce it, not just migrated DBs.
    __table_args__ = (
        Index("uq_requirements_project_reference", "project_id", "reference", unique=True,
              sqlite_where=text("deleted_at IS NULL"),
              postgresql_where=text("deleted_at IS NULL")),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    source_document_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("documents.id", ondelete="SET NULL"), nullable=True, index=True
    )
    reference: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    category: Mapped[str | None] = mapped_column(String(64), nullable=True)
    priority: Mapped[str | None] = mapped_column(String(32), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="draft", nullable=False)
    ai_extracted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    ai_session_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("ai_sessions.id", ondelete="SET NULL"), nullable=True
    )
    verified_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
