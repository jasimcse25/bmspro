"""Auth + user schemas (API_SPECIFICATION §6, §8.1)."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.organisation import OrganisationRead


class RegisterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=255, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    full_name: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=10, max_length=128)
    organisation_name: str | None = Field(default=None, min_length=1, max_length=255)


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=255, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    password: str = Field(min_length=1, max_length=128)


class RefreshRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    refresh_token: str = Field(min_length=10)


class LogoutRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    refresh_token: str | None = None


class SwitchOrganisationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    organisation_id: str


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    email: str
    full_name: str
    status: str
    last_login_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class MembershipSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    organisation_id: str
    role: str
    organisation_name: str | None = None


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int
    user: UserRead
    organisations: list[OrganisationRead] = []
    active_organisation_id: str | None = None


class MeResponse(BaseModel):
    user: UserRead
    organisations: list[OrganisationRead] = []
    memberships: list[MembershipSummary] = []
    active_organisation_id: str | None = None


class UserUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    full_name: str | None = Field(default=None, min_length=1, max_length=255)
