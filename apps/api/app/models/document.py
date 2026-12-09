"""Documents + revisions (DATABASE_SCHEMA §5, Phase 2 implementation).

Phase 2 deviations from the Phase 0 schema, recorded in DATABASE_SCHEMA
§5.1:
- `title` is implemented as `name`, and `document_type` / `status` /
  `storage_key` / `content_hash_sha256` / `file_size_bytes` / `mime_type`
  on the document row are NOT implemented: the document carries `name` +
  `description` and points at its current revision, which carries the
  per-file facts (filename, content_type, size_bytes, sha256,
  storage_path). `document_type`/`status` are later-phase additions.
- `project_id` is NULLABLE in Phase 2 (organisation-level documents
  exist); the Phase 0 schema required it.
- `documents.current_revision_id` is a plain UUID string (no FK) to avoid
  a circular DDL dependency between the two tables; the application sets
  it after each revision is created.
- `document_revisions` has no soft-delete (immutable history, per §5.2).
"""
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase


class Document(TimestampedBase):
    __tablename__ = "documents"

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("projects.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    current_revision_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class DocumentRevision(TimestampedBase):
    __tablename__ = "document_revisions"
    __table_args__ = (UniqueConstraint("document_id", "revision_number", name="uq_doc_revision_number"),)

    document_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, index=True
    )
    revision_number: Mapped[int] = mapped_column(Integer, nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str | None] = mapped_column(String(128), nullable=True)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    storage_path: Mapped[str] = mapped_column(String(512), nullable=False)
    uploaded_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
