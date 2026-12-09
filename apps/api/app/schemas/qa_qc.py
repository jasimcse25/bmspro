"""QA/QC + handover schemas (API_SPECIFICATION §§26–27, Phase 5)."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.qa_qc import HANDOVER_STATUSES, ISSUE_SEVERITIES, ISSUE_STATUSES


# -------------------------------------------------------------------- QA/QC
class QaQcIssueCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1)
    description: str | None = None
    severity: str = Field(default="minor", pattern="|".join(ISSUE_SEVERITIES))
    category: str | None = None
    related_io_point_id: str | None = None
    related_equipment_id: str | None = None
    related_test_case_id: str | None = None
    assigned_to: str | None = None
    due_at: datetime | None = None


class QaQcIssueUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1)
    description: str | None = None
    severity: str | None = Field(default=None, pattern="|".join(ISSUE_SEVERITIES))
    status: str | None = Field(default=None, pattern="|".join(ISSUE_STATUSES))
    category: str | None = None
    related_io_point_id: str | None = None
    related_equipment_id: str | None = None
    related_test_case_id: str | None = None
    assigned_to: str | None = None
    due_at: datetime | None = None


class QaQcIssueRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    reference: str
    title: str
    description: str | None = None
    severity: str
    status: str
    category: str | None = None
    related_io_point_id: str | None = None
    related_equipment_id: str | None = None
    related_test_case_id: str | None = None
    assigned_to: str | None = None
    due_at: datetime | None = None
    resolved_at: datetime | None = None
    verified_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class QaQcCommentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1)


class QaQcCommentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    issue_id: str
    author_id: str | None = None
    text: str
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


# ------------------------------------------------------------------ handover
class ChecklistItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    item: str = Field(min_length=1)
    done: bool = False
    done_by: str | None = None
    done_at: datetime | None = None


class HandoverReadiness(BaseModel):
    ready: bool
    missing: list[str] = Field(default_factory=list)


class HandoverPackageCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1)
    checklist: list[ChecklistItem] = Field(default_factory=list)
    document_ids: list[str] = Field(default_factory=list)
    notes: str | None = None


class HandoverPackageUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1)
    status: str | None = Field(default=None, pattern="|".join(HANDOVER_STATUSES))
    checklist: list[ChecklistItem] | None = None
    document_ids: list[str] | None = None
    notes: str | None = None


class HandoverPackageRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    project_id: str
    name: str
    status: str
    checklist: list[dict] = Field(default_factory=list)
    document_ids: list[str] = Field(default_factory=list)
    signed_off_by: str | None = None
    signed_off_at: datetime | None = None
    notes: str | None = None
    readiness: HandoverReadiness | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class HandoverSignOffRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str | None = None
