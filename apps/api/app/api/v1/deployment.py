"""Deployment configs + Edge Connector foundations (Phase 6).

Deployment configs (`/deployment-configs`): one per organisation,
owner/admin only. Values are REFERENCES BY NAME ONLY — the API
rejects anything that looks like a secret, a URL, or a connection
string (see `_validate_ref`).

Edge Connectors (`/edge-connectors`): registration + health reporting
+ allowlist/command model for the FUTURE Edge Connector. No connector
exists yet and no command is ever executed by this API — commands are
stored as `pending` for a future connector to poll. No socket /
BACnet / Modbus / Siemens client code exists anywhere in this
codebase (asserted by tests/test_phase6.py). Audit `actor_type=
'edge_connector'` is reserved but NEVER emitted here.
"""
import re

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.v1.common import utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.deployment import (
    DeploymentConfig,
    EdgeConnector,
    EdgeConnectorCommand,
)
from app.schemas.deployment import (
    DeploymentConfigCreate,
    DeploymentConfigRead,
    DeploymentConfigUpdate,
    EdgeConnectorCommandCreate,
    EdgeConnectorCommandRead,
    EdgeConnectorCreate,
    EdgeConnectorHealth,
    EdgeConnectorRead,
    EdgeConnectorUpdate,
)

router = APIRouter(tags=["deployment-edge"])

_READ = Depends(resolve_tenant)
_ADMIN = Depends(require_roles("owner", "admin"))
_WRITE = Depends(require_roles("owner", "admin", "engineer"))

_REF_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-/]{0,127}$")
_FORBIDDEN_REF = re.compile(r"(://|=|sk-|ghp_|AKIA|password|secret|token|bearer)", re.IGNORECASE)


def _validate_ref(field: str, value: str | None) -> None:
    """A deployment-config ref must be a plain name, never a secret or URL."""
    if value is None:
        return
    if not _REF_RE.match(value) or _FORBIDDEN_REF.search(value) or " " in value:
        raise ApiError(
            400, "validation_error",
            f"{field} must be a plain resource name (letters, digits, '.', '_', '-', '/'), "
            "never a URL, connection string, password, token or key.",
            details={"fields": {field: ["must be a plain resource name, not a secret or URL"]}},
        )


def _validate_cron(value: str | None) -> None:
    if value is None:
        return
    parts = value.split()
    if len(parts) != 5 or any(not re.match(r"^[\d\*\/,\-]+$", p) for p in parts):
        raise ApiError(400, "validation_error", "backup_schedule_cron must be a 5-field cron expression",
                       details={"fields": {"backup_schedule_cron": ["must be a 5-field cron expression"]}})


# ------------------------------------------------------- deployment configs
@router.post("/deployment-configs", response_model=DeploymentConfigRead, status_code=201)
def create_deployment_config(payload: DeploymentConfigCreate, ctx: TenantContext = _ADMIN,
                             db: Session = Depends(get_db)):
    existing = (
        db.query(DeploymentConfig)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(DeploymentConfig.deleted_at.is_(None))
        .first()
    )
    if existing is not None:
        raise ApiError(409, "conflict", "This organisation already has a deployment config",
                       details={"deployment_config_id": existing.id})
    for field in ("database_ref", "storage_bucket_ref", "redis_ref", "ai_credentials_ref"):
        _validate_ref(field, getattr(payload, field))
    _validate_cron(payload.backup_schedule_cron)
    cfg = DeploymentConfig(organisation_id=ctx.organisation_id, created_by=ctx.user.id,
                           **payload.model_dump())
    db.add(cfg)
    db.flush()
    write_audit(db, action="create", resource_type="deployment_config",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id, resource_id=cfg.id,
                details={"edition": cfg.edition})
    db.commit()
    db.refresh(cfg)
    return cfg


@router.get("/deployment-configs", response_model=Page[DeploymentConfigRead])
def list_deployment_configs(ctx: TenantContext = _ADMIN, db: Session = Depends(get_db),
                            page: int = Query(default=1, ge=1),
                            page_size: int = Query(default=20, ge=1, le=100)):
    q = (
        db.query(DeploymentConfig)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(DeploymentConfig.deleted_at.is_(None))
        .order_by(DeploymentConfig.created_at.desc())
    )
    return paginate(q, page, page_size)


@router.get("/deployment-configs/current", response_model=DeploymentConfigRead)
def get_current_deployment_config(ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    cfg = (
        db.query(DeploymentConfig)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(DeploymentConfig.deleted_at.is_(None))
        .first()
    )
    if cfg is None:
        raise ApiError(404, "not_found", "No deployment config for this organisation")
    return cfg


def _scoped_config(db: Session, org_id: str, config_id: str) -> DeploymentConfig:
    cfg = (
        db.query(DeploymentConfig)
        .filter_by(id=config_id, organisation_id=org_id)
        .filter(DeploymentConfig.deleted_at.is_(None))
        .first()
    )
    if cfg is None:
        raise ApiError(404, "not_found", "Deployment config not found")
    return cfg


@router.get("/deployment-configs/{config_id}", response_model=DeploymentConfigRead)
def get_deployment_config(config_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _scoped_config(db, ctx.organisation_id, config_id)


@router.patch("/deployment-configs/{config_id}", response_model=DeploymentConfigRead)
def update_deployment_config(config_id: str, payload: DeploymentConfigUpdate,
                             ctx: TenantContext = _ADMIN, db: Session = Depends(get_db)):
    cfg = _scoped_config(db, ctx.organisation_id, config_id)
    for field, value in payload.model_dump(exclude_unset=True).items():
        if field in ("database_ref", "storage_bucket_ref", "redis_ref", "ai_credentials_ref"):
            _validate_ref(field, value)
        if field == "backup_schedule_cron":
            _validate_cron(value)
        setattr(cfg, field, value)
    write_audit(db, action="update", resource_type="deployment_config",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id, resource_id=cfg.id,
                details={"fields": list(payload.model_dump(exclude_unset=True))})
    db.commit()
    db.refresh(cfg)
    return cfg


@router.delete("/deployment-configs/{config_id}", status_code=204)
def delete_deployment_config(config_id: str, ctx: TenantContext = _ADMIN,
                             db: Session = Depends(get_db)):
    cfg = _scoped_config(db, ctx.organisation_id, config_id)
    cfg.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="deployment_config",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id, resource_id=cfg.id,
                details={"soft_delete": True})
    db.commit()
    return None


# ---------------------------------------------------------- edge connectors
def _scoped_connector(db: Session, org_id: str, connector_id: str) -> EdgeConnector:
    conn = (
        db.query(EdgeConnector)
        .filter_by(id=connector_id, organisation_id=org_id)
        .filter(EdgeConnector.deleted_at.is_(None))
        .first()
    )
    if conn is None:
        raise ApiError(404, "not_found", "Edge Connector not found")
    return conn


@router.post("/edge-connectors", response_model=EdgeConnectorRead, status_code=201)
def register_edge_connector(payload: EdgeConnectorCreate, ctx: TenantContext = _WRITE,
                            db: Session = Depends(get_db)):
    # Allowlist entries must be plain "domain:action" tokens.
    for entry in payload.allowlist:
        if not re.match(r"^[a-z0-9_]+:[a-z0-9_]+$", entry):
            raise ApiError(400, "validation_error",
                           f"Allowlist entry '{entry}' must look like 'domain:action' (e.g. 'bacnet:read')",
                           details={"fields": {"allowlist": [f"invalid entry '{entry}'"]}})
    conn = EdgeConnector(
        organisation_id=ctx.organisation_id, created_by=ctx.user.id,
        registered_by=ctx.user.id, status="registered", **payload.model_dump(),
    )
    db.add(conn)
    db.flush()
    write_audit(db, action="create", resource_type="edge_connector",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id, resource_id=conn.id,
                details={"name": conn.name, "outbound_only": conn.outbound_only,
                         "read_only": conn.read_only})
    db.commit()
    db.refresh(conn)
    return conn


@router.get("/edge-connectors", response_model=Page[EdgeConnectorRead])
def list_edge_connectors(ctx: TenantContext = _READ, db: Session = Depends(get_db),
                         page: int = Query(default=1, ge=1),
                         page_size: int = Query(default=20, ge=1, le=100),
                         status: str | None = None):
    q = (
        db.query(EdgeConnector)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(EdgeConnector.deleted_at.is_(None))
        .order_by(EdgeConnector.created_at.desc())
    )
    if status:
        q = q.filter(EdgeConnector.status == status)
    return paginate(q, page, page_size)


@router.get("/edge-connectors/{connector_id}", response_model=EdgeConnectorRead)
def get_edge_connector(connector_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _scoped_connector(db, ctx.organisation_id, connector_id)


@router.patch("/edge-connectors/{connector_id}", response_model=EdgeConnectorRead)
def update_edge_connector(connector_id: str, payload: EdgeConnectorUpdate,
                          ctx: TenantContext = _ADMIN, db: Session = Depends(get_db)):
    conn = _scoped_connector(db, ctx.organisation_id, connector_id)
    if payload.allowlist is not None:
        for entry in payload.allowlist:
            if not re.match(r"^[a-z0-9_]+:[a-z0-9_]+$", entry):
                raise ApiError(400, "validation_error", f"Allowlist entry '{entry}' must look like 'domain:action'",
                               details={"fields": {"allowlist": [f"invalid entry '{entry}'"]}})
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(conn, field, value)
    write_audit(db, action="update", resource_type="edge_connector",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id, resource_id=conn.id,
                details={"fields": list(payload.model_dump(exclude_unset=True))})
    db.commit()
    db.refresh(conn)
    return conn


@router.delete("/edge-connectors/{connector_id}", status_code=204)
def delete_edge_connector(connector_id: str, ctx: TenantContext = _ADMIN,
                          db: Session = Depends(get_db)):
    conn = _scoped_connector(db, ctx.organisation_id, connector_id)
    conn.deleted_at = utcnow()
    conn.status = "revoked"
    write_audit(db, action="delete", resource_type="edge_connector",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id, resource_id=conn.id,
                details={"soft_delete": True, "status": "revoked"})
    db.commit()
    return None


@router.post("/edge-connectors/{connector_id}/health", response_model=EdgeConnectorRead)
def report_edge_connector_health(connector_id: str, payload: EdgeConnectorHealth,
                                 ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    """Health report from (or about) a connector. In Phase 6 the
    connector itself does not exist, so this endpoint records a health
    report made by an authenticated user; a future connector would
    authenticate with its own credential and call the same endpoint.
    Records `last_seen_at` and the reported health payload."""
    conn = _scoped_connector(db, ctx.organisation_id, connector_id)
    if conn.status == "revoked":
        raise ApiError(409, "conflict", "A revoked connector cannot report health")
    conn.status = payload.status
    conn.last_seen_at = utcnow()
    conn.last_health = {"status": payload.status, **payload.details}
    write_audit(db, action="update", resource_type="edge_connector",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id, resource_id=conn.id,
                details={"event": "health_report", "status": payload.status})
    db.commit()
    db.refresh(conn)
    return conn


@router.post("/edge-connectors/{connector_id}/commands", response_model=EdgeConnectorCommandRead,
             status_code=201)
def request_edge_connector_command(connector_id: str, payload: EdgeConnectorCommandCreate,
                                   ctx: TenantContext = _ADMIN, db: Session = Depends(get_db)):
    """Queue a command for a connector. The command MUST be in the
    connector's allowlist or it is refused with 403; read-only
    connectors refuse every command. The command is stored as
    `pending` — nothing executes it in Phase 6."""
    conn = _scoped_connector(db, ctx.organisation_id, connector_id)
    if conn.status == "revoked":
        raise ApiError(409, "conflict", "A revoked connector cannot receive commands")
    if conn.read_only:
        raise ApiError(403, "forbidden", "Connector is read-only: commands are not permitted")
    if payload.command not in (conn.allowlist or []):
        raise ApiError(403, "forbidden",
                       f"Command '{payload.command}' is not in this connector's allowlist",
                       details={"command": payload.command, "allowlist": conn.allowlist or []})
    cmd = EdgeConnectorCommand(
        organisation_id=ctx.organisation_id, connector_id=conn.id,
        command=payload.command, payload=payload.payload, status="pending",
        requested_by=ctx.user.id, created_by=ctx.user.id,
    )
    db.add(cmd)
    db.flush()
    write_audit(db, action="create", resource_type="edge_connector_command",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id, resource_id=cmd.id,
                details={"connector_id": conn.id, "command": cmd.command})
    db.commit()
    db.refresh(cmd)
    return cmd


@router.get("/edge-connectors/{connector_id}/commands", response_model=Page[EdgeConnectorCommandRead])
def list_edge_connector_commands(connector_id: str, ctx: TenantContext = _READ,
                                 db: Session = Depends(get_db),
                                 page: int = Query(default=1, ge=1),
                                 page_size: int = Query(default=20, ge=1, le=100)):
    conn = _scoped_connector(db, ctx.organisation_id, connector_id)
    q = (
        db.query(EdgeConnectorCommand)
        .filter_by(organisation_id=ctx.organisation_id, connector_id=conn.id)
        .order_by(EdgeConnectorCommand.created_at.desc())
    )
    return paginate(q, page, page_size)
