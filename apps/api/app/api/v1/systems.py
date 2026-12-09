"""Systems (API_SPECIFICATION §11).

A system belongs to a project and optionally to a building in the same
project. Same RBAC / tenant / soft-delete rules as buildings.
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.api.v1.common import apply_update, create_kwargs, scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.building import Building
from app.models.system import System
from app.schemas.system import SystemCreate, SystemRead, SystemUpdate

router = APIRouter(tags=["systems"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


def _check_building(db: Session, org_id: str, project_id: str, building_id: str | None) -> None:
    if not building_id:
        return
    building = (
        db.query(Building)
        .filter_by(id=building_id, organisation_id=org_id, project_id=project_id)
        .filter(Building.deleted_at.is_(None))
        .first()
    )
    if building is None:
        raise HTTPException(status_code=404, detail="Building not found in this project")


@router.post("/projects/{project_id}/systems", response_model=SystemRead, status_code=201)
def create_system(
    project_id: str,
    payload: SystemCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    _check_building(db, ctx.organisation_id, project_id, payload.building_id)
    system = System(
        organisation_id=ctx.organisation_id, project_id=project_id, created_by=ctx.user.id,
        **create_kwargs(payload, "system_metadata"),
    )
    db.add(system)
    write_audit(db, action="create", resource_type="system", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=system.id, details={"name": system.name, "project_id": project_id})
    db.commit()
    db.refresh(system)
    return system


@router.get("/projects/{project_id}/systems", response_model=Page[SystemRead])
def list_systems(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    system_type: str | None = None,
    building_id: str | None = None,
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(System)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(System.deleted_at.is_(None))
    )
    if system_type:
        q = q.filter(System.system_type == system_type)
    if building_id:
        q = q.filter(System.building_id == building_id)
    if search:
        q = q.filter(System.name.ilike(f"%{search}%"))
    return paginate(q.order_by(System.created_at.desc()), page, page_size)


@router.get("/systems/{system_id}", response_model=SystemRead)
def get_system(system_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return scoped_row(db, System, ctx.organisation_id, system_id, "System")


@router.patch("/systems/{system_id}", response_model=SystemRead)
def update_system(
    system_id: str,
    payload: SystemUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    system = scoped_row(db, System, ctx.organisation_id, system_id, "System")
    data = payload.model_dump(exclude_unset=True)
    if "building_id" in data:
        _check_building(db, ctx.organisation_id, system.project_id, data["building_id"])
    changed = apply_update(system, payload, "system_metadata")
    write_audit(db, action="update", resource_type="system", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=system.id, details={"fields": changed})
    db.commit()
    db.refresh(system)
    return system


@router.delete("/systems/{system_id}", status_code=204)
def delete_system(system_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    system = scoped_row(db, System, ctx.organisation_id, system_id, "System")
    system.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="system", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=system.id, details={"soft_delete": True})
    db.commit()
    return None
