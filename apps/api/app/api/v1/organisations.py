"""Organisations + memberships (API_SPECIFICATION §§7–8).

All routes require JWT. Listing returns only organisations the caller
belongs to. Creating an organisation makes the caller its owner.
Membership changes are owner/admin only; the last owner cannot be
demoted or removed (409). Invites are recorded only — no email is sent
in Phase 1 (InvitationRead.email_sent is always False).
"""
import secrets
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.core.audit import write_audit
from app.core.database import get_db
from app.core.entitlements import check_seat_limit
from app.core.pagination import Page, paginate, paginate_list
from app.core.security import ROLES, TenantContext, get_current_user, resolve_tenant
from app.core.tokens import user_organisations
from app.models.auth import Invitation
from app.models.organisation import Organisation
from app.models.user import Membership, User
from app.schemas.organisation import (
    AiConsentUpdate,
    InvitationRead,
    MembershipCreate,
    MembershipRead,
    MembershipRoleUpdate,
    MembershipUserRead,
    OrganisationCreate,
    OrganisationRead,
    OrganisationUpdate,
)

router = APIRouter(prefix="/organisations", tags=["organisations"])


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _membership_with_user(db: Session, membership: Membership) -> MembershipRead:
    user = db.get(User, membership.user_id)
    data = MembershipRead.model_validate(membership)
    if user is not None:
        data.user = MembershipUserRead.model_validate(user)
    return data


def _member_org_ctx(org_id: str, user: User, db: Session) -> TenantContext:
    """Tenant context for a named organisation (member of it, any role)."""
    membership = (
        db.query(Membership)
        .filter_by(user_id=user.id, organisation_id=org_id)
        .filter(Membership.deleted_at.is_(None))
        .first()
    )
    if membership is None:
        raise HTTPException(status_code=404, detail="Organisation not found")
    org = db.get(Organisation, org_id)
    if org is None or org.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Organisation not found")
    return TenantContext(user=user, organisation=org, membership=membership)


def _owner_count(db: Session, org_id: str) -> int:
    return (
        db.query(Membership)
        .filter_by(organisation_id=org_id, role="owner")
        .filter(Membership.deleted_at.is_(None))
        .count()
    )


@router.post("", response_model=OrganisationRead, status_code=201)
def create_organisation(
    payload: OrganisationCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if db.query(Organisation).filter_by(slug=payload.slug).first():
        raise HTTPException(status_code=409, detail="Organisation slug already exists")
    org = Organisation(name=payload.name, slug=payload.slug, edition=payload.edition, created_by=user.id)
    db.add(org)
    db.flush()
    now = _utcnow()
    db.add(Membership(user_id=user.id, organisation_id=org.id, role="owner", invited_at=now, accepted_at=now))
    write_audit(db, action="create", resource_type="organisation", organisation_id=org.id,
                user_id=user.id, resource_id=org.id, details={"name": org.name})
    db.commit()
    db.refresh(org)
    return org


@router.get("", response_model=Page[OrganisationRead])
def list_organisations(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    search: str | None = None,
):
    orgs = user_organisations(db, user.id)
    orgs = [o for o in orgs if o.deleted_at is None]
    if search:
        orgs = [o for o in orgs if search.lower() in o.name.lower()]
    return paginate_list(orgs, page, page_size)


@router.get("/{org_id}", response_model=OrganisationRead)
def get_organisation(org_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _member_org_ctx(org_id, user, db).organisation


@router.patch("/{org_id}", response_model=OrganisationRead)
def update_organisation(
    org_id: str,
    payload: OrganisationUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ctx = _member_org_ctx(org_id, user, db)
    ctx.require_roles("owner", "admin")
    org = ctx.organisation
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(org, field, value)
    write_audit(db, action="update", resource_type="organisation", organisation_id=org.id,
                user_id=user.id, resource_id=org.id, details={"fields": list(payload.model_dump(exclude_unset=True))})
    db.commit()
    db.refresh(org)
    return org


@router.patch("/{org_id}/ai-consent", response_model=OrganisationRead)
def set_ai_consent(
    org_id: str,
    payload: AiConsentUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Set the organisation-level AI consent flag (Phase 3).

    Owner/admin only. This is the standing authorisation for the AI
    privacy gate (AI_PROVIDER_ARCHITECTURE §7.2): with consent True,
    the gateway may send content to external providers; without it, a
    per-request `authorised_to_send_externally` is required. The same
    flag is also settable via PATCH /organisations/{id}.
    """
    ctx = _member_org_ctx(org_id, user, db)
    ctx.require_roles("owner", "admin")
    org = ctx.organisation
    org.ai_consent_external_providers = payload.ai_consent_external_providers
    write_audit(db, action="entitlement_change", resource_type="organisation",
                organisation_id=org.id, user_id=user.id, resource_id=org.id,
                details={"ai_consent_external_providers": payload.ai_consent_external_providers})
    db.commit()
    db.refresh(org)
    return org


@router.delete("/{org_id}", status_code=204)
def delete_organisation(org_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = _member_org_ctx(org_id, user, db)
    ctx.require_roles("owner")
    ctx.organisation.deleted_at = _utcnow()
    write_audit(db, action="delete", resource_type="organisation", organisation_id=org.id,
                user_id=user.id, resource_id=org.id, details={"soft_delete": True})
    db.commit()
    return None


# ------------------------------------------------------------- memberships
@router.get("/{org_id}/memberships", response_model=Page[MembershipRead])
def list_memberships(
    org_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
):
    ctx = _member_org_ctx(org_id, user, db)
    q = (
        db.query(Membership)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(Membership.deleted_at.is_(None))
        .order_by(Membership.created_at)
    )
    envelope = paginate(q, page, page_size)
    envelope["items"] = [_membership_with_user(db, m) for m in envelope["items"]]
    return envelope


@router.post("/{org_id}/memberships", response_model=MembershipRead, status_code=201)
def invite_member(
    org_id: str,
    payload: MembershipCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ctx = _member_org_ctx(org_id, user, db)
    ctx.require_roles("owner", "admin")
    if payload.role not in ROLES:
        raise HTTPException(status_code=400, detail=f"Unknown role '{payload.role}'")
    email = payload.email.strip().lower()
    now = _utcnow()
    invited = db.query(User).filter_by(email=email).first()
    if invited is None:
        invited = User(email=email, full_name="", status="invited")
        db.add(invited)
        db.flush()
    existing = (
        db.query(Membership)
        .filter_by(user_id=invited.id, organisation_id=org_id)
        .filter(Membership.deleted_at.is_(None))
        .first()
    )
    if existing is not None:
        raise HTTPException(status_code=409, detail="User is already a member of this organisation")
    # Phase 6: plan seat limit, enforced server-side (403 when exceeded).
    check_seat_limit(db, org_id)
    # Restore a previously removed membership instead of duplicating it.
    removed = (
        db.query(Membership)
        .filter_by(user_id=invited.id, organisation_id=org_id)
        .filter(Membership.deleted_at.is_not(None))
        .first()
    )
    if removed is not None:
        removed.deleted_at = None
        removed.role = payload.role
        removed.invited_by = user.id
        removed.invited_at = now
        membership = removed
    else:
        membership = Membership(
            user_id=invited.id, organisation_id=org_id, role=payload.role,
            invited_by=user.id, invited_at=now,
            accepted_at=now if invited.status == "active" else None,
        )
        db.add(membership)
    db.add(
        Invitation(
            organisation_id=org_id, email=email, role=payload.role,
            invited_by=user.id, token=secrets.token_urlsafe(32), status="pending",
        )
    )
    write_audit(db, action="create", resource_type="membership", organisation_id=org_id,
                user_id=user.id, resource_id=membership.id,
                details={"invited_email": email, "role": payload.role, "email_sent": False})
    db.commit()
    db.refresh(membership)
    return _membership_with_user(db, membership)


@router.get("/{org_id}/invitations", response_model=Page[InvitationRead])
def list_invitations(
    org_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
):
    ctx = _member_org_ctx(org_id, user, db)
    ctx.require_roles("owner", "admin")
    q = (
        db.query(Invitation)
        .filter_by(organisation_id=ctx.organisation_id)
        .order_by(Invitation.created_at.desc())
    )
    return paginate(q, page, page_size)


@router.get("/{org_id}/memberships/{membership_id}", response_model=MembershipRead)
def get_membership(org_id: str, membership_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = _member_org_ctx(org_id, user, db)
    m = (
        db.query(Membership)
        .filter_by(id=membership_id, organisation_id=ctx.organisation_id)
        .filter(Membership.deleted_at.is_(None))
        .first()
    )
    if m is None:
        raise HTTPException(status_code=404, detail="Membership not found")
    return _membership_with_user(db, m)


@router.patch("/{org_id}/memberships/{membership_id}", response_model=MembershipRead)
def change_member_role(
    org_id: str,
    membership_id: str,
    payload: MembershipRoleUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ctx = _member_org_ctx(org_id, user, db)
    ctx.require_roles("owner", "admin")
    if payload.role not in ROLES:
        raise HTTPException(status_code=400, detail=f"Unknown role '{payload.role}'")
    m = (
        db.query(Membership)
        .filter_by(id=membership_id, organisation_id=ctx.organisation_id)
        .filter(Membership.deleted_at.is_(None))
        .first()
    )
    if m is None:
        raise HTTPException(status_code=404, detail="Membership not found")
    if m.role == "owner" and payload.role != "owner" and _owner_count(db, org_id) <= 1:
        raise HTTPException(status_code=409, detail="Cannot demote the last owner")
    if m.user_id == user.id and payload.role not in ("owner", "admin"):
        raise HTTPException(status_code=403, detail="You cannot demote your own role")
    old_role = m.role
    m.role = payload.role
    write_audit(db, action="role_change", resource_type="membership", organisation_id=org_id,
                user_id=user.id, resource_id=m.id,
                details={"target_user_id": m.user_id, "old_role": old_role, "new_role": payload.role})
    db.commit()
    db.refresh(m)
    return _membership_with_user(db, m)


@router.delete("/{org_id}/memberships/{membership_id}", status_code=204)
def remove_member(org_id: str, membership_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = _member_org_ctx(org_id, user, db)
    ctx.require_roles("owner", "admin")
    m = (
        db.query(Membership)
        .filter_by(id=membership_id, organisation_id=ctx.organisation_id)
        .filter(Membership.deleted_at.is_(None))
        .first()
    )
    if m is None:
        raise HTTPException(status_code=404, detail="Membership not found")
    if m.role == "owner" and _owner_count(db, org_id) <= 1:
        raise HTTPException(status_code=409, detail="Cannot remove the last owner")
    if m.user_id == user.id and m.role == "owner" and _owner_count(db, org_id) <= 1:
        raise HTTPException(status_code=409, detail="Cannot remove the last owner")
    m.deleted_at = _utcnow()
    write_audit(db, action="delete", resource_type="membership", organisation_id=org_id,
                user_id=user.id, resource_id=m.id, details={"target_user_id": m.user_id})
    db.commit()
    return None
