"""Equipment (API_SPECIFICATION §12).

Equipment belongs to a system (system_id required) and optionally to a
building — both must belong to the same project and organisation.
Same RBAC / tenant / soft-delete rules as buildings.
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.api.v1.common import apply_update, create_kwargs, scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.building import Building
from app.models.equipment import Equipment
from app.models.system import System
from app.schemas.equipment import EquipmentCreate, EquipmentRead, EquipmentUpdate

router = APIRouter(tags=["equipment"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


def _check_parent(db: Session, org_id: str, project_id: str, system_id: str | None, building_id: str | None) -> None:
    if system_id:
        system = (
            db.query(System)
            .filter_by(id=system_id, organisation_id=org_id, project_id=project_id)
            .filter(System.deleted_at.is_(None))
            .first()
        )
        if system is None:
            raise HTTPException(status_code=404, detail="System not found in this project")
    if building_id:
        building = (
            db.query(Building)
            .filter_by(id=building_id, organisation_id=org_id, project_id=project_id)
            .filter(Building.deleted_at.is_(None))
            .first()
        )
        if building is None:
            raise HTTPException(status_code=404, detail="Building not found in this project")


@router.post("/projects/{project_id}/equipment", response_model=EquipmentRead, status_code=201)
def create_equipment(
    project_id: str,
    payload: EquipmentCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    _check_parent(db, ctx.organisation_id, project_id, payload.system_id, payload.building_id)
    equipment = Equipment(
        organisation_id=ctx.organisation_id, project_id=project_id, created_by=ctx.user.id,
        **create_kwargs(payload, "equipment_metadata"),
    )
    db.add(equipment)
    write_audit(db, action="create", resource_type="equipment", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=equipment.id, details={"name": equipment.name, "project_id": project_id})
    db.commit()
    db.refresh(equipment)
    return equipment


@router.get("/projects/{project_id}/equipment", response_model=Page[EquipmentRead])
def list_equipment(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    system_id: str | None = None,
    building_id: str | None = None,
    equipment_type: str | None = None,
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(Equipment)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(Equipment.deleted_at.is_(None))
    )
    if system_id:
        q = q.filter(Equipment.system_id == system_id)
    if building_id:
        q = q.filter(Equipment.building_id == building_id)
    if equipment_type:
        q = q.filter(Equipment.equipment_type == equipment_type)
    if search:
        q = q.filter(Equipment.name.ilike(f"%{search}%"))
    return paginate(q.order_by(Equipment.created_at.desc()), page, page_size)


@router.get("/equipment/{equipment_id}", response_model=EquipmentRead)
def get_equipment(equipment_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return scoped_row(db, Equipment, ctx.organisation_id, equipment_id, "Equipment")


@router.patch("/equipment/{equipment_id}", response_model=EquipmentRead)
def update_equipment(
    equipment_id: str,
    payload: EquipmentUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    equipment = scoped_row(db, Equipment, ctx.organisation_id, equipment_id, "Equipment")
    data = payload.model_dump(exclude_unset=True)
    _check_parent(
        db, ctx.organisation_id, equipment.project_id,
        data.get("system_id", equipment.system_id), data.get("building_id", equipment.building_id),
    )
    changed = apply_update(equipment, payload, "equipment_metadata")
    write_audit(db, action="update", resource_type="equipment", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=equipment.id, details={"fields": changed})
    db.commit()
    db.refresh(equipment)
    return equipment


@router.delete("/equipment/{equipment_id}", status_code=204)
def delete_equipment(equipment_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    equipment = scoped_row(db, Equipment, ctx.organisation_id, equipment_id, "Equipment")
    equipment.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="equipment", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=equipment.id, details={"soft_delete": True})
    db.commit()
    return None
