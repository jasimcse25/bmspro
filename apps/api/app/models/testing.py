"""Test cases and executions — FAT/SFAT/SAT (DATABASE_SCHEMA §8, Phase 4).

One `test_cases` table discriminated by `test_type` (`fat`/`sfat`/
`sat`; SFAT = Site Factory Acceptance Test). "Test plans" in the
roadmap/brief are the per-type grouping of test cases — there is NO
separate `test_plans` table (recorded in DATABASE_SCHEMA §8).

Executions are immutable history: there is no PATCH endpoint for
them. A test case links to requirements and IO points via the link
tables below (no `organisation_id` on link tables — scoped via the
parent test case, as with `hlc_io_points`).
"""
from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Index, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampedBase, _utcnow

TEST_TYPES = ("fat", "sfat", "sat")
TEST_CASE_STATUSES = ("draft", "ready", "deprecated")
TEST_EXECUTION_STATUSES = ("not_run", "in_progress", "passed", "failed", "blocked", "skipped")
STEP_RESULTS = ("pass", "fail", "skip", "blocked")
SIGN_OFF_ROLES = ("witness", "approver")


class TestCase(TimestampedBase):
    __tablename__ = "test_cases"
    # Mirrors migration 0006's partial unique index (DATABASE_SCHEMA §8.1).
    __table_args__ = (
        Index("uq_test_cases_project_type_reference", "project_id", "test_type", "reference",
              unique=True,
              sqlite_where=text("deleted_at IS NULL"),
              postgresql_where=text("deleted_at IS NULL")),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    test_type: Mapped[str] = mapped_column(String(16), nullable=False)
    reference: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    preconditions: Mapped[str | None] = mapped_column(Text, nullable=True)
    steps: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    expected_result: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="draft", nullable=False)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class TestExecution(TimestampedBase):
    """One run of a test case. Immutable — no PATCH endpoint exists.

    Scoped transitively via `test_cases` (DATABASE_SCHEMA §1.3): no
    `organisation_id` column of its own. `step_results` is a JSON list
    of `{step: int, result: pass|fail|skip|blocked, notes?}` (Phase 4
    addition to API §19.2). Sign-off sets `witnessed_by`/`witnessed_at`
    or `approved_by`/`approved_at` once only, and only when the
    execution status is `passed` (enforced in the router).
    """

    __tablename__ = "test_executions"

    test_case_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("test_cases.id", ondelete="CASCADE"), nullable=False, index=True
    )
    executed_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    status: Mapped[str] = mapped_column(String(32), default="not_run", nullable=False)
    result_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    step_results: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    evidence_storage_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    executed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    witnessed_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    witnessed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    approved_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # No soft-delete: executions are immutable history (DATABASE_SCHEMA §8.2).


class TestCaseRequirement(Base):
    """Link table: test case ↔ requirement (composite PK, CASCADE both sides)."""

    __tablename__ = "test_case_requirements"

    test_case_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("test_cases.id", ondelete="CASCADE"), primary_key=True
    )
    requirement_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("requirements.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class TestCaseIoPoint(Base):
    """Link table: test case ↔ IO point (composite PK, CASCADE both sides)."""

    __tablename__ = "test_case_io_points"

    test_case_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("test_cases.id", ondelete="CASCADE"), primary_key=True
    )
    io_point_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("io_points.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
