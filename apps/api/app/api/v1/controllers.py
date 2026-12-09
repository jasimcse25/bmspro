"""Controllers (API_SPECIFICATION §13).

A controller belongs to a project and to a building and/or a system
(and optionally an equipment item) — at least one of building_id /
system_id / equipment_id is required. Every referenced parent must
belong to the same project and organisation. `network_address` is
informational only; no endpoint uses it to open a live connection.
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
from app.models.controller import Controller
from app.models.equipment import Equipment
from app.models.system import System
from app.schemas.controller import ControllerCreate, ControllerRead, ControllerUpdate

router = APIRouter(tags=["controllers"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


def _check_parents(
    db: Session, org_id: str, project_id: str,
    building_id: str | None, system_id: str | None, equipment_id: str | None,
) -> None:
    if not (building_id or system_id or equipment_id):
        raise HTTPException(
            status_code=400,
            detail="A controller must belong to a building or a system (provide building_id, system_id or equipment_id)",
        )
    for model, ident, label in (
        (Building, building_id, "Building"),
        (System, system_id, "System"),
        (Equipment, equipment_id, "Equipment"),
    ):
        if not ident:
            continue
        row = (
            db.query(model)
            .filter_by(id=ident, organisation_id=org_id, project_id=project_id)
            .filter(model.deleted_at.is_(None))
            .first()
        )
        if row is None:
            raise HTTPException(status_code=404, detail=f"{label} not found in this project")


@router.post("/projects/{project_id}/controllers", response_model=ControllerRead, status_code=201)
def create_controller(
    project_id: str,
    payload: ControllerCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    _check_parents(db, ctx.organisation_id, project_id, payload.building_id, payload.system_id, payload.equipment_id)
    controller = Controller(
        organisation_id=ctx.organisation_id, project_id=project_id, created_by=ctx.user.id,
        **create_kwargs(payload, "controller_metadata"),
    )
    db.add(controller)
    write_audit(db, action="create", resource_type="controller", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=controller.id, details={"name": controller.name, "project_id": project_id})
    db.commit()
    db.refresh(controller)
    return controller


@router.get("/projects/{project_id}/controllers", response_model=Page[ControllerRead])
def list_controllers(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    building_id: str | None = None,
    system_id: str | None = None,
    equipment_id: str | None = None,
    controller_type: str | None = None,
    vendor: str | None = None,
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(Controller)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(Controller.deleted_at.is_(None))
    )
    if building_id:
        q = q.filter(Controller.building_id == building_id)
    if system_id:
        q = q.filter(Controller.system_id == system_id)
    if equipment_id:
        q = q.filter(Controller.equipment_id == equipment_id)
    if controller_type:
        q = q.filter(Controller.controller_type == controller_type)
    if vendor:
        q = q.filter(Controller.vendor == vendor)
    if search:
        q = q.filter(Controller.name.ilike(f"%{search}%"))
    return paginate(q.order_by(Controller.created_at.desc()), page, page_size)


@router.get("/controllers/{controller_id}", response_model=ControllerRead)
def get_controller(controller_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return scoped_row(db, Controller, ctx.organisation_id, controller_id, "Controller")


@router.patch("/controllers/{controller_id}", response_model=ControllerRead)
def update_controller(
    controller_id: str,
    payload: ControllerUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    controller = scoped_row(db, Controller, ctx.organisation_id, controller_id, "Controller")
    data = payload.model_dump(exclude_unset=True)
    _check_parents(
        db, ctx.organisation_id, controller.project_id,
        data.get("building_id", controller.building_id),
        data.get("system_id", controller.system_id),
        data.get("equipment_id", controller.equipment_id),
    )
    changed = apply_update(controller, payload, "controller_metadata")
    write_audit(db, action="update", resource_type="controller", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=controller.id, details={"fields": changed})
    db.commit()
    db.refresh(controller)
    return controller


@router.delete("/controllers/{controller_id}", status_code=204)
def delete_controller(controller_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    controller = scoped_row(db, Controller, ctx.organisation_id, controller_id, "Controller")
    controller.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="controller", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=controller.id, details={"soft_delete": True})
    db.commit()
    return None
