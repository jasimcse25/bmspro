"""Token issuance + per-user organisation helpers shared by routers."""
import hashlib
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import create_access_token, create_refresh_token
from app.models.auth import RefreshToken
from app.models.organisation import Organisation
from app.models.user import Membership, User
from app.schemas.auth import MembershipSummary, TokenResponse, UserRead
from app.schemas.organisation import OrganisationRead


def user_organisations(db: Session, user_id: str) -> list[Organisation]:
    memberships = (
        db.query(Membership)
        .filter(Membership.user_id == user_id, Membership.deleted_at.is_(None))
        .order_by(Membership.created_at)
        .all()
    )
    org_ids = [m.organisation_id for m in memberships]
    if not org_ids:
        return []
    orgs = db.query(Organisation).filter(Organisation.id.in_(org_ids)).all()
    by_id = {o.id: o for o in orgs}
    return [by_id[i] for i in org_ids if i in by_id]


def membership_summaries(db: Session, user_id: str) -> list[MembershipSummary]:
    orgs = {o.id: o for o in user_organisations(db, user_id)}
    memberships = (
        db.query(Membership)
        .filter(Membership.user_id == user_id, Membership.deleted_at.is_(None))
        .order_by(Membership.created_at)
        .all()
    )
    return [
        MembershipSummary(
            organisation_id=m.organisation_id,
            role=m.role,
            organisation_name=orgs.get(m.organisation_id).name if orgs.get(m.organisation_id) else None,
        )
        for m in memberships
    ]


def issue_token_pair(db: Session, user: User, active_org_id: str | None) -> TokenResponse:
    access, expires_in = create_access_token(user, active_org_id)
    raw_refresh, token_hash = create_refresh_token()
    settings = get_settings()
    db.add(
        RefreshToken(
            user_id=user.id,
            token_hash=token_hash,
            expires_at=datetime.now(timezone.utc) + timedelta(days=settings.refresh_token_expire_days),
        )
    )
    db.commit()
    orgs = user_organisations(db, user.id)
    return TokenResponse(
        access_token=access,
        refresh_token=raw_refresh,
        expires_in=expires_in,
        user=UserRead.model_validate(user),
        organisations=[OrganisationRead.model_validate(o) for o in orgs],
        active_organisation_id=active_org_id,
    )


def revoke_refresh_token(db: Session, raw_token: str) -> bool:
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    row = db.query(RefreshToken).filter_by(token_hash=token_hash).first()
    if row is None or row.revoked_at is not None:
        return False
    row.revoked_at = datetime.now(timezone.utc)
    db.commit()
    return True


def revoke_all_refresh_tokens(db: Session, user_id: str) -> None:
    now = datetime.now(timezone.utc)
    rows = db.query(RefreshToken).filter(
        RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None)
    ).all()
    for row in rows:
        row.revoked_at = now
    db.commit()
