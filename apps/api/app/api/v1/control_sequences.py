"""Control sequences — SDS/SOO (API_SPECIFICATION §17, Phase 3).

Nested under /projects/{project_id}/control-sequences for collections;
item routes are /control-sequences/{id}. One row per version:
UNIQUE (project_id, reference, version) where not soft-deleted.
Lifecycle: draft → in_review → approved → superseded. An approved
version is never edited in place — PATCH on an approved/superseded/
archived version is 409; create a new version instead, and approving
the new version supersedes the previously approved one.

AI drafting (`POST .../control-sequences/draft`) creates a sequence
with ai_generated=True, status draft, unverified until a human approves
it (approved_by/approved_at). No provider configured → 422
provider_not_configured: local drafting is not offered for control
logic (a deterministic template would be fake AI).
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy import func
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
from app.ai.tasks import new_session, run_draft_sequence
from app.api.v1.ai_common import DISCLAIMER, audit_session_start, map_gateway_error, start_response
from app.api.v1.common import apply_update, scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.control_sequence import ControlSequence
from app.models.document import Document
from app.models.system import System
from app.schemas.control_sequence import (
    ControlSequenceCreate,
    ControlSequenceDraftRequest,
    ControlSequenceRead,
    ControlSequenceUpdate,
    SequenceActionNote,
)

router = APIRouter(tags=["control-sequences"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


def _to_read(sequence: ControlSequence) -> dict:
    unverified = bool(sequence.ai_generated and sequence.status != "approved")
    data = ControlSequenceRead.model_validate(sequence).model_dump()
    data["unverified"] = unverified
    data["disclaimer"] = DISCLAIMER if unverified else None
    return data


def _scoped_sequence(db: Session, org_id: str, sequence_id: str) -> ControlSequence:
    return scoped_row(db, ControlSequence, org_id, sequence_id, "Control sequence")


def _check_parent_refs(db: Session, org_id: str, project_id: str,
                       system_id: str | None, source_document_id: str | None) -> None:
    if system_id:
        system = (
            db.query(System)
            .filter_by(id=system_id, organisation_id=org_id, project_id=project_id)
            .filter(System.deleted_at.is_(None))
            .first()
        )
        if system is None:
            raise ApiError(404, "not_found", "System not found in this project")
    if source_document_id:
        doc = (
            db.query(Document)
            .filter_by(id=source_document_id, organisation_id=org_id)
            .filter(Document.deleted_at.is_(None))
            .first()
        )
        if doc is None:
            raise ApiError(404, "not_found", "Source document not found")


def _version_exists(db: Session, project_id: str, reference: str, version: int) -> bool:
    return (
        db.query(ControlSequence)
        .filter_by(project_id=project_id, reference=reference, version=version)
        .filter(ControlSequence.deleted_at.is_(None))
        .first()
        is not None
    )


def _max_version(db: Session, project_id: str, reference: str) -> int:
    return (
        db.query(func.coalesce(func.max(ControlSequence.version), 0))
        .filter_by(project_id=project_id, reference=reference)
        .filter(ControlSequence.deleted_at.is_(None))
        .scalar()
        or 0
    )


@router.post("/projects/{project_id}/control-sequences", response_model=ControlSequenceRead, status_code=201)
def create_sequence(
    project_id: str,
    payload: ControlSequenceCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    _check_parent_refs(db, ctx.organisation_id, project_id, payload.system_id, payload.source_document_id)
    if _version_exists(db, project_id, payload.reference, 1):
        raise ApiError(409, "conflict",
                       f"Reference '{payload.reference}' already exists in this project (version 1)")
    sequence = ControlSequence(
        organisation_id=ctx.organisation_id, project_id=project_id, version=1,
        status="draft", created_by=ctx.user.id, **payload.model_dump(),
    )
    db.add(sequence)
    write_audit(db, action="create", resource_type="control_sequence",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=sequence.id,
                details={"reference": sequence.reference, "version": 1, "project_id": project_id})
    db.commit()
    db.refresh(sequence)
    return _to_read(sequence)


@router.get("/projects/{project_id}/control-sequences", response_model=Page[ControlSequenceRead])
def list_sequences(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    sequence_type: str | None = None,
    status: str | None = None,
    system_id: str | None = None,
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(ControlSequence)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(ControlSequence.deleted_at.is_(None))
    )
    if sequence_type:
        q = q.filter(ControlSequence.sequence_type == sequence_type)
    if status:
        q = q.filter(ControlSequence.status == status)
    if system_id:
        q = q.filter(ControlSequence.system_id == system_id)
    if search:
        like = f"%{search}%"
        q = q.filter(
            ControlSequence.reference.ilike(like) | ControlSequence.title.ilike(like)
            | ControlSequence.content.ilike(like)
        )
    page_out = paginate(q.order_by(ControlSequence.reference, ControlSequence.version.desc()),
                        page, page_size)
    page_out["items"] = [_to_read(s) for s in page_out["items"]]
    return page_out


@router.post("/projects/{project_id}/control-sequences/draft", status_code=202)
async def draft_sequence(
    project_id: str,
    payload: ControlSequenceDraftRequest,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
    service: AiOrchestrationService = Depends(get_ai_service),
):
    scoped_project(db, ctx.organisation_id, project_id)
    _check_parent_refs(db, ctx.organisation_id, project_id, payload.system_id, payload.source_document_id)
    if _version_exists(db, project_id, payload.reference, 1):
        raise ApiError(409, "conflict",
                       f"Reference '{payload.reference}' already exists in this project (version 1)")
    context_parts = [f"Project: {project_id}"]
    if payload.system_id:
        system = db.get(System, payload.system_id)
        context_parts.append(f"System: {system.name} ({system.system_type})" if system else "")
    if payload.context:
        context_parts.append(payload.context)
    if payload.source_document_id:
        from app.ai.tasks import _document_text

        doc = db.get(Document, payload.source_document_id)
        text = _document_text(db, doc) if doc else None
        if text:
            context_parts.append(f"Source document {doc.name}:\n{text[:8000]}")
    session = new_session(
        db, organisation_id=ctx.organisation_id, user_id=ctx.user.id,
        task_type="generate_text", project_id=project_id,
        document_id=payload.source_document_id,
        authorised=payload.authorised_to_send_externally,
        input_summary=f"Draft {payload.sequence_type.upper()} {payload.reference}: {payload.title}",
    )
    audit_session_start(db, ctx, session)
    db.commit()
    try:
        await run_draft_sequence(
            db, service, session, organisation_id=ctx.organisation_id, project_id=project_id,
            reference=payload.reference, title=payload.title,
            sequence_type=payload.sequence_type, system_id=payload.system_id,
            source_document_id=payload.source_document_id,
            context="\n".join(p for p in context_parts if p),
            authorised=payload.authorised_to_send_externally,
            org_consent=ctx.organisation.ai_consent_external_providers,
            provider_pref=payload.provider, model_pref=payload.model,
        )
    except (AiAuthorisationRequiredError, AiEntitlementError, NotConfiguredError, AiCancelledError) as exc:
        raise map_gateway_error(exc, session) from None
    except (AiProviderError, AiValidationError):
        db.refresh(session)
        return start_response(session)
    db.refresh(session)
    out = start_response(session)
    sequence_id = (session.result_json or {}).get("sequence_id")
    if sequence_id:
        out["sequence"] = _to_read(_scoped_sequence(db, ctx.organisation_id, sequence_id))
    return out


@router.get("/control-sequences/{sequence_id}", response_model=ControlSequenceRead)
def get_sequence(sequence_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _to_read(_scoped_sequence(db, ctx.organisation_id, sequence_id))


@router.patch("/control-sequences/{sequence_id}", response_model=ControlSequenceRead)
def update_sequence(
    sequence_id: str,
    payload: ControlSequenceUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    sequence = _scoped_sequence(db, ctx.organisation_id, sequence_id)
    if sequence.status in ("approved", "superseded", "archived"):
        raise ApiError(409, "conflict",
                       f"A {sequence.status} sequence cannot be edited in place — create a new version")
    changed = apply_update(sequence, payload, "metadata")
    write_audit(db, action="update", resource_type="control_sequence",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=sequence.id, details={"fields": changed, "version": sequence.version})
    db.commit()
    db.refresh(sequence)
    return _to_read(sequence)


@router.delete("/control-sequences/{sequence_id}", status_code=204)
def delete_sequence(sequence_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    sequence = _scoped_sequence(db, ctx.organisation_id, sequence_id)
    sequence.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="control_sequence",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=sequence.id, details={"soft_delete": True, "version": sequence.version})
    db.commit()
    return None


@router.post("/control-sequences/{sequence_id}/new-version", response_model=ControlSequenceRead, status_code=201)
def new_version(sequence_id: str, ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    sequence = _scoped_sequence(db, ctx.organisation_id, sequence_id)
    version = _max_version(db, sequence.project_id, sequence.reference) + 1
    clone = ControlSequence(
        organisation_id=sequence.organisation_id,
        project_id=sequence.project_id,
        system_id=sequence.system_id,
        reference=sequence.reference,
        title=sequence.title,
        sequence_type=sequence.sequence_type,
        version=version,
        content=sequence.content,
        status="draft",
        source_document_id=sequence.source_document_id,
        ai_generated=sequence.ai_generated,
        ai_session_id=sequence.ai_session_id,
        created_by=ctx.user.id,
    )
    db.add(clone)
    write_audit(db, action="create", resource_type="control_sequence",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=clone.id,
                details={"reference": clone.reference, "version": version,
                         "copied_from_version": sequence.version})
    db.commit()
    db.refresh(clone)
    return _to_read(clone)


@router.post("/control-sequences/{sequence_id}/approve", response_model=ControlSequenceRead)
def approve_sequence(
    sequence_id: str,
    payload: SequenceActionNote,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    sequence = _scoped_sequence(db, ctx.organisation_id, sequence_id)
    if sequence.status == "approved":
        raise ApiError(409, "conflict", "This version is already approved")
    if sequence.status in ("superseded", "archived"):
        raise ApiError(409, "conflict", f"A {sequence.status} version cannot be approved")
    # Approving this version supersedes any previously approved version
    # of the same reference in the project.
    others = (
        db.query(ControlSequence)
        .filter_by(project_id=sequence.project_id, reference=sequence.reference, status="approved")
        .filter(ControlSequence.deleted_at.is_(None), ControlSequence.id != sequence.id)
        .all()
    )
    for other in others:
        other.status = "superseded"
        db.add(other)
    sequence.status = "approved"
    sequence.approved_by = ctx.user.id
    sequence.approved_at = utcnow()
    write_audit(db, action="update", resource_type="control_sequence",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=sequence.id,
                details={"action": "approve", "version": sequence.version,
                         "superseded": [o.id for o in others], "note": payload.note})
    db.commit()
    db.refresh(sequence)
    return _to_read(sequence)
