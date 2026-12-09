from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_organisation_id
from app.models.organisation import Organisation
from app.models.project import Project
from app.schemas.project import ProjectCreate, ProjectRead, ProjectUpdate

router = APIRouter(prefix="/projects", tags=["projects"])


def _require_org(db: Session, org_id: str) -> Organisation:
    org = db.get(Organisation, org_id)
    if org is None:
        raise HTTPException(status_code=404, detail="Organisation not found")
    return org


def _get_scoped(db: Session, org_id: str, project_id: str) -> Project:
    project = db.query(Project).filter_by(id=project_id, organisation_id=org_id).first()
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@router.post("", response_model=ProjectRead, status_code=201)
def create_project(
    payload: ProjectCreate,
    org_id: str = Depends(get_organisation_id),
    db: Session = Depends(get_db),
):
    _require_org(db, org_id)
    project = Project(organisation_id=org_id, **payload.model_dump())
    db.add(project)
    db.commit()
    db.refresh(project)
    return project


@router.get("", response_model=list[ProjectRead])
def list_projects(org_id: str = Depends(get_organisation_id), db: Session = Depends(get_db)):
    _require_org(db, org_id)
    return db.query(Project).filter_by(organisation_id=org_id).order_by(Project.created_at).all()


@router.get("/{project_id}", response_model=ProjectRead)
def get_project(project_id: str, org_id: str = Depends(get_organisation_id), db: Session = Depends(get_db)):
    return _get_scoped(db, org_id, project_id)


@router.patch("/{project_id}", response_model=ProjectRead)
def update_project(
    project_id: str,
    payload: ProjectUpdate,
    org_id: str = Depends(get_organisation_id),
    db: Session = Depends(get_db),
):
    project = _get_scoped(db, org_id, project_id)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(project, field, value)
    db.commit()
    db.refresh(project)
    return project


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str, org_id: str = Depends(get_organisation_id), db: Session = Depends(get_db)):
    project = _get_scoped(db, org_id, project_id)
    db.delete(project)
    db.commit()
    return None
