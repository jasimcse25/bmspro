"""Users (API_SPECIFICATION §8.1): own profile + shared-org profiles.
Password hashes are never returned."""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.user import Membership, User
from app.schemas.auth import UserRead, UserUpdate

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/me", response_model=UserRead)
def get_me(user: User = Depends(get_current_user)):
    return user


@router.patch("/me", response_model=UserRead)
def update_me(payload: UserUpdate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(user, field, value)
    db.commit()
    db.refresh(user)
    return user


@router.get("/{user_id}", response_model=UserRead)
def get_user(user_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user_id == user.id:
        return user
    target = db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=404, detail="User not found")
    # Only users who share an organisation may see the basic profile.
    my_orgs = {
        m.organisation_id
        for m in db.query(Membership).filter_by(user_id=user.id).filter(Membership.deleted_at.is_(None))
    }
    shared = (
        db.query(Membership)
        .filter_by(user_id=user_id)
        .filter(Membership.deleted_at.is_(None))
        .filter(Membership.organisation_id.in_(my_orgs))
        .first()
        if my_orgs
        else None
    )
    if shared is None:
        raise HTTPException(status_code=404, detail="User not found")
    return target
