"""Authentication, tenant resolution and RBAC (Phase 1).

Gate decision (FINAL_ARCHITECTURE §18 Q1): in-house JWT, no identity
provider. Access tokens are short-lived JWTs (15 min); refresh tokens are
rotating, single-use, stored only as a SHA-256 hash in `refresh_tokens`
and revoked on logout / rotation / password change.

Tenant resolution (API_SPECIFICATION §2): the active organisation comes
from the authenticated user's memberships — either the `org_id` claim in
the access token, or an explicit `X-Organisation-Id` *selection* header
validated against those memberships (selection only, never authentication).
The interim header-as-auth was removed in Phase 1.

Roles are per-membership: owner, admin, engineer, qa, viewer, billing_admin
(TENANT_SECURITY_DESIGN §3). Role decisions are always re-read from the
database per request, never trusted from token claims alone.
"""
import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, Header, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.models.organisation import Organisation
from app.models.user import Membership, User

ROLES = ("owner", "admin", "engineer", "qa", "viewer", "billing_admin")

_bearer = HTTPBearer(auto_error=False)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


# ---------------------------------------------------------------- passwords
def hash_password(password: str) -> str:
    """bcrypt (adaptive hash). DATABASE_SCHEMA §3.1 allows bcrypt; Argon2id
    was the preference but bcrypt 4.1.3 is the pinned, verified choice for
    Phase 1 — recorded here, not silently substituted."""
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, hashed: str | None) -> bool:
    if not hashed:
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), hashed.encode("utf-8"))
    except ValueError:
        return False


# ------------------------------------------------------------------- tokens
def _encode(payload: dict) -> str:
    settings = get_settings()
    return jwt.encode(payload, settings.secret_key, algorithm=settings.jwt_algorithm)


def create_access_token(user: User, organisation_id: str | None) -> tuple[str, int]:
    settings = get_settings()
    expires = int(settings.access_token_expire_minutes * 60)
    now = _utcnow()
    token = _encode(
        {
            "sub": user.id,
            "org_id": organisation_id,
            "type": "access",
            "iat": now,
            "exp": now + timedelta(seconds=expires),
            "jti": str(uuid.uuid4()),
        }
    )
    return token, expires


def create_refresh_token() -> tuple[str, str]:
    """Returns (raw token presented to the client, sha256 hash for storage)."""
    raw = secrets.token_urlsafe(48)
    return raw, hashlib.sha256(raw.encode("utf-8")).hexdigest()


def decode_token(token: str, expected_type: str) -> dict:
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[settings.jwt_algorithm])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid token")
    if payload.get("type") != expected_type:
        raise HTTPException(status_code=401, detail="Invalid token type")
    return payload


# ------------------------------------------------------------------ context
@dataclass
class TenantContext:
    user: User
    organisation: Organisation
    membership: Membership

    @property
    def organisation_id(self) -> str:
        return self.organisation.id

    @property
    def role(self) -> str:
        return self.membership.role

    def require_roles(self, *roles: str) -> None:
        if self.role not in roles:
            raise HTTPException(status_code=403, detail=f"Role '{self.role}' may not perform this action")


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    db: Session = Depends(get_db),
) -> User:
    if credentials is None or not credentials.credentials:
        raise HTTPException(status_code=401, detail="Missing Authorization header")
    payload = decode_token(credentials.credentials, "access")
    user = db.get(User, payload.get("sub"))
    if user is None or getattr(user, "deleted_at", None) is not None:
        raise HTTPException(status_code=401, detail="Invalid token")
    if user.status != "active":
        raise HTTPException(status_code=401, detail="Account is not active")
    # Stash the token's org claim (request-only) so resolve_tenant can
    # prefer it when no explicit organisation selection is sent.
    user._token_org_id = payload.get("org_id")  # type: ignore[attr-defined]
    return user


def _active_memberships(db: Session, user_id: str) -> list[Membership]:
    return (
        db.query(Membership)
        .filter(Membership.user_id == user_id, Membership.deleted_at.is_(None))
        .order_by(Membership.created_at)
        .all()
    )


def set_tenant_context(db: Session, user_id: str, organisation_id: str | None) -> None:
    """Set the Postgres RLS session variables for this transaction.

    No-op on SQLite (no RLS there). Uses SET LOCAL so the setting lives
    only for the current transaction and cannot leak across pooled
    connections (TENANT_SECURITY_DESIGN §4.1). Callers must call this
    before any tenant query in the request.
    """
    if db.bind is None or db.bind.dialect.name != "postgresql":
        return
    db.execute(
        text("SELECT set_config('app.current_user_id', :uid, true)"),
        {"uid": user_id},
    )
    db.execute(
        text("SELECT set_config('app.current_organisation_id', :oid, true)"),
        {"oid": organisation_id or ""},
    )


def resolve_tenant(
    x_organisation_id: str | None = Header(default=None, alias="X-Organisation-Id"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TenantContext:
    """Resolve the active organisation for an authenticated request.

    Selection order: explicit X-Organisation-Id header (validated against
    memberships), else the org_id claim in the access token, else the
    user's first membership. A header naming an org the user is not a
    member of is 403 (not_a_member); a user with no memberships is 403.
    """
    memberships = _active_memberships(db, user.id)
    if not memberships:
        raise HTTPException(status_code=403, detail="User has no organisation membership")
    by_org = {m.organisation_id: m for m in memberships}
    wanted: str | None = None
    if x_organisation_id:
        try:
            wanted = str(uuid.UUID(x_organisation_id))
        except (ValueError, AttributeError, TypeError):
            raise HTTPException(status_code=400, detail="X-Organisation-Id must be a valid UUID")
        if wanted not in by_org:
            raise HTTPException(status_code=403, detail="Not a member of the requested organisation")
    if wanted is None:
        # Token claim, if it names one of the user's orgs.
        token_org = getattr(user, "_token_org_id", None)
        if token_org and token_org in by_org:
            wanted = token_org
    if wanted is None:
        wanted = memberships[0].organisation_id
    membership = by_org[wanted]
    org = db.get(Organisation, wanted)
    if org is None or getattr(org, "deleted_at", None) is not None:
        raise HTTPException(status_code=404, detail="Organisation not found")
    set_tenant_context(db, user.id, wanted)
    return TenantContext(user=user, organisation=org, membership=membership)


def require_roles(*roles: str):
    def _check(ctx: TenantContext = Depends(resolve_tenant)) -> TenantContext:
        ctx.require_roles(*roles)
        return ctx

    return _check
