"""Alarms (API_SPECIFICATION §24, Phase 5).

Alarm definitions + current state (`active` / `acknowledged` /
`resolved` / `suppressed`). State changes go through the dedicated
endpoints: acknowledge only from `active` (else 409), resolve only
from `active` / `acknowledged` (else 409). PATCH updates definition
fields only — `state` is not settable there (rejected by
`extra='forbid'`), so the state machine cannot be bypassed.

History (`GET .../alarms/{id}/history`) is derived from
`audit_records`: every create / acknowledge / resolve / update that
changes state writes an audit row with `details.event` =
`raised` / `acknowledged` / `resolved` and `from_state` /
`to_state`; the history endpoint returns those transitions newest
first, envelope-paginated.
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate, paginate_list
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.auth import AuditRecord
from app.models.equipment import Equipment
from app.models.graphics import Alarm
from app.models.io_point import IoPoint
from app.schemas.graphics import AlarmCreate, AlarmHistoryEntry, AlarmRead, AlarmUpdate

router = APIRouter(tags=["alarms"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_ACK = Depends(require_roles("owner", "admin", "engineer", "qa"))
_DELETE = Depends(require_roles("owner", "admin"))


def _validate_links(db: Session, org_id: str, project_id: str,
                    io_point_id: str | None, equipment_id: str | None) -> None:
    if io_point_id:
        point = (
            db.query(IoPoint)
            .filter_by(id=io_point_id, organisation_id=org_id, project_id=project_id)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if point is None:
            raise ApiError(400, "validation_error",
                           f"io_point_id {io_point_id} was not found in this project")
    if equipment_id:
        item = (
            db.query(Equipment)
            .filter_by(id=equipment_id, organisation_id=org_id, project_id=project_id)
            .filter(Equipment.deleted_at.is_(None))
            .first()
        )
        if item is None:
            raise ApiError(400, "validation_error",
                           f"equipment_id {equipment_id} was not found in this project")


def _scoped_alarm(db: Session, org_id: str, project_id: str, alarm_id: str) -> Alarm:
    alarm = (
        db.query(Alarm)
        .filter_by(id=alarm_id, organisation_id=org_id, project_id=project_id)
        .filter(Alarm.deleted_at.is_(None))
        .first()
    )
    if alarm is None:
        raise ApiError(404, "not_found", "Alarm not found")
    return alarm


@router.post("/projects/{project_id}/alarms", response_model=AlarmRead, status_code=201)
def create_alarm(project_id: str, payload: AlarmCreate,
                 ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    _validate_links(db, ctx.organisation_id, project_id,
                    payload.io_point_id, payload.equipment_id)
    alarm = Alarm(organisation_id=ctx.organisation_id, project_id=project_id,
                  created_by=ctx.user.id, name=payload.name, severity=payload.severity,
                  state="active", io_point_id=payload.io_point_id,
                  equipment_id=payload.equipment_id, condition=payload.condition,
                  threshold_value=payload.threshold_value)
    db.add(alarm)
    db.flush()
    write_audit(db, action="create", resource_type="alarm",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=alarm.id,
                details={"event": "raised", "from_state": None, "to_state": "active",
                         "severity": alarm.severity, "project_id": project_id})
    db.commit()
    db.refresh(alarm)
    return alarm


@router.get("/projects/{project_id}/alarms", response_model=Page[AlarmRead])
def list_alarms(project_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db),
                page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100),
                state: str | None = None, severity: str | None = None,
                io_point_id: str | None = None, equipment_id: str | None = None):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (db.query(Alarm)
         .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
         .filter(Alarm.deleted_at.is_(None)))
    if state:
        q = q.filter(Alarm.state == state)
    if severity:
        q = q.filter(Alarm.severity == severity)
    if io_point_id:
        q = q.filter(Alarm.io_point_id == io_point_id)
    if equipment_id:
        q = q.filter(Alarm.equipment_id == equipment_id)
    return paginate(q.order_by(Alarm.created_at), page, page_size)


@router.get("/projects/{project_id}/alarms/{alarm_id}", response_model=AlarmRead)
def get_alarm(project_id: str, alarm_id: str,
              ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    return _scoped_alarm(db, ctx.organisation_id, project_id, alarm_id)


@router.patch("/projects/{project_id}/alarms/{alarm_id}", response_model=AlarmRead)
def update_alarm(project_id: str, alarm_id: str, payload: AlarmUpdate,
                 ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    alarm = _scoped_alarm(db, ctx.organisation_id, project_id, alarm_id)
    fields = payload.model_dump(exclude_unset=True)
    _validate_links(db, ctx.organisation_id, project_id,
                    fields.get("io_point_id") if "io_point_id" in fields else None,
                    fields.get("equipment_id") if "equipment_id" in fields else None)
    changed = []
    for field, value in fields.items():
        setattr(alarm, field, value)
        changed.append(field)
    write_audit(db, action="update", resource_type="alarm",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=alarm.id, details={"fields": changed})
    db.commit()
    db.refresh(alarm)
    return alarm


@router.post("/projects/{project_id}/alarms/{alarm_id}/acknowledge", response_model=AlarmRead)
def acknowledge_alarm(project_id: str, alarm_id: str,
                      ctx: TenantContext = _ACK, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    alarm = _scoped_alarm(db, ctx.organisation_id, project_id, alarm_id)
    if alarm.state != "active":
        raise ApiError(409, "conflict",
                       f"Only an active alarm can be acknowledged (state is '{alarm.state}')")
    alarm.state = "acknowledged"
    alarm.acknowledged_by = ctx.user.id
    alarm.acknowledged_at = utcnow()
    write_audit(db, action="update", resource_type="alarm",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=alarm.id,
                details={"event": "acknowledged", "from_state": "active",
                         "to_state": "acknowledged"})
    db.commit()
    db.refresh(alarm)
    return alarm


@router.post("/projects/{project_id}/alarms/{alarm_id}/resolve", response_model=AlarmRead)
def resolve_alarm(project_id: str, alarm_id: str,
                  ctx: TenantContext = _ACK, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    alarm = _scoped_alarm(db, ctx.organisation_id, project_id, alarm_id)
    if alarm.state not in ("active", "acknowledged"):
        raise ApiError(409, "conflict",
                       f"Only an active or acknowledged alarm can be resolved "
                       f"(state is '{alarm.state}')")
    from_state = alarm.state
    alarm.state = "resolved"
    alarm.resolved_at = utcnow()
    write_audit(db, action="update", resource_type="alarm",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=alarm.id,
                details={"event": "resolved", "from_state": from_state,
                         "to_state": "resolved"})
    db.commit()
    db.refresh(alarm)
    return alarm


@router.get("/projects/{project_id}/alarms/{alarm_id}/history", response_model=Page[AlarmHistoryEntry])
def alarm_history(project_id: str, alarm_id: str,
                  ctx: TenantContext = _READ, db: Session = Depends(get_db),
                  page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100)):
    scoped_project(db, ctx.organisation_id, project_id)
    _scoped_alarm(db, ctx.organisation_id, project_id, alarm_id)
    rows = (
        db.query(AuditRecord)
        .filter_by(resource_type="alarm", resource_id=alarm_id,
                   organisation_id=ctx.organisation_id)
        .order_by(AuditRecord.created_at.desc(), AuditRecord.id.desc())
        .all()
    )
    entries = []
    for row in rows:
        details = row.details or {}
        event = details.get("event")
        if event not in ("raised", "acknowledged", "resolved"):
            continue
        entries.append(AlarmHistoryEntry(
            event=event, from_state=details.get("from_state"),
            to_state=details.get("to_state"), actor_id=row.user_id,
            created_at=row.created_at))
    return paginate_list(entries, page, page_size)


@router.delete("/projects/{project_id}/alarms/{alarm_id}", status_code=204)
def delete_alarm(project_id: str, alarm_id: str,
                 ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    scoped_project(db, ctx.organisation_id, project_id)
    alarm = _scoped_alarm(db, ctx.organisation_id, project_id, alarm_id)
    alarm.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="alarm",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=alarm.id, details={"soft_delete": True})
    db.commit()
    return None
