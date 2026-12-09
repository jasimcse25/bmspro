from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.models.organisation import Organisation
from app.schemas.organisation import OrganisationCreate, OrganisationRead, OrganisationUpdate

router = APIRouter(prefix="/organisations", tags=["organisations"])


def _get_or_404(db: Session, org_id: str) -> Organisation:
    org = db.get(Organisation, org_id)
    if org is None:
        raise HTTPException(status_code=404, detail="Organisation not found")
    return org


@router.post("", response_model=OrganisationRead, status_code=201)
def create_organisation(payload: OrganisationCreate, db: Session = Depends(get_db)):
    if db.query(Organisation).filter_by(slug=payload.slug).first():
        raise HTTPException(status_code=409, detail="Organisation slug already exists")
    org = Organisation(name=payload.name, slug=payload.slug, edition=payload.edition)
    db.add(org)
    db.commit()
    db.refresh(org)
    return org


@router.get("", response_model=list[OrganisationRead])
def list_organisations(db: Session = Depends(get_db)):
    return db.query(Organisation).order_by(Organisation.created_at).all()


@router.get("/{org_id}", response_model=OrganisationRead)
def get_organisation(org_id: str, db: Session = Depends(get_db)):
    return _get_or_404(db, org_id)


@router.patch("/{org_id}", response_model=OrganisationRead)
def update_organisation(org_id: str, payload: OrganisationUpdate, db: Session = Depends(get_db)):
    org = _get_or_404(db, org_id)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(org, field, value)
    db.commit()
    db.refresh(org)
    return org


@router.delete("/{org_id}", status_code=204)
def delete_organisation(org_id: str, db: Session = Depends(get_db)):
    org = _get_or_404(db, org_id)
    db.delete(org)
    db.commit()
    return None
