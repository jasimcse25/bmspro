"""QA/QC issues + comments, handover packages (DATABASE_SCHEMA §11, Phase 5).

QA/QC status lifecycle (enforced in the router, documented in
API §26): open → in_progress → resolved → verified → closed, plus
`rejected` as a terminal outcome from open / in_progress. Any other
transition → 422.

Comments are a real mechanism, not a PATCH-notes append: a small
`qa_qc_comments` table (Phase 5 addition, migration 0007; recorded
in DATABASE_SCHEMA §11.1) with author + timestamp per comment.

Handover: checklist is JSON on the package; linked documents live in
the `handover_documents` link table (composite PK, CASCADE both
sides, scoped via the package).
"""
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    JSON,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampedBase, _utcnow

ISSUE_STATUSES = ("open", "in_progress", "resolved", "verified", "closed", "rejected")
ISSUE_SEVERITIES = ("critical", "major", "minor", "observation")
HANDOVER_STATUSES = ("draft", "in_review", "ready", "signed_off", "rejected")

# Legal status transitions for QA/QC issues (API §26). `closed` and
# `rejected` are terminal.
QA_QC_TRANSITIONS: dict[str, tuple[str, ...]] = {
    "open": ("in_progress", "rejected"),
    "in_progress": ("resolved", "rejected"),
    "resolved": ("verified", "in_progress"),
    "verified": ("closed", "resolved"),
    "closed": (),
    "rejected": (),
}


class QaQcIssue(TimestampedBase):
    __tablename__ = "qa_qc_issues"
    __table_args__ = (
        Index("uq_qa_qc_project_reference", "project_id", "reference", unique=True,
              sqlite_where=text("deleted_at IS NULL"),
              postgresql_where=text("deleted_at IS NULL")),
        CheckConstraint(
            "severity IN ('critical','major','minor','observation')",
            name="ck_qa_qc_severity"),
        CheckConstraint(
            "status IN ('open','in_progress','resolved','verified','closed','rejected')",
            name="ck_qa_qc_status"),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    reference: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    severity: Mapped[str] = mapped_column(String(16), default="minor", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="open", nullable=False)
    category: Mapped[str | None] = mapped_column(String(64), nullable=True)
    related_io_point_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True
    )
    related_equipment_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("equipment.id", ondelete="SET NULL"), nullable=True
    )
    related_test_case_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("test_cases.id", ondelete="SET NULL"), nullable=True
    )
    assigned_to: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class QaQcComment(TimestampedBase):
    """One comment on a QA/QC issue. Append-only in practice (no
    PATCH/DELETE endpoint). Scoped transitively via the issue
    (DATABASE_SCHEMA §1.3 pattern)."""

    __tablename__ = "qa_qc_comments"

    issue_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("qa_qc_issues.id", ondelete="CASCADE"), nullable=False, index=True
    )
    author_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    text: Mapped[str] = mapped_column(Text, nullable=False)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # No soft-delete: comments are history.


class HandoverPackage(TimestampedBase):
    __tablename__ = "handover_packages"
    __table_args__ = (
        CheckConstraint(
            "status IN ('draft','in_review','ready','signed_off','rejected')",
            name="ck_handover_status"),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="draft", nullable=False)
    checklist: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    signed_off_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    signed_off_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class HandoverDocument(Base):
    """Link table: handover package ↔ document (composite PK, CASCADE
    both sides). No `organisation_id` — scoped via the package."""

    __tablename__ = "handover_documents"

    handover_package_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("handover_packages.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
