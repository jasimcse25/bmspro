"""IO points (API_SPECIFICATION §14).

Tenant-scoped like projects: the parent project must belong to the
active organisation or the request 404s. Roles: create/update
owner|admin|engineer, delete owner|admin, read any member. Soft-delete.
"""
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.core.audit import write_audit
from app.core.database import get_db
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.io_point import IoPoint
from app.models.project import Project
from app.schemas.io_point import IoPointCreate, IoPointRead, IoPointUpdate

router = APIRouter(tags=["io-points"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _scoped_project(db: Session, org_id: str, project_id: str) -> Project:
    project = (
        db.query(Project)
        .filter_by(id=project_id, organisation_id=org_id)
        .filter(Project.deleted_at.is_(None))
        .first()
    )
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


def _scoped_point(db: Session, org_id: str, point_id: str) -> IoPoint:
    point = (
        db.query(IoPoint)
        .filter_by(id=point_id, organisation_id=org_id)
        .filter(IoPoint.deleted_at.is_(None))
        .first()
    )
    if point is None:
        raise HTTPException(status_code=404, detail="IO point not found")
    return point


@router.post("/projects/{project_id}/io-points", response_model=IoPointRead, status_code=201)
def create_io_point(
    project_id: str,
    payload: IoPointCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    _scoped_project(db, ctx.organisation_id, project_id)
    if payload.tag:
        clash = (
            db.query(IoPoint)
            .filter_by(project_id=project_id, tag=payload.tag)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if clash:
            raise HTTPException(status_code=409, detail="IO point tag already exists in this project")
    data = payload.model_dump()
    unit = data.pop("unit", None)
    point = IoPoint(
        organisation_id=ctx.organisation_id,
        project_id=project_id,
        created_by=ctx.user.id,
        unit=unit or data.get("engineering_unit"),
        **data,
    )
    db.add(point)
    write_audit(db, action="create", resource_type="io_point", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=point.id, details={"name": point.name})
    db.commit()
    db.refresh(point)
    return point


@router.get("/projects/{project_id}/io-points", response_model=list[IoPointRead])
def list_io_points_for_project(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    point_type: str | None = None,
    search: str | None = None,
):
    _scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(IoPoint)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(IoPoint.deleted_at.is_(None))
    )
    if point_type:
        q = q.filter(IoPoint.point_type == point_type)
    if search:
        q = q.filter(IoPoint.name.ilike(f"%{search}%") | IoPoint.tag.ilike(f"%{search}%"))
    return q.order_by(IoPoint.created_at).offset((page - 1) * page_size).limit(page_size).all()


@router.get("/io-points", response_model=list[IoPointRead])
def list_io_points(
    project_id: str | None = None,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
):
    q = (
        db.query(IoPoint)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(IoPoint.deleted_at.is_(None))
    )
    if project_id:
        _scoped_project(db, ctx.organisation_id, project_id)
        q = q.filter_by(project_id=project_id)
    return q.order_by(IoPoint.created_at).offset((page - 1) * page_size).limit(page_size).all()


@router.get("/io-points/{point_id}", response_model=IoPointRead)
def get_io_point(point_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _scoped_point(db, ctx.organisation_id, point_id)


@router.patch("/io-points/{point_id}", response_model=IoPointRead)
def update_io_point(
    point_id: str,
    payload: IoPointUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    point = _scoped_point(db, ctx.organisation_id, point_id)
    data = payload.model_dump(exclude_unset=True)
    if "unit" in data and data.get("engineering_unit") is None:
        data["engineering_unit"] = data["unit"]
    for field, value in data.items():
        setattr(point, field, value)
    db.commit()
    db.refresh(point)
    return point


@router.delete("/io-points/{point_id}", status_code=204)
def delete_io_point(point_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    point = _scoped_point(db, ctx.organisation_id, point_id)
    point.deleted_at = _utcnow()
    db.commit()
    return None
