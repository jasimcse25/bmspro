"""Documents + revisions (API_SPECIFICATION §15, Phase 2).

Uploads are multipart with local-filesystem storage (app/core/storage.py;
S3 is NOT live — Phase 6). MIME allowlist and 25 MB size limit are
enforced (413 file_too_large / 415 unsupported_media_type, both in the
error envelope). SHA-256 duplicate rule (roadmap §4 exit criteria):
- uploading a file whose SHA-256 already exists for the SAME document
  (via POST /{id}/revisions) creates a new revision;
- uploading a file whose SHA-256 matches a DIFFERENT document in the
  same organisation returns 409 duplicate_document with the existing
  document id — nothing is created or stored.
Downloads are streamed after the tenant check and are audit-logged,
as are uploads, new revisions and deletes. Soft-delete only; stored
files are removed by a retention/GC job, not by the API delete.
"""
import hashlib
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, utcnow
from app.core.audit import write_audit
from app.core.config import get_settings
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.core.storage import document_key, get_storage
from app.models.document import Document, DocumentRevision
from app.schemas.document import (
    DocumentDetailRead,
    DocumentRead,
    DocumentRevisionRead,
    DocumentUpdate,
)

router = APIRouter(prefix="/documents", tags=["documents"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))

# MIME allowlist (API_SPECIFICATION §15). The file extension is the
# authority: the client-supplied multipart content type is not trusted.
# dwg (AutoCAD) is allowed because drawings are core BMS artefacts.
ALLOWED_EXTENSIONS: dict[str, str] = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".csv": "text/csv",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".txt": "text/plain",
    ".dwg": "application/acad",
}


def _max_bytes() -> int:
    return get_settings().max_upload_mb * 1024 * 1024


async def _read_checked_upload(file: UploadFile) -> tuple[bytes, str, str]:
    """Read + validate one uploaded file. Returns (data, filename, mime)."""
    filename = Path(file.filename or "").name
    ext = Path(filename).suffix.lower()
    if not filename or ext not in ALLOWED_EXTENSIONS:
        raise ApiError(
            415,
            "unsupported_media_type",
            f"File type '{ext or '(none)'}' is not allowed. Allowed: {', '.join(sorted(ALLOWED_EXTENSIONS))}.",
            {"allowed_extensions": sorted(ALLOWED_EXTENSIONS)},
        )
    data = await file.read()
    if len(data) > _max_bytes():
        raise ApiError(
            413,
            "file_too_large",
            f"File exceeds the {get_settings().max_upload_mb} MB upload limit.",
            {"max_size_bytes": _max_bytes(), "size_bytes": len(data)},
        )
    return data, filename, ALLOWED_EXTENSIONS[ext]


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _find_duplicate_document(db: Session, org_id: str, sha: str) -> Document | None:
    """A different document in this org whose current (or any) revision
    has this hash — cross-organisation hashes are never revealed."""
    rev = (
        db.query(DocumentRevision)
        .join(Document, DocumentRevision.document_id == Document.id)
        .filter(
            Document.organisation_id == org_id,
            Document.deleted_at.is_(None),
            DocumentRevision.sha256 == sha,
        )
        .first()
    )
    return db.get(Document, rev.document_id) if rev else None


def _scoped_document(db: Session, org_id: str, document_id: str) -> Document:
    doc = (
        db.query(Document)
        .filter_by(id=document_id, organisation_id=org_id)
        .filter(Document.deleted_at.is_(None))
        .first()
    )
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return doc


def _revision_counts(db: Session, doc_ids: list[str]) -> dict[str, int]:
    if not doc_ids:
        return {}
    rows = (
        db.query(DocumentRevision.document_id, func.count(DocumentRevision.id))
        .filter(DocumentRevision.document_id.in_(doc_ids))
        .group_by(DocumentRevision.document_id)
        .all()
    )
    return {doc_id: count for doc_id, count in rows}


def _to_read(db: Session, doc: Document, counts: dict[str, int] | None = None) -> dict:
    current = None
    if doc.current_revision_id:
        rev = db.get(DocumentRevision, doc.current_revision_id)
        if rev is not None:
            current = DocumentRevisionRead.model_validate(rev)
    count = (counts or {}).get(doc.id)
    if count is None:
        count = db.query(DocumentRevision).filter_by(document_id=doc.id).count()
    data = DocumentRead.model_validate(doc).model_dump()
    data["current_revision"] = current.model_dump() if current else None
    data["revision_count"] = count
    return data


def _create_revision(
    db: Session, ctx: TenantContext, doc: Document, data: bytes, filename: str, mime: str
) -> DocumentRevision:
    sha = _sha256(data)
    number = (
        db.query(func.coalesce(func.max(DocumentRevision.revision_number), 0))
        .filter_by(document_id=doc.id)
        .scalar()
        or 0
    ) + 1
    key = document_key(ctx.organisation_id, doc.id, number, filename)
    get_storage().save(key, data)
    rev = DocumentRevision(
        document_id=doc.id,
        revision_number=number,
        filename=filename,
        content_type=mime,
        size_bytes=len(data),
        sha256=sha,
        storage_path=key,
        uploaded_by=ctx.user.id,
    )
    db.add(rev)
    db.flush()
    doc.current_revision_id = rev.id
    return rev


@router.post("", response_model=DocumentRead, status_code=201)
async def upload_document(
    file: UploadFile = File(...),
    project_id: str | None = Form(default=None),
    name: str | None = Form(default=None),
    description: str | None = Form(default=None),
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    if project_id:
        scoped_project(db, ctx.organisation_id, project_id)
    data, filename, mime = await _read_checked_upload(file)
    sha = _sha256(data)
    duplicate = _find_duplicate_document(db, ctx.organisation_id, sha)
    if duplicate is not None:
        raise ApiError(
            409,
            "duplicate_document",
            "An identical file already exists in this organisation.",
            {"existing_document_id": duplicate.id, "existing_document_name": duplicate.name},
        )
    doc = Document(
        organisation_id=ctx.organisation_id,
        project_id=project_id,
        name=name or filename,
        description=description,
        created_by=ctx.user.id,
    )
    db.add(doc)
    db.flush()
    rev = _create_revision(db, ctx, doc, data, filename, mime)
    write_audit(db, action="create", resource_type="document", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=doc.id,
                details={"name": doc.name, "filename": filename, "sha256": sha, "size_bytes": len(data)})
    db.commit()
    db.refresh(doc)
    return _to_read(db, doc, {doc.id: 1})


@router.get("", response_model=Page[DocumentRead])
def list_documents(
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    project_id: str | None = None,
    search: str | None = None,
):
    q = (
        db.query(Document)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(Document.deleted_at.is_(None))
    )
    if project_id:
        scoped_project(db, ctx.organisation_id, project_id)
        q = q.filter(Document.project_id == project_id)
    if search:
        q = q.filter(Document.name.ilike(f"%{search}%"))
    envelope = paginate(q.order_by(Document.created_at.desc()), page, page_size)
    counts = _revision_counts(db, [d.id for d in envelope["items"]])
    envelope["items"] = [_to_read(db, d, counts) for d in envelope["items"]]
    return envelope


@router.get("/{document_id}", response_model=DocumentDetailRead)
def get_document(document_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    doc = _scoped_document(db, ctx.organisation_id, document_id)
    revisions = (
        db.query(DocumentRevision)
        .filter_by(document_id=doc.id)
        .order_by(DocumentRevision.revision_number.desc())
        .all()
    )
    data = _to_read(db, doc, {doc.id: len(revisions)})
    data["revisions"] = [DocumentRevisionRead.model_validate(r).model_dump() for r in revisions]
    return data


@router.patch("/{document_id}", response_model=DocumentRead)
def update_document(
    document_id: str,
    payload: DocumentUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    doc = _scoped_document(db, ctx.organisation_id, document_id)
    data = payload.model_dump(exclude_unset=True)
    if "project_id" in data and data["project_id"]:
        scoped_project(db, ctx.organisation_id, data["project_id"])
    for field, value in data.items():
        setattr(doc, field, value)
    write_audit(db, action="update", resource_type="document", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=doc.id, details={"fields": list(data)})
    db.commit()
    db.refresh(doc)
    return _to_read(db, doc)


@router.delete("/{document_id}", status_code=204)
def delete_document(document_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    doc = _scoped_document(db, ctx.organisation_id, document_id)
    doc.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="document", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=doc.id, details={"soft_delete": True, "name": doc.name})
    db.commit()
    return None


@router.get("/{document_id}/revisions", response_model=Page[DocumentRevisionRead])
def list_revisions(
    document_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
):
    doc = _scoped_document(db, ctx.organisation_id, document_id)
    q = db.query(DocumentRevision).filter_by(document_id=doc.id).order_by(DocumentRevision.revision_number.desc())
    return paginate(q, page, page_size)


@router.post("/{document_id}/revisions", response_model=DocumentRevisionRead, status_code=201)
async def upload_revision(
    document_id: str,
    file: UploadFile = File(...),
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    doc = _scoped_document(db, ctx.organisation_id, document_id)
    data, filename, mime = await _read_checked_upload(file)
    # Same-document re-upload always creates a new revision, even for
    # identical bytes (roadmap §4 duplicate rule).
    rev = _create_revision(db, ctx, doc, data, filename, mime)
    write_audit(db, action="create", resource_type="document_revision", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=rev.id,
                details={"document_id": doc.id, "revision_number": rev.revision_number, "filename": filename,
                         "sha256": rev.sha256})
    db.commit()
    db.refresh(rev)
    return rev


def _download_response(db: Session, ctx: TenantContext, doc: Document, rev: DocumentRevision):
    storage = get_storage()
    if not storage.exists(rev.storage_path):
        raise HTTPException(status_code=500, detail="Stored file is missing")
    data = storage.read(rev.storage_path)
    write_audit(db, action="read", resource_type="document", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=doc.id,
                details={"event": "download", "revision_id": rev.id, "revision_number": rev.revision_number,
                         "filename": rev.filename})
    db.commit()
    from io import BytesIO

    return StreamingResponse(
        BytesIO(data),
        media_type=rev.content_type or "application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="{rev.filename}"'},
    )


@router.get("/{document_id}/download")
def download_document(document_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    doc = _scoped_document(db, ctx.organisation_id, document_id)
    if not doc.current_revision_id:
        raise HTTPException(status_code=404, detail="Document has no revision")
    rev = db.get(DocumentRevision, doc.current_revision_id)
    if rev is None:
        raise HTTPException(status_code=404, detail="Document has no revision")
    return _download_response(db, ctx, doc, rev)


@router.get("/{document_id}/revisions/{revision_id}/download")
def download_revision(
    document_id: str, revision_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)
):
    doc = _scoped_document(db, ctx.organisation_id, document_id)
    rev = (
        db.query(DocumentRevision)
        .filter_by(id=revision_id, document_id=doc.id)
        .first()
    )
    if rev is None:
        raise HTTPException(status_code=404, detail="Revision not found")
    return _download_response(db, ctx, doc, rev)
