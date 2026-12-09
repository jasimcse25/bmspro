"""Enterprise deployment config + Edge Connector foundations (Phase 6).

DeploymentConfig: per-organisation deployment configuration. It stores
REFERENCES BY NAME ONLY (database name, bucket name, Redis name, AI
credential reference) — never connection strings, passwords, keys or
other secret values. Validation in the API rejects anything that looks
like a secret or a URL.

EdgeConnector: registration record for a future Edge Connector. The
connector does NOT exist yet — this is scaffolding only (roadmap §8):
registration + health reporting + an allowlist/command model. No
socket/BACnet/Modbus/Siemens client code exists anywhere in this
codebase (asserted by tests/test_phase6.py). `actor_type=
'edge_connector'` is RESERVED in docs/code but NEVER emitted — no
audit row is ever written with it until a real connector exists.
"""
from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase

DEPLOYMENT_EDITIONS = ("saas", "enterprise")
EDGE_CONNECTOR_STATUSES = ("registered", "active", "offline", "revoked")
EDGE_COMMAND_STATUSES = ("pending", "acknowledged", "rejected", "completed")


class DeploymentConfig(TimestampedBase):
    __tablename__ = "deployment_configs"

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    edition: Mapped[str] = mapped_column(String(32), nullable=False, default="saas")
    # References by NAME only — never values/secrets.
    database_ref: Mapped[str | None] = mapped_column(String(128), nullable=True)
    storage_bucket_ref: Mapped[str | None] = mapped_column(String(128), nullable=True)
    redis_ref: Mapped[str | None] = mapped_column(String(128), nullable=True)
    ai_credentials_ref: Mapped[str | None] = mapped_column(String(128), nullable=True)
    backup_schedule_cron: Mapped[str | None] = mapped_column(String(64), nullable=True)
    backup_retention_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class EdgeConnector(TimestampedBase):
    __tablename__ = "edge_connectors"

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="registered")
    # Outbound-only, read-only by default — the future connector initiates
    # all connections outward from the customer site and never accepts
    # inbound connections; it reads only unless a command is allowlisted.
    outbound_only: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    read_only: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Allowlist: JSON list of permitted command strings, e.g.
    # ["bacnet:read", "trend:read"]. Empty = no commands permitted.
    allowlist: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_health: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    registered_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class EdgeConnectorCommand(TimestampedBase):
    """A command requested for an Edge Connector.

    Commands are stored, allowlist-checked at request time, and listed
    for the (future) connector to poll. No command is ever executed by
    this API — there is no connector to execute it, and no live device
    path exists. `status` starts `pending`.
    """

    __tablename__ = "edge_connector_commands"

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    connector_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("edge_connectors.id", ondelete="CASCADE"), nullable=False, index=True
    )
    command: Mapped[str] = mapped_column(String(128), nullable=False)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")
    requested_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
