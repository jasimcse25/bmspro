import re
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, model_validator


def _slugify(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", value.strip().lower()).strip("-") or "organisation"


class OrganisationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=255)
    slug: str | None = None
    edition: str = "saas"

    @model_validator(mode="after")
    def _default_slug(self):
        if not self.slug:
            self.slug = _slugify(self.name)
        return self


class OrganisationUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=255)
    slug: str | None = None
    ai_consent_external_providers: bool | None = None
    data_retention_days: int | None = None


class AiConsentUpdate(BaseModel):
    """Dedicated AI-consent body (Phase 3): the organisation-level
    authorisation for sending content to external AI providers
    (AI_PROVIDER_ARCHITECTURE §7.2). Owner/admin only."""

    model_config = ConfigDict(extra="forbid")
    ai_consent_external_providers: bool


class OrganisationRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    slug: str
    edition: str
    entitlements: dict = {}
    ai_consent_external_providers: bool = False
    data_retention_days: int | None = None
    created_at: datetime
    updated_at: datetime


class MembershipUserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    email: str
    full_name: str


class MembershipRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    user_id: str
    role: str
    invited_at: datetime | None = None
    accepted_at: datetime | None = None
    created_at: datetime
    updated_at: datetime
    user: MembershipUserRead | None = None


class MembershipCreate(BaseModel):
    """Invite/add a member by email. No email is sent in Phase 1 — the
    invite is recorded (see InvitationRead) and labelled as such."""

    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=255, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    role: str = "viewer"


class MembershipRoleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str


class InvitationRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    email: str
    role: str
    status: str
    email_sent: bool = False  # Phase 1: no email is sent; invite is recorded only.
    created_at: datetime
    accepted_at: datetime | None = None
