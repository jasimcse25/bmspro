from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class DocumentRevisionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    document_id: str
    revision_number: int
    filename: str
    content_type: str | None = None
    size_bytes: int
    sha256: str
    storage_path: str
    uploaded_by: str | None = None
    created_at: datetime


class DocumentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str | None = None
    name: str
    description: str | None = None
    current_revision_id: str | None = None
    current_revision: DocumentRevisionRead | None = None
    revision_count: int = 0
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class DocumentDetailRead(DocumentRead):
    revisions: list[DocumentRevisionRead] = Field(default_factory=list)


class DocumentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    project_id: str | None = None
