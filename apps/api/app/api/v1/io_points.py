from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_organisation_id
from app.models.io_point import IoPoint
from app.models.project import Project
from app.schemas.io_point import IoPointCreate, IoPointRead, IoPointUpdate

router = APIRouter(tags=["io-points"])


def _scoped_project(db: Session, org_id: str, project_id: str) -> Project:
    project = db.query(Project).filter_by(id=project_id, organisation_id=org_id).first()
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


def _scoped_point(db: Session, org_id: str, point_id: str) -> IoPoint:
    point = db.query(IoPoint).filter_by(id=point_id, organisation_id=org_id).first()
    if point is None:
        raise HTTPException(status_code=404, detail="IO point not found")
    return point


@router.post("/projects/{project_id}/io-points", response_model=IoPointRead, status_code=201)
def create_io_point(
    project_id: str,
    payload: IoPointCreate,
    org_id: str = Depends(get_organisation_id),
    db: Session = Depends(get_db),
):
    _scoped_project(db, org_id, project_id)
    point = IoPoint(organisation_id=org_id, project_id=project_id,
                    name=payload.name, point_type=payload.point_type,
                    unit=payload.unit, description=payload.description)
    db.add(point)
    db.commit()
    db.refresh(point)
    return point


@router.get("/projects/{project_id}/io-points", response_model=list[IoPointRead])
def list_io_points_for_project(
    project_id: str,
    org_id: str = Depends(get_organisation_id),
    db: Session = Depends(get_db),
):
    _scoped_project(db, org_id, project_id)
    return db.query(IoPoint).filter_by(project_id=project_id, organisation_id=org_id).order_by(IoPoint.created_at).all()


@router.get("/io-points", response_model=list[IoPointRead])
def list_io_points(
    project_id: str | None = None,
    org_id: str = Depends(get_organisation_id),
    db: Session = Depends(get_db),
):
    q = db.query(IoPoint).filter_by(organisation_id=org_id)
    if project_id:
        _scoped_project(db, org_id, project_id)
        q = q.filter_by(project_id=project_id)
    return q.order_by(IoPoint.created_at).all()


@router.get("/io-points/{point_id}", response_model=IoPointRead)
def get_io_point(point_id: str, org_id: str = Depends(get_organisation_id), db: Session = Depends(get_db)):
    return _scoped_point(db, org_id, point_id)


@router.patch("/io-points/{point_id}", response_model=IoPointRead)
def update_io_point(
    point_id: str,
    payload: IoPointUpdate,
    org_id: str = Depends(get_organisation_id),
    db: Session = Depends(get_db),
):
    point = _scoped_point(db, org_id, point_id)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(point, field, value)
    db.commit()
    db.refresh(point)
    return point


@router.delete("/io-points/{point_id}", status_code=204)
def delete_io_point(point_id: str, org_id: str = Depends(get_organisation_id), db: Session = Depends(get_db)):
    point = _scoped_point(db, org_id, point_id)
    db.delete(point)
    db.commit()
    return None
