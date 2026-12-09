"""Requirements (API_SPECIFICATION §16, Phase 3).

Nested under /projects/{project_id}/requirements for collections and
for the AI extraction endpoint; item routes are /requirements/{id}.
Tenant-scoped like projects: the parent project must belong to the
active organisation or the request 404s. Roles: create/update
owner|admin|engineer, qa may PATCH `status` only, verify/reject
qa|owner|admin, delete owner|admin, read any member. Soft-delete.
Lists use the Phase 2 pagination envelope.

AI extraction (`POST .../requirements/extract`) creates an ai_session
and runs the same extraction as POST /ai/analyse-document; extracted
rows are draft + unverified until a human verifies them. Review
findings from review_engineering_requirements are advisory only and do
NOT change requirement status.
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.ai.errors import (
    AiAuthorisationRequiredError,
    AiCancelledError,
    AiEntitlementError,
    AiProviderError,
    AiValidationError,
    NotConfiguredError,
)
from app.ai.gateway import AiOrchestrationService, get_ai_service
from app.ai.tasks import new_session, run_analyse_document
from app.api.v1.ai_common import audit_session_start, map_gateway_error, start_response
from app.api.v1.common import apply_update, scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.document import Document
from app.models.requirement import Requirement
from app.schemas.ai import AnalyseDocumentRequest
from app.schemas.requirement import (
    RequirementCreate,
    RequirementRead,
    RequirementReviewNote,
    RequirementUpdate,
)

router = APIRouter(tags=["requirements"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_QA_WRITE = Depends(require_roles("owner", "admin", "engineer", "qa"))
_REVIEW = Depends(require_roles("qa", "owner", "admin"))
_DELETE = Depends(require_roles("owner", "admin"))


def _check_reference_unique(db: Session, project_id: str, reference: str) -> None:
    existing = (
        db.query(Requirement)
        .filter_by(project_id=project_id, reference=reference)
        .filter(Requirement.deleted_at.is_(None))
        .first()
    )
    if existing is not None:
        raise ApiError(409, "conflict", f"Reference '{reference}' already exists in this project")


def _scoped_requirement(db: Session, org_id: str, requirement_id: str) -> Requirement:
    return scoped_row(db, Requirement, org_id, requirement_id, "Requirement")


@router.post("/projects/{project_id}/requirements", response_model=RequirementRead, status_code=201)
def create_requirement(
    project_id: str,
    payload: RequirementCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    _check_reference_unique(db, project_id, payload.reference)
    if payload.source_document_id:
        doc = (
            db.query(Document)
            .filter_by(id=payload.source_document_id, organisation_id=ctx.organisation_id)
            .filter(Document.deleted_at.is_(None))
            .first()
        )
        if doc is None:
            raise ApiError(404, "not_found", "Source document not found")
    requirement = Requirement(
        organisation_id=ctx.organisation_id, project_id=project_id, created_by=ctx.user.id,
        **payload.model_dump(),
    )
    db.add(requirement)
    write_audit(db, action="create", resource_type="requirement", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=requirement.id,
                details={"reference": requirement.reference, "project_id": project_id})
    db.commit()
    db.refresh(requirement)
    return requirement


@router.get("/projects/{project_id}/requirements", response_model=Page[RequirementRead])
def list_requirements(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    status: str | None = None,
    category: str | None = None,
    priority: str | None = None,
    ai_extracted: bool | None = None,
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(Requirement)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(Requirement.deleted_at.is_(None))
    )
    if status:
        q = q.filter(Requirement.status == status)
    if category:
        q = q.filter(Requirement.category == category)
    if priority:
        q = q.filter(Requirement.priority == priority)
    if ai_extracted is not None:
        q = q.filter(Requirement.ai_extracted == ai_extracted)
    if search:
        like = f"%{search}%"
        q = q.filter(
            Requirement.reference.ilike(like) | Requirement.title.ilike(like)
            | Requirement.description.ilike(like)
        )
    return paginate(q.order_by(Requirement.reference, Requirement.created_at), page, page_size)


@router.post("/projects/{project_id}/requirements/extract", status_code=202)
async def extract_requirements(
    project_id: str,
    payload: AnalyseDocumentRequest,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
    service: AiOrchestrationService = Depends(get_ai_service),
):
    scoped_project(db, ctx.organisation_id, project_id)
    document = (
        db.query(Document)
        .filter_by(id=payload.document_id, organisation_id=ctx.organisation_id)
        .filter(Document.deleted_at.is_(None))
        .first()
    )
    if document is None:
        raise ApiError(404, "not_found", "Document not found")
    if payload.task is not None and payload.task != "analyse_document":
        raise ApiError(400, "validation_error",
                       "task must be 'analyse_document' for this endpoint")
    if document.project_id is not None and document.project_id != project_id:
        raise ApiError(404, "not_found", "Document not found in this project")
    session = new_session(
        db, organisation_id=ctx.organisation_id, user_id=ctx.user.id,
        task_type="analyse_document", project_id=project_id, document_id=document.id,
        authorised=payload.authorised_to_send_externally,
        input_summary=f"Document: {document.name}",
    )
    audit_session_start(db, ctx, session)
    db.commit()
    try:
        await run_analyse_document(db, service, session, document, project_id,
                                   authorised=payload.authorised_to_send_externally,
                                   org_consent=ctx.organisation.ai_consent_external_providers)
    except (AiAuthorisationRequiredError, AiEntitlementError, NotConfiguredError, AiCancelledError) as exc:
        raise map_gateway_error(exc, session) from None
    except (AiProviderError, AiValidationError):
        db.refresh(session)
        return start_response(session)
    return start_response(session)


@router.get("/requirements/{requirement_id}", response_model=RequirementRead)
def get_requirement(requirement_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _scoped_requirement(db, ctx.organisation_id, requirement_id)


@router.patch("/requirements/{requirement_id}", response_model=RequirementRead)
def update_requirement(
    requirement_id: str,
    payload: RequirementUpdate,
    ctx: TenantContext = _QA_WRITE,
    db: Session = Depends(get_db),
):
    requirement = _scoped_requirement(db, ctx.organisation_id, requirement_id)
    fields = payload.model_dump(exclude_unset=True)
    if ctx.role == "qa":
        # qa may update `status` only (API_SPECIFICATION §16).
        disallowed = set(fields) - {"status"}
        if disallowed:
            raise ApiError(403, "forbidden", f"Role 'qa' may only update status, not {sorted(disallowed)}")
    if fields.get("status") in ("verified", "rejected"):
        # Verification/rejection record the reviewer; use the dedicated
        # endpoints, not a bare status PATCH.
        raise ApiError(400, "validation_error",
                       "Use /verify or /reject to mark a requirement verified or rejected")
    changed = apply_update(requirement, payload, "metadata")
    write_audit(db, action="update", resource_type="requirement", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=requirement.id, details={"fields": changed})
    db.commit()
    db.refresh(requirement)
    return requirement


@router.delete("/requirements/{requirement_id}", status_code=204)
def delete_requirement(requirement_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    requirement = _scoped_requirement(db, ctx.organisation_id, requirement_id)
    requirement.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="requirement", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=requirement.id, details={"soft_delete": True})
    db.commit()
    return None


@router.post("/requirements/{requirement_id}/verify", response_model=RequirementRead)
def verify_requirement(
    requirement_id: str,
    payload: RequirementReviewNote,
    ctx: TenantContext = _REVIEW,
    db: Session = Depends(get_db),
):
    requirement = _scoped_requirement(db, ctx.organisation_id, requirement_id)
    requirement.status = "verified"
    requirement.verified_by = ctx.user.id
    requirement.verified_at = utcnow()
    write_audit(db, action="update", resource_type="requirement", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=requirement.id,
                details={"action": "verify", "note": payload.note})
    db.commit()
    db.refresh(requirement)
    return requirement


@router.post("/requirements/{requirement_id}/reject", response_model=RequirementRead)
def reject_requirement(
    requirement_id: str,
    payload: RequirementReviewNote,
    ctx: TenantContext = _REVIEW,
    db: Session = Depends(get_db),
):
    requirement = _scoped_requirement(db, ctx.organisation_id, requirement_id)
    requirement.status = "rejected"
    # The reviewer + time of the review decision (same columns as verify).
    requirement.verified_by = ctx.user.id
    requirement.verified_at = utcnow()
    write_audit(db, action="update", resource_type="requirement", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=requirement.id,
                details={"action": "reject", "note": payload.note})
    db.commit()
    db.refresh(requirement)
    return requirement
