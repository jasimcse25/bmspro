"""Deployment-config + Edge Connector schemas (Phase 6)."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


# ------------------------------------------------------- deployment configs
class DeploymentConfigCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    edition: str = Field(default="saas", pattern="^(saas|enterprise)$")
    database_ref: str | None = Field(default=None, max_length=128)
    storage_bucket_ref: str | None = Field(default=None, max_length=128)
    redis_ref: str | None = Field(default=None, max_length=128)
    ai_credentials_ref: str | None = Field(default=None, max_length=128)
    backup_schedule_cron: str | None = Field(default=None, max_length=64)
    backup_retention_days: int | None = Field(default=None, ge=1, le=3650)
    notes: str | None = None


class DeploymentConfigUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    edition: str | None = Field(default=None, pattern="^(saas|enterprise)$")
    database_ref: str | None = Field(default=None, max_length=128)
    storage_bucket_ref: str | None = Field(default=None, max_length=128)
    redis_ref: str | None = Field(default=None, max_length=128)
    ai_credentials_ref: str | None = Field(default=None, max_length=128)
    backup_schedule_cron: str | None = Field(default=None, max_length=64)
    backup_retention_days: int | None = Field(default=None, ge=1, le=3650)
    notes: str | None = None


class DeploymentConfigRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    edition: str
    database_ref: str | None = None
    storage_bucket_ref: str | None = None
    redis_ref: str | None = None
    ai_credentials_ref: str | None = None
    backup_schedule_cron: str | None = None
    backup_retention_days: int | None = None
    notes: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


# ---------------------------------------------------------- edge connectors
class EdgeConnectorCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)
    outbound_only: bool = True
    read_only: bool = True
    allowlist: list[str] = Field(default_factory=list)


class EdgeConnectorUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=128)
    status: str | None = Field(default=None, pattern="^(registered|active|offline|revoked)$")
    outbound_only: bool | None = None
    read_only: bool | None = None
    allowlist: list[str] | None = None


class EdgeConnectorRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    name: str
    status: str
    outbound_only: bool
    read_only: bool
    allowlist: list = Field(default_factory=list)
    last_seen_at: datetime | None = None
    last_health: dict | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class EdgeConnectorHealth(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str = Field(pattern="^(active|offline)$")
    details: dict = Field(default_factory=dict)


class EdgeConnectorCommandCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command: str = Field(min_length=1, max_length=128)
    payload: dict = Field(default_factory=dict)


class EdgeConnectorCommandRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    connector_id: str
    command: str
    payload: dict = Field(default_factory=dict)
    status: str
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None
