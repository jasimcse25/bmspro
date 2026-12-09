"""Audit log reads (API_SPECIFICATION §31).

Read-only: no POST/PATCH/DELETE. owner/admin only, scoped to the active
organisation (NULL-org rows — e.g. failed logins before org resolution —
are never visible through this endpoint). Phase 2 uses the page-based
pagination envelope like every other list endpoint (the Phase 0 spec
said cursor pagination for audit; the envelope is the Phase 2 rule —
recorded in API_SPECIFICATION §3).
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles
from app.models.auth import AuditRecord
from app.schemas.audit import AuditRecordRead

router = APIRouter(prefix="/audit", tags=["audit"])

_AUDIT_READ = Depends(require_roles("owner", "admin"))


@router.get("", response_model=Page[AuditRecordRead])
def list_audit(
    ctx: TenantContext = _AUDIT_READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    action: str | None = None,
    resource_type: str | None = None,
    resource_id: str | None = None,
    user_id: str | None = None,
):
    q = db.query(AuditRecord).filter_by(organisation_id=ctx.organisation_id)
    if action:
        q = q.filter(AuditRecord.action == action)
    if resource_type:
        q = q.filter(AuditRecord.resource_type == resource_type)
    if resource_id:
        q = q.filter(AuditRecord.resource_id == resource_id)
    if user_id:
        q = q.filter(AuditRecord.user_id == user_id)
    return paginate(q.order_by(AuditRecord.created_at.desc()), page, page_size)


@router.get("/{audit_id}", response_model=AuditRecordRead)
def get_audit(audit_id: str, ctx: TenantContext = _AUDIT_READ, db: Session = Depends(get_db)):
    record = (
        db.query(AuditRecord)
        .filter_by(id=audit_id, organisation_id=ctx.organisation_id)
        .first()
    )
    if record is None:
        raise HTTPException(status_code=404, detail="Audit record not found")
    return record
