"""Real authentication (Phase 1) — in-house JWT (gate decision §18 Q1).

Endpoints (API_SPECIFICATION §6):
  POST /auth/register, /auth/login, /auth/logout, /auth/me, /auth/refresh
  POST /auth/switch-organisation (Phase 1 session/organisation-switch
  endpoint from API_SPECIFICATION §2.3).

Login errors are identical for "unknown email" and "wrong password" so
the endpoint does not enable account enumeration (TENANT_SECURITY_DESIGN
§5.1). Passwords: bcrypt, min 10 chars. Registering with an invited email
accepts the pending invitations and activates the account.
"""
import hashlib
import secrets
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app.core.audit import write_audit
from app.core.config import get_settings
from app.core.database import get_db
from app.core.rate_limit import login_limiter, register_limiter
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    get_current_user,
    hash_password,
    verify_password,
)
from app.core.tokens import (
    issue_token_pair,
    membership_summaries,
    revoke_all_refresh_tokens,
    revoke_refresh_token,
    user_organisations,
)
from app.models.auth import Invitation, RefreshToken
from app.models.organisation import Organisation
from app.models.user import Membership, User
from app.schemas.auth import (
    LoginRequest,
    LogoutRequest,
    MeResponse,
    RefreshRequest,
    RegisterRequest,
    SwitchOrganisationRequest,
    TokenResponse,
    UserRead,
)
from app.schemas.organisation import OrganisationCreate, OrganisationRead

router = APIRouter(prefix="/auth", tags=["auth"])

_LOGIN_FAILED = "Invalid email or password."


def _slugify(name: str) -> str:
    import re

    return re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-") or "organisation"


def _client_ip(request: Request) -> str | None:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else None


@router.post("/register", response_model=TokenResponse, status_code=201)
def register(payload: RegisterRequest, request: Request, db: Session = Depends(get_db)):
    # Phase 2 rate limit: 10/hour per IP (TENANT_SECURITY_DESIGN §5.3).
    settings = get_settings()
    ip = _client_ip(request) or "unknown"
    register_limiter.check(f"register:ip:{ip}", settings.register_rate_limit_per_hour, 3600)
    email = payload.email.strip().lower()
    existing = db.query(User).filter_by(email=email).first()
    if existing is not None and existing.status == "active" and existing.hashed_password:
        raise HTTPException(status_code=409, detail="An account with this email already exists")
    if len(payload.password) < settings.password_min_length:
        raise HTTPException(
            status_code=400,
            detail=f"Password must be at least {settings.password_min_length} characters",
        )
    now = datetime.now(timezone.utc)
    if existing is not None:
        # Invited user completing registration: activate, accept invitations.
        user = existing
        user.full_name = payload.full_name
        user.hashed_password = hash_password(payload.password)
        user.status = "active"
        for inv in db.query(Invitation).filter_by(email=email, status="pending").all():
            inv.status = "accepted"
            inv.accepted_at = now
        for m in db.query(Membership).filter_by(user_id=user.id).all():
            if m.accepted_at is None:
                m.accepted_at = now
    else:
        user = User(email=email, full_name=payload.full_name, hashed_password=hash_password(payload.password), status="active")
        db.add(user)
        db.flush()
    active_org_id: str | None = None
    if payload.organisation_name:
        slug = _slugify(payload.organisation_name)
        if db.query(Organisation).filter_by(slug=slug).first():
            slug = f"{slug}-{uuid.uuid4().hex[:6]}"
        org = Organisation(name=payload.organisation_name, slug=slug, edition="saas", created_by=user.id)
        db.add(org)
        db.flush()
        db.add(Membership(user_id=user.id, organisation_id=org.id, role="owner", invited_at=now, accepted_at=now))
        active_org_id = org.id
        write_audit(db, action="create", resource_type="organisation", organisation_id=org.id,
                    user_id=user.id, resource_id=org.id, details={"name": org.name})
    else:
        memberships = db.query(Membership).filter_by(user_id=user.id).order_by(Membership.created_at).all()
        if memberships:
            active_org_id = memberships[0].organisation_id
    write_audit(db, action="login", resource_type="user", user_id=user.id,
                resource_id=user.id, details={"event": "register"}, ip_address=_client_ip(request),
                user_agent=request.headers.get("user-agent"))
    db.commit()
    db.refresh(user)
    return issue_token_pair(db, user, active_org_id)


@router.post("/login", response_model=TokenResponse)
def login(payload: LoginRequest, request: Request, db: Session = Depends(get_db)):
    # Phase 2 rate limit: 5 attempts/minute per IP AND per account
    # (TENANT_SECURITY_DESIGN §5.3). Counts every attempt, success or
    # failure; exceeding either dimension returns 429.
    settings = get_settings()
    ip = _client_ip(request) or "unknown"
    email = payload.email.strip().lower()
    login_limiter.check(f"login:ip:{ip}", settings.login_rate_limit_per_minute, 60)
    login_limiter.check(f"login:email:{email}", settings.login_rate_limit_per_minute, 60)
    user = db.query(User).filter_by(email=email).first()
    if user is None or not verify_password(payload.password, user.hashed_password):
        write_audit(db, action="login", resource_type="user", details={"event": "login_failed", "email": email},
                    ip_address=_client_ip(request), user_agent=request.headers.get("user-agent"))
        db.commit()
        raise HTTPException(status_code=401, detail=_LOGIN_FAILED)
    if user.status != "active":
        raise HTTPException(status_code=401, detail=_LOGIN_FAILED)
    user.last_login_at = datetime.now(timezone.utc)
    orgs = user_organisations(db, user.id)
    active_org_id = orgs[0].id if orgs else None
    # Prefer the org recorded on the most recent refresh? No — first
    # membership is deterministic; switching is via /switch-organisation.
    write_audit(db, action="login", resource_type="user", user_id=user.id, resource_id=user.id,
                details={"event": "login"}, ip_address=_client_ip(request),
                user_agent=request.headers.get("user-agent"))
    db.commit()
    db.refresh(user)
    return issue_token_pair(db, user, active_org_id)


@router.post("/refresh", response_model=TokenResponse)
def refresh(payload: RefreshRequest, db: Session = Depends(get_db)):
    token_hash = hashlib.sha256(payload.refresh_token.encode("utf-8")).hexdigest()
    row = db.query(RefreshToken).filter_by(token_hash=token_hash).first()
    now = datetime.now(timezone.utc)
    expires_at = row.expires_at if row is not None else None
    if expires_at is not None and expires_at.tzinfo is None:
        # SQLite stores datetimes without tzinfo; treat them as UTC.
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if row is None or row.revoked_at is not None or (expires_at is not None and expires_at <= now):
        raise HTTPException(status_code=401, detail="Invalid or expired refresh token")
    user = db.get(User, row.user_id)
    if user is None or user.status != "active":
        raise HTTPException(status_code=401, detail="Invalid or expired refresh token")
    # Rotation: revoke the presented token, issue a fresh pair.
    row.revoked_at = now
    db.flush()
    orgs = user_organisations(db, user.id)
    active_org_id = orgs[0].id if orgs else None
    raw_refresh, new_hash = create_refresh_token()
    settings = get_settings()
    from datetime import timedelta

    new_row = RefreshToken(
        user_id=user.id,
        token_hash=new_hash,
        expires_at=now + timedelta(days=settings.refresh_token_expire_days),
    )
    db.add(new_row)
    db.commit()
    access, expires_in = create_access_token(user, active_org_id)
    return TokenResponse(
        access_token=access,
        refresh_token=raw_refresh,
        expires_in=expires_in,
        user=UserRead.model_validate(user),
        organisations=[OrganisationRead.model_validate(o) for o in orgs],
        active_organisation_id=active_org_id,
    )


@router.post("/logout")
def logout(payload: LogoutRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if payload.refresh_token:
        revoke_refresh_token(db, payload.refresh_token)
    else:
        revoke_all_refresh_tokens(db, user.id)
    write_audit(db, action="logout", resource_type="user", user_id=user.id, resource_id=user.id,
                details={"event": "logout"})
    db.commit()
    return {}


@router.get("/me", response_model=MeResponse)
def me(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    orgs = user_organisations(db, user.id)
    active = orgs[0].id if orgs else None
    token_org = getattr(user, "_token_org_id", None)
    if token_org and any(o.id == token_org for o in orgs):
        active = token_org
    return MeResponse(
        user=UserRead.model_validate(user),
        organisations=[OrganisationRead.model_validate(o) for o in orgs],
        memberships=membership_summaries(db, user.id),
        active_organisation_id=active,
    )


@router.post("/switch-organisation", response_model=TokenResponse)
def switch_organisation(
    payload: SwitchOrganisationRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    membership = (
        db.query(Membership)
        .filter_by(user_id=user.id, organisation_id=payload.organisation_id)
        .filter(Membership.deleted_at.is_(None))
        .first()
    )
    if membership is None:
        raise HTTPException(status_code=403, detail="Not a member of the requested organisation")
    revoke_all_refresh_tokens(db, user.id)
    return issue_token_pair(db, user, payload.organisation_id)
