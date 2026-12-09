"""Reports (DATABASE_SCHEMA §11.3, Phase 4).

A report is generated metadata in Postgres + a file in storage
(local filesystem in Phase 4; S3 replacement is a Phase 6 item).

**Phase 4 deviation from API §30 (recorded in the API doc and in
IMPLEMENTATION_STATUS.md):** the roadmap says generation runs as an
async Celery job, but no Celery worker runs in this VM, so reports
are generated IN-PROCESS in the POST request (status moves
pending → processing → completed/failed inside the request; the
client still polls `GET /{id}` and the 202 response contract is
unchanged). Celery is a pinned dependency but no worker is started
or claimed. Download returns a generated CSV file (CSV for
`io_list`/`test_summary`; CSV for `project_summary` too — one format,
documented in API §30). Downloads are audited.
"""
from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase

REPORT_TYPES = ("project_summary", "io_list", "test_summary")
REPORT_STATUSES = ("pending", "processing", "completed", "failed")


class Report(TimestampedBase):
    __tablename__ = "reports"

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    report_type: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="pending", nullable=False)
    storage_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    parameters: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    generated_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    generated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
