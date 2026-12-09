"""Dashboard summary (API_SPECIFICATION §9, roadmap §4).

GET /api/v1/dashboard/summary — counts scoped to the active organisation
plus the latest 10 audit records as recent activity. Read-only; any
member may read it.
"""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import TenantContext, resolve_tenant
from app.models.auth import AuditRecord
from app.models.building import Building
from app.models.controller import Controller
from app.models.document import Document
from app.models.equipment import Equipment
from app.models.io_point import IoPoint
from app.models.project import Project
from app.models.system import System
from app.schemas.dashboard import AuditActivityRead, DashboardSummary

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


def _count(db: Session, model, org_id: str) -> int:
    return (
        db.query(model)
        .filter_by(organisation_id=org_id)
        .filter(model.deleted_at.is_(None))
        .count()
    )


@router.get("/summary", response_model=DashboardSummary)
def dashboard_summary(ctx: TenantContext = Depends(resolve_tenant), db: Session = Depends(get_db)):
    org_id = ctx.organisation_id
    recent = (
        db.query(AuditRecord)
        .filter_by(organisation_id=org_id)
        .order_by(AuditRecord.created_at.desc())
        .limit(10)
        .all()
    )
    return DashboardSummary(
        projects_count=_count(db, Project, org_id),
        documents_count=_count(db, Document, org_id),
        io_points_count=_count(db, IoPoint, org_id),
        buildings_count=_count(db, Building, org_id),
        systems_count=_count(db, System, org_id),
        equipment_count=_count(db, Equipment, org_id),
        controllers_count=_count(db, Controller, org_id),
        recent_activity=[AuditActivityRead.model_validate(r) for r in recent],
    )
