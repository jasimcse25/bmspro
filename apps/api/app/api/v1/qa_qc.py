"""QA/QC issues + comments (API_SPECIFICATION §26, Phase 5).

Status lifecycle (enforced here, transition table in
`app/models/qa_qc.py::QA_QC_TRANSITIONS` and documented in API
§26): open → in_progress → resolved → verified → closed, plus
`rejected` as a terminal outcome from open / in_progress. Any other
transition → 422. Entering `resolved` stamps `resolved_at`;
entering `verified` stamps `verified_at`.

`reference` is unique per project (409 on clash, including on
PATCH-rename — references are not renamed by PATCH; the field is
not in the update schema). `related_*` ids must belong to the same
project + organisation (else 400) and `assigned_to` must be a member
of the organisation (else 400).

Comments are a real mechanism: POST .../comments records author +
timestamp in `qa_qc_comments` (audit-logged); GET .../comments
lists them envelope-paginated. A PATCH that appends to a notes
history is deliberately NOT the comments mechanism.
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.equipment import Equipment
from app.models.io_point import IoPoint
from app.models.qa_qc import QA_QC_TRANSITIONS, QaQcComment, QaQcIssue
from app.models.testing import TestCase
from app.models.user import Membership, User
from app.schemas.qa_qc import (
    QaQcCommentCreate,
    QaQcCommentRead,
    QaQcIssueCreate,
    QaQcIssueRead,
    QaQcIssueUpdate,
)

router = APIRouter(tags=["qa_qc"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer", "qa"))
_DELETE = Depends(require_roles("owner", "admin"))


def _scoped_issue(db: Session, org_id: str, project_id: str, issue_id: str) -> QaQcIssue:
    issue = (
        db.query(QaQcIssue)
        .filter_by(id=issue_id, organisation_id=org_id, project_id=project_id)
        .filter(QaQcIssue.deleted_at.is_(None))
        .first()
    )
    if issue is None:
        raise ApiError(404, "not_found", "QA/QC issue not found")
    return issue


def _check_reference_unique(db: Session, project_id: str, reference: str,
                            exclude_id: str | None = None) -> None:
    q = (
        db.query(QaQcIssue)
        .filter_by(project_id=project_id, reference=reference)
        .filter(QaQcIssue.deleted_at.is_(None))
    )
    if exclude_id:
        q = q.filter(QaQcIssue.id != exclude_id)
    if q.first() is not None:
        raise ApiError(409, "conflict",
                       f"Reference '{reference}' already exists in this project")


def _validate_relations(db: Session, org_id: str, project_id: str,
                        io_point_id: str | None, equipment_id: str | None,
                        test_case_id: str | None, assigned_to: str | None) -> None:
    if io_point_id:
        point = (
            db.query(IoPoint)
            .filter_by(id=io_point_id, organisation_id=org_id, project_id=project_id)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if point is None:
            raise ApiError(400, "validation_error",
                           f"related_io_point_id {io_point_id} was not found in this project")
    if equipment_id:
        item = (
            db.query(Equipment)
            .filter_by(id=equipment_id, organisation_id=org_id, project_id=project_id)
            .filter(Equipment.deleted_at.is_(None))
            .first()
        )
        if item is None:
            raise ApiError(400, "validation_error",
                           f"related_equipment_id {equipment_id} was not found in this project")
    if test_case_id:
        case = (
            db.query(TestCase)
            .filter_by(id=test_case_id, organisation_id=org_id, project_id=project_id)
            .filter(TestCase.deleted_at.is_(None))
            .first()
        )
        if case is None:
            raise ApiError(400, "validation_error",
                           f"related_test_case_id {test_case_id} was not found in this project")
    if assigned_to:
        member = (
            db.query(Membership)
            .filter_by(organisation_id=org_id, user_id=assigned_to)
            .filter(Membership.deleted_at.is_(None))
            .first()
        )
        if member is None:
            raise ApiError(400, "validation_error",
                           f"assigned_to {assigned_to} is not a member of this organisation")
        # The user row itself must exist (a membership implies it, but
        # guard against a dangling reference).
        if db.query(User).filter_by(id=assigned_to).first() is None:
            raise ApiError(400, "validation_error",
                           f"assigned_to {assigned_to} was not found")


@router.post("/projects/{project_id}/qa-qc-issues", response_model=QaQcIssueRead, status_code=201)
def create_issue(project_id: str, payload: QaQcIssueCreate,
                 ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    _check_reference_unique(db, project_id, payload.reference)
    _validate_relations(db, ctx.organisation_id, project_id,
                        payload.related_io_point_id, payload.related_equipment_id,
                        payload.related_test_case_id, payload.assigned_to)
    issue = QaQcIssue(organisation_id=ctx.organisation_id, project_id=project_id,
                      created_by=ctx.user.id, status="open",
                      **payload.model_dump())
    db.add(issue)
    write_audit(db, action="create", resource_type="qa_qc_issue",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=issue.id,
                details={"reference": issue.reference, "severity": issue.severity,
                         "project_id": project_id})
    db.commit()
    db.refresh(issue)
    return issue


@router.get("/projects/{project_id}/qa-qc-issues", response_model=Page[QaQcIssueRead])
def list_issues(project_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db),
                page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100),
                status: str | None = None, severity: str | None = None,
                category: str | None = None, assigned_to: str | None = None,
                search: str | None = None):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (db.query(QaQcIssue)
         .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
         .filter(QaQcIssue.deleted_at.is_(None)))
    if status:
        q = q.filter(QaQcIssue.status == status)
    if severity:
        q = q.filter(QaQcIssue.severity == severity)
    if category:
        q = q.filter(QaQcIssue.category == category)
    if assigned_to:
        q = q.filter(QaQcIssue.assigned_to == assigned_to)
    if search:
        like = f"%{search}%"
        q = q.filter(QaQcIssue.reference.ilike(like) | QaQcIssue.title.ilike(like)
                     | QaQcIssue.description.ilike(like))
    return paginate(q.order_by(QaQcIssue.created_at), page, page_size)


@router.get("/projects/{project_id}/qa-qc-issues/{issue_id}", response_model=QaQcIssueRead)
def get_issue(project_id: str, issue_id: str,
              ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    return _scoped_issue(db, ctx.organisation_id, project_id, issue_id)


@router.patch("/projects/{project_id}/qa-qc-issues/{issue_id}", response_model=QaQcIssueRead)
def update_issue(project_id: str, issue_id: str, payload: QaQcIssueUpdate,
                 ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    issue = _scoped_issue(db, ctx.organisation_id, project_id, issue_id)
    fields = payload.model_dump(exclude_unset=True)
    new_status = fields.get("status")
    if new_status is not None and new_status != issue.status:
        if new_status not in QA_QC_TRANSITIONS.get(issue.status, ()):
            raise ApiError(422, "validation_error",
                           f"Illegal QA/QC status transition: '{issue.status}' → '{new_status}'. "
                           f"Legal transitions from '{issue.status}': "
                           f"{', '.join(QA_QC_TRANSITIONS[issue.status]) or 'none (terminal)'}")
        if new_status == "resolved":
            issue.resolved_at = utcnow()
        if new_status == "verified":
            issue.verified_at = utcnow()
    _validate_relations(db, ctx.organisation_id, project_id,
                        fields.get("related_io_point_id") if "related_io_point_id" in fields else None,
                        fields.get("related_equipment_id") if "related_equipment_id" in fields else None,
                        fields.get("related_test_case_id") if "related_test_case_id" in fields else None,
                        fields.get("assigned_to") if "assigned_to" in fields else None)
    changed = []
    for field, value in fields.items():
        setattr(issue, field, value)
        changed.append(field)
    write_audit(db, action="update", resource_type="qa_qc_issue",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=issue.id, details={"fields": changed})
    db.commit()
    db.refresh(issue)
    return issue


@router.delete("/projects/{project_id}/qa-qc-issues/{issue_id}", status_code=204)
def delete_issue(project_id: str, issue_id: str,
                 ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    issue = _scoped_issue(db, ctx.organisation_id, project_id, issue_id)
    issue.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="qa_qc_issue",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=issue.id, details={"soft_delete": True})
    db.commit()
    return None


# ------------------------------------------------------------------- comments
@router.post("/projects/{project_id}/qa-qc-issues/{issue_id}/comments",
             response_model=QaQcCommentRead, status_code=201)
def add_comment(project_id: str, issue_id: str, payload: QaQcCommentCreate,
                ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    issue = _scoped_issue(db, ctx.organisation_id, project_id, issue_id)
    comment = QaQcComment(issue_id=issue.id, author_id=ctx.user.id,
                          created_by=ctx.user.id, text=payload.text)
    db.add(comment)
    db.flush()
    write_audit(db, action="create", resource_type="qa_qc_comment",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=comment.id,
                details={"issue_id": issue.id, "project_id": project_id})
    db.commit()
    db.refresh(comment)
    return comment


@router.get("/projects/{project_id}/qa-qc-issues/{issue_id}/comments",
            response_model=Page[QaQcCommentRead])
def list_comments(project_id: str, issue_id: str,
                  ctx: TenantContext = _READ, db: Session = Depends(get_db),
                  page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100)):
    scoped_project(db, ctx.organisation_id, project_id)
    issue = _scoped_issue(db, ctx.organisation_id, project_id, issue_id)
    q = db.query(QaQcComment).filter_by(issue_id=issue.id)
    return paginate(q.order_by(QaQcComment.created_at), page, page_size)
