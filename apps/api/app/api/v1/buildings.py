"""Buildings (API_SPECIFICATION §10).

Nested under /projects/{project_id}/buildings for collections; item
routes are /buildings/{building_id}. Tenant-scoped like projects:
the parent project must belong to the active organisation or the
request 404s. Roles: create/update owner|admin|engineer, delete
owner|admin, read any member. Soft-delete. Lists use the Phase 2
pagination envelope.
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.v1.common import apply_update, create_kwargs, scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.building import Building
from app.schemas.building import BuildingCreate, BuildingRead, BuildingUpdate

router = APIRouter(tags=["buildings"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


@router.post("/projects/{project_id}/buildings", response_model=BuildingRead, status_code=201)
def create_building(
    project_id: str,
    payload: BuildingCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    building = Building(
        organisation_id=ctx.organisation_id, project_id=project_id, created_by=ctx.user.id,
        **create_kwargs(payload, "building_metadata"),
    )
    db.add(building)
    write_audit(db, action="create", resource_type="building", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=building.id, details={"name": building.name, "project_id": project_id})
    db.commit()
    db.refresh(building)
    return building


@router.get("/projects/{project_id}/buildings", response_model=Page[BuildingRead])
def list_buildings(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(Building)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(Building.deleted_at.is_(None))
    )
    if search:
        q = q.filter(Building.name.ilike(f"%{search}%"))
    return paginate(q.order_by(Building.created_at.desc()), page, page_size)


@router.get("/buildings/{building_id}", response_model=BuildingRead)
def get_building(building_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return scoped_row(db, Building, ctx.organisation_id, building_id, "Building")


@router.patch("/buildings/{building_id}", response_model=BuildingRead)
def update_building(
    building_id: str,
    payload: BuildingUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    building = scoped_row(db, Building, ctx.organisation_id, building_id, "Building")
    changed = apply_update(building, payload, "building_metadata")
    write_audit(db, action="update", resource_type="building", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=building.id, details={"fields": changed})
    db.commit()
    db.refresh(building)
    return building


@router.delete("/buildings/{building_id}", status_code=204)
def delete_building(building_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    building = scoped_row(db, Building, ctx.organisation_id, building_id, "Building")
    building.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="building", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=building.id, details={"soft_delete": True})
    db.commit()
    return None
