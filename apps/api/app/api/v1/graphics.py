"""Graphics (API_SPECIFICATION §23, Phase 5).

A graphic is a *definition* — `{elements: [{element_id, label, x,
y, io_point_id?}]}` — plus its bindings to IO points. **There is
no rendering engine in this backend; the definition + bindings list
IS the deliverable** (a frontend renders it).

Validation on create/PATCH (400): every bound `io_point_id` must
exist in the same project + organisation; no duplicate `element_id`;
no duplicate `io_point_id` binding within one graphic. `definition`
is replaced wholesale on PATCH; versioning is a later-phase concern.
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.graphics import Graphic
from app.models.io_point import IoPoint
from app.models.system import System
from app.schemas.graphics import GraphicCreate, GraphicRead, GraphicUpdate

router = APIRouter(tags=["graphics"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


def validate_definition(db: Session, org_id: str, project_id: str, definition: dict) -> None:
    if not isinstance(definition, dict):
        raise ApiError(400, "validation_error", "definition must be a JSON object")
    elements = definition.get("elements", [])
    if elements is None:
        elements = []
    if not isinstance(elements, list):
        raise ApiError(400, "validation_error", "definition.elements must be a list")
    seen_ids: set[str] = set()
    seen_points: set[str] = set()
    for element in elements:
        if not isinstance(element, dict):
            raise ApiError(400, "validation_error", "each element must be an object")
        element_id = element.get("element_id")
        if not element_id:
            raise ApiError(400, "validation_error", "each element needs an element_id")
        if element_id in seen_ids:
            raise ApiError(400, "validation_error",
                           f"duplicate element_id '{element_id}' in this graphic")
        seen_ids.add(element_id)
        io_point_id = element.get("io_point_id")
        if io_point_id:
            if io_point_id in seen_points:
                raise ApiError(400, "validation_error",
                               f"io_point_id '{io_point_id}' is bound more than once in this graphic")
            seen_points.add(io_point_id)
            point = (
                db.query(IoPoint)
                .filter_by(id=io_point_id, organisation_id=org_id, project_id=project_id)
                .filter(IoPoint.deleted_at.is_(None))
                .first()
            )
            if point is None:
                raise ApiError(400, "validation_error",
                               f"io_point_id {io_point_id} was not found in this project")


def _validate_system(db: Session, org_id: str, project_id: str, system_id: str | None) -> None:
    if not system_id:
        return
    system = (
        db.query(System)
        .filter_by(id=system_id, organisation_id=org_id, project_id=project_id)
        .filter(System.deleted_at.is_(None))
        .first()
    )
    if system is None:
        raise ApiError(404, "not_found", "System not found in this project")


@router.post("/projects/{project_id}/graphics", response_model=GraphicRead, status_code=201)
def create_graphic(project_id: str, payload: GraphicCreate,
                   ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    _validate_system(db, ctx.organisation_id, project_id, payload.system_id)
    validate_definition(db, ctx.organisation_id, project_id, payload.definition)
    graphic = Graphic(organisation_id=ctx.organisation_id, project_id=project_id,
                      created_by=ctx.user.id, name=payload.name,
                      graphic_type=payload.graphic_type, system_id=payload.system_id,
                      definition=payload.definition, status=payload.status)
    db.add(graphic)
    write_audit(db, action="create", resource_type="graphic",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=graphic.id,
                details={"name": graphic.name, "graphic_type": graphic.graphic_type,
                         "project_id": project_id})
    db.commit()
    db.refresh(graphic)
    return graphic


@router.get("/projects/{project_id}/graphics", response_model=Page[GraphicRead])
def list_graphics(project_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db),
                  page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100),
                  graphic_type: str | None = None, system_id: str | None = None,
                  status: str | None = None, search: str | None = None):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (db.query(Graphic)
         .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
         .filter(Graphic.deleted_at.is_(None)))
    if graphic_type:
        q = q.filter(Graphic.graphic_type == graphic_type)
    if system_id:
        q = q.filter(Graphic.system_id == system_id)
    if status:
        q = q.filter(Graphic.status == status)
    if search:
        q = q.filter(Graphic.name.ilike(f"%{search}%"))
    return paginate(q.order_by(Graphic.created_at), page, page_size)


@router.get("/graphics/{graphic_id}", response_model=GraphicRead)
def get_graphic(graphic_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return scoped_row(db, Graphic, ctx.organisation_id, graphic_id, "Graphic")


@router.patch("/graphics/{graphic_id}", response_model=GraphicRead)
def update_graphic(graphic_id: str, payload: GraphicUpdate,
                   ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    graphic = scoped_row(db, Graphic, ctx.organisation_id, graphic_id, "Graphic")
    fields = payload.model_dump(exclude_unset=True)
    if "system_id" in fields:
        _validate_system(db, ctx.organisation_id, graphic.project_id, fields["system_id"])
    if "definition" in fields:
        validate_definition(db, ctx.organisation_id, graphic.project_id, fields["definition"])
    changed = []
    for field, value in fields.items():
        setattr(graphic, field, value)
        changed.append(field)
    write_audit(db, action="update", resource_type="graphic",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=graphic.id, details={"fields": changed})
    db.commit()
    db.refresh(graphic)
    return graphic


@router.delete("/graphics/{graphic_id}", status_code=204)
def delete_graphic(graphic_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    graphic = scoped_row(db, Graphic, ctx.organisation_id, graphic_id, "Graphic")
    graphic.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="graphic",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=graphic.id, details={"soft_delete": True})
    db.commit()
    return None
