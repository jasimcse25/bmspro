"""Handover packages (API_SPECIFICATION §27, Phase 5).

Status: draft / in_review / ready / signed_off / rejected.
Sign-off only from `ready` (else 422), once only (a second
sign-off → 409), and audit-logged with signer + timestamp.
PATCH replaces the checklist and the linked documents; when a
checklist item is marked `done=true` via PATCH and carries no
stamp, the server stamps `done_by` (current user) and `done_at`
(now) — the client never stamps its own completion.

Readiness (computed on every package GET, API §27): `ready` is
true only when `missing` is empty. `missing` lists:
- "no linked documents" when the package links no documents;
- "linked document <id> is deleted" for any soft-deleted linked
  document;
- "QA/QC issue <reference> is not verified/closed" for any QA/QC
  issue in the project whose status is not `verified` or `closed`;
- "test case <reference> has no passed execution" for any test
  case in the project with no `passed` execution;
- "HLC <reference> outcome is <outcome>" for any HLC record in
  the project whose outcome is not `pass`.

Manifest: GET .../manifest returns JSON `{package, documents[],
checklist, qa_qc_summary, test_summary, hlc_summary}`; GET
.../manifest.csv returns the same as CSV (audited download).
"""
import csv
import io

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.document import Document
from app.models.hlc import HlcRecord
from app.models.qa_qc import HandoverDocument, HandoverPackage, QaQcIssue
from app.models.testing import TestCase, TestExecution
from app.schemas.qa_qc import (
    HandoverPackageCreate,
    HandoverPackageRead,
    HandoverPackageUpdate,
    HandoverReadiness,
    HandoverSignOffRequest,
)

router = APIRouter(tags=["handover"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_SIGN_OFF = Depends(require_roles("owner", "admin"))
_DELETE = Depends(require_roles("owner", "admin"))


def _document_ids(db: Session, package_id: str) -> list[str]:
    return [r[0] for r in db.query(HandoverDocument.document_id)
            .filter_by(handover_package_id=package_id).all()]


def _set_documents(db: Session, package_id: str, document_ids: list[str]) -> None:
    db.query(HandoverDocument).filter_by(handover_package_id=package_id).delete()
    for document_id in dict.fromkeys(document_ids):
        db.add(HandoverDocument(handover_package_id=package_id, document_id=document_id))


def _validate_documents(db: Session, org_id: str, project_id: str,
                        document_ids: list[str]) -> None:
    for document_id in document_ids:
        doc = (
            db.query(Document)
            .filter_by(id=document_id, organisation_id=org_id)
            .first()
        )
        if doc is None:
            raise ApiError(404, "not_found", f"Document {document_id} not found")
        if doc.project_id is not None and doc.project_id != project_id:
            raise ApiError(400, "validation_error",
                           f"Document {document_id} belongs to another project")
        if doc.deleted_at is not None:
            raise ApiError(400, "validation_error",
                           f"Document {document_id} is deleted")


def _stamp_checklist(checklist: list[dict], user_id: str) -> list[dict]:
    """Stamp done_by/done_at server-side for items marked done
    without a stamp; leave existing stamps untouched."""
    now = utcnow().isoformat()
    stamped = []
    for item in checklist:
        item = dict(item)
        if item.get("done") is True:
            if not item.get("done_by"):
                item["done_by"] = user_id
            if not item.get("done_at"):
                item["done_at"] = now
        stamped.append(item)
    return stamped


def compute_readiness(db: Session, org_id: str, project_id: str,
                      package: HandoverPackage) -> HandoverReadiness:
    missing: list[str] = []
    document_ids = _document_ids(db, package.id)
    if not document_ids:
        missing.append("no linked documents")
    else:
        for document_id in document_ids:
            doc = db.query(Document).filter_by(id=document_id).first()
            if doc is None or doc.deleted_at is not None:
                missing.append(f"linked document {document_id} is deleted")
    for issue in (
        db.query(QaQcIssue)
        .filter_by(project_id=project_id, organisation_id=org_id)
        .filter(QaQcIssue.deleted_at.is_(None))
        .all()
    ):
        if issue.status not in ("verified", "closed"):
            missing.append(f"QA/QC issue {issue.reference} is not verified/closed "
                           f"(status is '{issue.status}')")
    for case in (
        db.query(TestCase)
        .filter_by(project_id=project_id, organisation_id=org_id)
        .filter(TestCase.deleted_at.is_(None))
        .all()
    ):
        passed = (
            db.query(TestExecution)
            .filter_by(test_case_id=case.id, status="passed")
            .first()
        )
        if passed is None:
            missing.append(f"test case {case.reference} has no passed execution")
    for hlc in (
        db.query(HlcRecord)
        .filter_by(project_id=project_id, organisation_id=org_id)
        .filter(HlcRecord.deleted_at.is_(None))
        .all()
    ):
        if hlc.outcome != "pass":
            missing.append(f"HLC {hlc.reference} outcome is '{hlc.outcome}' (not 'pass')")
    return HandoverReadiness(ready=not missing, missing=missing)


def _to_read(db: Session, package: HandoverPackage) -> dict:
    data = HandoverPackageRead.model_validate(package).model_dump()
    data["document_ids"] = _document_ids(db, package.id)
    readiness = compute_readiness(db, package.organisation_id, package.project_id, package)
    data["readiness"] = readiness.model_dump()
    return data


def _manifest_data(db: Session, package: HandoverPackage) -> dict:
    document_ids = _document_ids(db, package.id)
    documents = []
    for document_id in document_ids:
        doc = db.query(Document).filter_by(id=document_id).first()
        documents.append({
            "id": document_id,
            "name": doc.name if doc else None,
            "deleted": bool(doc.deleted_at) if doc else True,
        })
    issues = (
        db.query(QaQcIssue)
        .filter_by(project_id=package.project_id, organisation_id=package.organisation_id)
        .filter(QaQcIssue.deleted_at.is_(None))
        .all()
    )
    cases = (
        db.query(TestCase)
        .filter_by(project_id=package.project_id, organisation_id=package.organisation_id)
        .filter(TestCase.deleted_at.is_(None))
        .all()
    )
    passed_cases = sum(
        1 for case in cases
        if db.query(TestExecution).filter_by(test_case_id=case.id, status="passed").first()
    )
    hlcs = (
        db.query(HlcRecord)
        .filter_by(project_id=package.project_id, organisation_id=package.organisation_id)
        .filter(HlcRecord.deleted_at.is_(None))
        .all()
    )
    readiness = compute_readiness(db, package.organisation_id, package.project_id, package)
    return {
        "package": {
            "id": package.id, "name": package.name, "status": package.status,
            "signed_off_by": package.signed_off_by,
            "signed_off_at": package.signed_off_at.isoformat() if package.signed_off_at else None,
            "notes": package.notes,
        },
        "documents": documents,
        "checklist": package.checklist or [],
        "qa_qc_summary": {
            "total": len(issues),
            "open": sum(1 for i in issues if i.status in ("open", "in_progress", "resolved")),
            "verified_or_closed": sum(1 for i in issues if i.status in ("verified", "closed")),
        },
        "test_summary": {
            "total_cases": len(cases),
            "cases_with_passed_execution": passed_cases,
        },
        "hlc_summary": {
            "total": len(hlcs),
            "passed": sum(1 for h in hlcs if h.outcome == "pass"),
            "not_passed": sum(1 for h in hlcs if h.outcome != "pass"),
        },
        "readiness": readiness.model_dump(),
    }


@router.post("/projects/{project_id}/handover-packages",
             response_model=HandoverPackageRead, status_code=201)
def create_package(project_id: str, payload: HandoverPackageCreate,
                   ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    _validate_documents(db, ctx.organisation_id, project_id, payload.document_ids)
    package = HandoverPackage(
        organisation_id=ctx.organisation_id, project_id=project_id,
        created_by=ctx.user.id, name=payload.name, status="draft",
        checklist=_stamp_checklist([c.model_dump() for c in payload.checklist], ctx.user.id),
        notes=payload.notes)
    db.add(package)
    db.flush()
    _set_documents(db, package.id, payload.document_ids)
    write_audit(db, action="create", resource_type="handover_package",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=package.id,
                details={"name": package.name, "project_id": project_id})
    db.commit()
    db.refresh(package)
    return _to_read(db, package)


@router.get("/projects/{project_id}/handover-packages", response_model=Page[HandoverPackageRead])
def list_packages(project_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db),
                  page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100),
                  status: str | None = None, search: str | None = None):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (db.query(HandoverPackage)
         .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
         .filter(HandoverPackage.deleted_at.is_(None)))
    if status:
        q = q.filter(HandoverPackage.status == status)
    if search:
        q = q.filter(HandoverPackage.name.ilike(f"%{search}%"))
    page_out = paginate(q.order_by(HandoverPackage.created_at), page, page_size)
    page_out["items"] = [_to_read(db, r) for r in page_out["items"]]
    return page_out


@router.get("/projects/{project_id}/handover-packages/{package_id}",
            response_model=HandoverPackageRead)
def get_package(project_id: str, package_id: str,
                ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    package = scoped_row(db, HandoverPackage, ctx.organisation_id, package_id, "Handover package")
    if package.project_id != project_id:
        raise ApiError(404, "not_found", "Handover package not found")
    return _to_read(db, package)


@router.patch("/projects/{project_id}/handover-packages/{package_id}",
              response_model=HandoverPackageRead)
def update_package(project_id: str, package_id: str, payload: HandoverPackageUpdate,
                   ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    package = scoped_row(db, HandoverPackage, ctx.organisation_id, package_id, "Handover package")
    if package.project_id != project_id:
        raise ApiError(404, "not_found", "Handover package not found")
    fields = payload.model_dump(exclude_unset=True)
    if fields.get("status") == "signed_off":
        raise ApiError(422, "validation_error",
                       "Use POST .../sign-off to sign off a handover package")
    document_ids = fields.pop("document_ids", None)
    if document_ids is not None:
        _validate_documents(db, ctx.organisation_id, project_id, document_ids)
    if "checklist" in fields and fields["checklist"] is not None:
        fields["checklist"] = _stamp_checklist(fields["checklist"], ctx.user.id)
    changed = []
    for field, value in fields.items():
        setattr(package, field, value)
        changed.append(field)
    if document_ids is not None:
        _set_documents(db, package.id, document_ids)
        changed.append("document_ids")
    write_audit(db, action="update", resource_type="handover_package",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=package.id, details={"fields": changed})
    db.commit()
    db.refresh(package)
    return _to_read(db, package)


@router.post("/projects/{project_id}/handover-packages/{package_id}/sign-off",
             response_model=HandoverPackageRead)
def sign_off_package(project_id: str, package_id: str, payload: HandoverSignOffRequest,
                     ctx: TenantContext = _SIGN_OFF, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    package = scoped_row(db, HandoverPackage, ctx.organisation_id, package_id, "Handover package")
    if package.project_id != project_id:
        raise ApiError(404, "not_found", "Handover package not found")
    if package.status == "signed_off":
        raise ApiError(409, "conflict", "This handover package has already been signed off")
    if package.status != "ready":
        raise ApiError(422, "validation_error",
                       f"Only a handover package in 'ready' can be signed off "
                       f"(status is '{package.status}')")
    package.status = "signed_off"
    package.signed_off_by = ctx.user.id
    package.signed_off_at = utcnow()
    if payload.note:
        package.notes = (package.notes + "\n" if package.notes else "") + payload.note
    write_audit(db, action="update", resource_type="handover_package",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=package.id,
                details={"event": "sign_off", "signed_off_by": ctx.user.id})
    db.commit()
    db.refresh(package)
    return _to_read(db, package)


@router.get("/projects/{project_id}/handover-packages/{package_id}/manifest")
def get_manifest(project_id: str, package_id: str,
                 ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    package = scoped_row(db, HandoverPackage, ctx.organisation_id, package_id, "Handover package")
    if package.project_id != project_id:
        raise ApiError(404, "not_found", "Handover package not found")
    return _manifest_data(db, package)


@router.get("/projects/{project_id}/handover-packages/{package_id}/manifest.csv")
def get_manifest_csv(project_id: str, package_id: str,
                     ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    package = scoped_row(db, HandoverPackage, ctx.organisation_id, package_id, "Handover package")
    if package.project_id != project_id:
        raise ApiError(404, "not_found", "Handover package not found")
    manifest = _manifest_data(db, package)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["section", "key", "value"])
    pkg = manifest["package"]
    for key, value in pkg.items():
        writer.writerow(["package", key, value])
    for doc in manifest["documents"]:
        writer.writerow(["document", doc["id"], f"{doc['name']} (deleted={doc['deleted']})"])
    for item in manifest["checklist"]:
        writer.writerow(["checklist", item.get("item"), f"done={item.get('done')}"])
    for key, value in manifest["qa_qc_summary"].items():
        writer.writerow(["qa_qc_summary", key, value])
    for key, value in manifest["test_summary"].items():
        writer.writerow(["test_summary", key, value])
    for key, value in manifest["hlc_summary"].items():
        writer.writerow(["hlc_summary", key, value])
    writer.writerow(["readiness", "ready", manifest["readiness"]["ready"]])
    for item in manifest["readiness"]["missing"]:
        writer.writerow(["readiness", "missing", item])
    write_audit(db, action="export", resource_type="handover_package",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=package.id, details={"event": "manifest_download"})
    db.commit()
    return StreamingResponse(
        io.BytesIO(buf.getvalue().encode("utf-8")),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="handover-{package.id}-manifest.csv"'},
    )


@router.delete("/projects/{project_id}/handover-packages/{package_id}", status_code=204)
def delete_package(project_id: str, package_id: str,
                   ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    package = scoped_row(db, HandoverPackage, ctx.organisation_id, package_id, "Handover package")
    if package.project_id != project_id:
        raise ApiError(404, "not_found", "Handover package not found")
    package.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="handover_package",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=package.id, details={"soft_delete": True})
    db.commit()
    return None
