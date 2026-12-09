"""Projects (API_SPECIFICATION §9).

All endpoints require JWT and resolve the active organisation from the
authenticated user's memberships. Cross-organisation ids return 404 so
existence is not leaked. Roles: create/update owner|admin|engineer,
delete owner|admin, read any member. Deletes are soft-deletes.
"""
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.core.audit import write_audit
from app.core.database import get_db
from app.core.entitlements import check_project_limit
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.project import Project
from app.schemas.project import ProjectCreate, ProjectRead, ProjectUpdate

router = APIRouter(prefix="/projects", tags=["projects"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _get_scoped(db: Session, org_id: str, project_id: str) -> Project:
    project = (
        db.query(Project)
        .filter_by(id=project_id, organisation_id=org_id)
        .filter(Project.deleted_at.is_(None))
        .first()
    )
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@router.post("", response_model=ProjectRead, status_code=201)
def create_project(
    payload: ProjectCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    # Phase 6: plan project limit, enforced server-side (403 when exceeded).
    check_project_limit(db, ctx.organisation_id)
    project = Project(organisation_id=ctx.organisation_id, created_by=ctx.user.id, **payload.model_dump())
    db.add(project)
    write_audit(db, action="create", resource_type="project", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=project.id, details={"name": project.name})
    db.commit()
    db.refresh(project)
    return project


@router.get("", response_model=Page[ProjectRead])
def list_projects(
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    status: str | None = None,
    search: str | None = None,
):
    q = (
        db.query(Project)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(Project.deleted_at.is_(None))
    )
    if status:
        q = q.filter(Project.status == status)
    if search:
        q = q.filter(Project.name.ilike(f"%{search}%"))
    return paginate(q.order_by(Project.created_at.desc()), page, page_size)


@router.get("/{project_id}", response_model=ProjectRead)
def get_project(project_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _get_scoped(db, ctx.organisation_id, project_id)


@router.patch("/{project_id}", response_model=ProjectRead)
def update_project(
    project_id: str,
    payload: ProjectUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    project = _get_scoped(db, ctx.organisation_id, project_id)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(project, field, value)
    write_audit(db, action="update", resource_type="project", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=project.id, details={})
    db.commit()
    db.refresh(project)
    return project


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    project = _get_scoped(db, ctx.organisation_id, project_id)
    project.deleted_at = _utcnow()
    write_audit(db, action="delete", resource_type="project", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=project.id, details={"soft_delete": True})
    db.commit()
    return None
