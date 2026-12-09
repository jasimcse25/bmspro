"""IO points (API_SPECIFICATION §14).

Tenant-scoped like projects: the parent project must belong to the
active organisation or the request 404s. Roles: create/update
owner|admin|engineer, delete owner|admin, read any member. Soft-delete.
Lists use the Phase 2 pagination envelope.

Phase 2 additions (same file):
- GET /io-points/template — CSV template (header row + example row).
- POST /io-points/import — multipart CSV import; validates all rows
  first, imports the valid ones, reports per-row errors for the invalid
  ones without failing the whole file. Same tag in the same org+project
  updates in place. CSV only (openpyxl is not in requirements.txt, so
  XLSX import is NOT implemented — recorded in API_SPECIFICATION §14).
- POST /io-points/export — CSV download, active organisation's rows only.
- POST /io-points/validate — JSON list of rows; returns per-row issues.
  (JSON was chosen over a CSV upload for /validate; documented in
  API_SPECIFICATION §14.)
"""
import csv
import io
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from app.core.audit import write_audit
from app.core.database import get_db
from app.core.entitlements import check_io_point_limit
from app.core.io_validation import (
    get_refs,
    resolve_row,
    validate_rows,
)
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.controller import Controller
from app.models.equipment import Equipment
from app.models.io_point import IoPoint
from app.models.project import Project
from app.models.system import System
from app.schemas.io_point import IoPointCreate, IoPointRead, IoPointUpdate

router = APIRouter(tags=["io-points"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))
_VALIDATE_ROLES = Depends(require_roles("owner", "admin", "engineer", "qa"))

CSV_COLUMNS = [
    "tag",
    "project_id",
    "project_code",
    "controller_tag",
    "controller_id",
    "equipment_tag",
    "equipment_id",
    "system_tag",
    "signal_type",
    "engineering_unit",
    "description",
    "is_critical",
]


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _scoped_project(db: Session, org_id: str, project_id: str) -> Project:
    project = (
        db.query(Project)
        .filter_by(id=project_id, organisation_id=org_id)
        .filter(Project.deleted_at.is_(None))
        .first()
    )
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


def _scoped_point(db: Session, org_id: str, point_id: str) -> IoPoint:
    point = (
        db.query(IoPoint)
        .filter_by(id=point_id, organisation_id=org_id)
        .filter(IoPoint.deleted_at.is_(None))
        .first()
    )
    if point is None:
        raise HTTPException(status_code=404, detail="IO point not found")
    return point


# ------------------------------------------------------------------- CRUD
@router.post("/projects/{project_id}/io-points", response_model=IoPointRead, status_code=201)
def create_io_point(
    project_id: str,
    payload: IoPointCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    _scoped_project(db, ctx.organisation_id, project_id)
    # Phase 6: plan IO-point limit, enforced server-side (403 when exceeded).
    check_io_point_limit(db, ctx.organisation_id)
    if payload.tag:
        clash = (
            db.query(IoPoint)
            .filter_by(project_id=project_id, tag=payload.tag)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if clash:
            raise HTTPException(status_code=409, detail="IO point tag already exists in this project")
    data = payload.model_dump()
    unit = data.pop("unit", None)
    point = IoPoint(
        organisation_id=ctx.organisation_id,
        project_id=project_id,
        created_by=ctx.user.id,
        unit=unit or data.get("engineering_unit"),
        **data,
    )
    db.add(point)
    write_audit(db, action="create", resource_type="io_point", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=point.id, details={"name": point.name})
    db.commit()
    db.refresh(point)
    return point


@router.get("/projects/{project_id}/io-points", response_model=Page[IoPointRead])
def list_io_points_for_project(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    point_type: str | None = None,
    search: str | None = None,
):
    _scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(IoPoint)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(IoPoint.deleted_at.is_(None))
    )
    if point_type:
        q = q.filter(IoPoint.point_type == point_type)
    if search:
        q = q.filter(IoPoint.name.ilike(f"%{search}%") | IoPoint.tag.ilike(f"%{search}%"))
    return paginate(q.order_by(IoPoint.created_at), page, page_size)


@router.get("/io-points", response_model=Page[IoPointRead])
def list_io_points(
    project_id: str | None = None,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
):
    q = (
        db.query(IoPoint)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(IoPoint.deleted_at.is_(None))
    )
    if project_id:
        _scoped_project(db, ctx.organisation_id, project_id)
        q = q.filter_by(project_id=project_id)
    return paginate(q.order_by(IoPoint.created_at), page, page_size)


# ------------------------------------------- template / import / export
# NOTE: these routes are registered BEFORE /io-points/{point_id} so the
# literal segments (template/import/export/validate) are not captured
# as a point id.
@router.get("/io-points/template")
def io_template(ctx: TenantContext = _READ):
    """CSV template: header row + one example row."""
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=CSV_COLUMNS)
    writer.writeheader()
    writer.writerow(
        {
            "tag": "SAT-01",
            "project_id": "",
            "project_code": "RIVERSIDE-01",
            "controller_tag": "",
            "controller_id": "",
            "equipment_tag": "AHU-01",
            "equipment_id": "",
            "system_tag": "AHU System",
            "signal_type": "AI",
            "engineering_unit": "°C",
            "description": "Supply air temperature",
            "is_critical": "false",
        }
    )
    return StreamingResponse(
        io.BytesIO(buf.getvalue().encode("utf-8")),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="io-points-template.csv"'},
    )


class ValidateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: str | None = None
    rows: list[dict] = []


class ValidateResponse(BaseModel):
    total_rows: int
    rows_with_issues: int
    issues: list[dict]


@router.post("/io-points/validate", response_model=ValidateResponse)
def validate_io_points(
    payload: ValidateRequest,
    ctx: TenantContext = _VALIDATE_ROLES,
    db: Session = Depends(get_db),
):
    rows = [dict(r) for r in payload.rows]
    if payload.project_id:
        _scoped_project(db, ctx.organisation_id, payload.project_id)
        for row in rows:
            row.setdefault("project_id", payload.project_id)
    issues = validate_rows(db, ctx.organisation_id, rows, existing_tag_is_error=True)
    return ValidateResponse(total_rows=len(rows), rows_with_issues=len(issues), issues=issues)


class ExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: str | None = None


@router.post("/io-points/export")
def export_io_points(
    payload: ExportRequest,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
):
    q = (
        db.query(IoPoint)
        .filter_by(organisation_id=ctx.organisation_id)
        .filter(IoPoint.deleted_at.is_(None))
    )
    if payload.project_id:
        _scoped_project(db, ctx.organisation_id, payload.project_id)
        q = q.filter_by(project_id=payload.project_id)
    points = q.order_by(IoPoint.created_at).all()
    projects = {p.id: p for p in db.query(Project).filter_by(organisation_id=ctx.organisation_id).all()}
    controllers = {c.id: c for c in db.query(Controller).filter_by(organisation_id=ctx.organisation_id).all()}
    equipment = {e.id: e for e in db.query(Equipment).filter_by(organisation_id=ctx.organisation_id).all()}
    systems = {s.id: s for s in db.query(System).filter_by(organisation_id=ctx.organisation_id).all()}
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=CSV_COLUMNS)
    writer.writeheader()
    for pt in points:
        writer.writerow(
            {
                "tag": pt.tag or "",
                "project_id": pt.project_id,
                "project_code": projects.get(pt.project_id).code if projects.get(pt.project_id) else "",
                "controller_tag": (controllers.get(pt.controller_id).code or controllers.get(pt.controller_id).name)
                if pt.controller_id and controllers.get(pt.controller_id)
                else "",
                "controller_id": pt.controller_id or "",
                "equipment_tag": (equipment.get(pt.equipment_id).tag or equipment.get(pt.equipment_id).name)
                if pt.equipment_id and equipment.get(pt.equipment_id)
                else "",
                "equipment_id": pt.equipment_id or "",
                "system_tag": (systems.get(pt.system_id).code or systems.get(pt.system_id).name)
                if pt.system_id and systems.get(pt.system_id)
                else "",
                "signal_type": pt.point_type,
                "engineering_unit": pt.engineering_unit or "",
                "description": pt.description or "",
                "is_critical": "true" if pt.is_critical else "false",
            }
        )
    write_audit(db, action="export", resource_type="io_point", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, details={"rows": len(points), "project_id": payload.project_id})
    db.commit()
    return StreamingResponse(
        io.BytesIO(buf.getvalue().encode("utf-8")),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="io-points-export.csv"'},
    )


class ImportSummary(BaseModel):
    imported: int
    updated: int
    skipped: int
    failed: int
    errors: list[dict]


@router.post("/io-points/import", response_model=ImportSummary)
async def import_io_points(
    file: UploadFile = File(...),
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    raw = await file.read()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="CSV file must be UTF-8 encoded")
    reader = csv.DictReader(io.StringIO(text))
    if reader.fieldnames is None or "tag" not in [f.strip() for f in reader.fieldnames]:
        raise HTTPException(status_code=400, detail="CSV must have a header row including 'tag'")
    rows: list[dict] = []
    skipped = 0
    for raw_row in reader:
        row = {(k.strip() if k else k): (v.strip() if isinstance(v, str) else v) for k, v in raw_row.items() if k}
        if not any(v not in (None, "") for v in row.values()):
            skipped += 1
            continue
        rows.append(row)
    # Validate all rows first (row numbers are 1-based file lines;
    # header is row 1, so offset by 1). A tag that already exists in the
    # DB is NOT an error here — it means "update in place".
    issues = validate_rows(db, ctx.organisation_id, rows, existing_tag_is_error=False, row_offset=1)
    errors_by_row = {issue["row"]: issue for issue in issues}
    refs = get_refs(db, ctx.organisation_id)
    imported = updated = failed = 0
    pending_new = 0  # unflushed new points (autoflush is off)
    errors: list[dict] = []
    for idx, row in enumerate(rows):
        file_row = idx + 2  # header is row 1
        if file_row in errors_by_row:
            failed += 1
            errors.append(errors_by_row[file_row])
            continue
        try:
            resolved = resolve_row(refs, row)
        except ValueError as exc:
            failed += 1
            errors.append({"row": file_row, "tag": row.get("tag"), "errors": [str(exc)]})
            continue
        existing = resolved.pop("existing")
        project = resolved.pop("project")
        if existing is not None:
            for field in ("controller_id", "equipment_id", "system_id", "name", "tag", "point_type",
                          "signal_type", "engineering_unit", "description", "is_critical"):
                setattr(existing, field, resolved[field])
            if resolved.get("engineering_unit") is not None:
                existing.unit = resolved["engineering_unit"]
            updated += 1
        else:
            # Phase 6: plan IO-point limit applies to imports too; the
            # whole import is rejected (403, nothing committed) when the
            # new rows would exceed the plan limit.
            check_io_point_limit(db, ctx.organisation_id, additional=pending_new + 1)
            pending_new += 1
            point = IoPoint(
                organisation_id=ctx.organisation_id,
                project_id=project.id,
                created_by=ctx.user.id,
                unit=resolved.get("engineering_unit"),
                **resolved,
            )
            db.add(point)
            imported += 1
    write_audit(db, action="create", resource_type="io_point", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id,
                details={"event": "import", "imported": imported, "updated": updated,
                         "skipped": skipped, "failed": failed, "filename": file.filename})
    db.commit()
    return ImportSummary(imported=imported, updated=updated, skipped=skipped, failed=failed, errors=errors)


# ------------------------------------------------------------------- item
@router.get("/io-points/{point_id}", response_model=IoPointRead)
def get_io_point(point_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _scoped_point(db, ctx.organisation_id, point_id)


@router.patch("/io-points/{point_id}", response_model=IoPointRead)
def update_io_point(
    point_id: str,
    payload: IoPointUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    point = _scoped_point(db, ctx.organisation_id, point_id)
    data = payload.model_dump(exclude_unset=True)
    if "unit" in data and data.get("engineering_unit") is None:
        data["engineering_unit"] = data["unit"]
    for field, value in data.items():
        setattr(point, field, value)
    write_audit(db, action="update", resource_type="io_point", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=point.id, details={"fields": list(data)})
    db.commit()
    db.refresh(point)
    return point


@router.delete("/io-points/{point_id}", status_code=204)
def delete_io_point(point_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    point = _scoped_point(db, ctx.organisation_id, point_id)
    point.deleted_at = _utcnow()
    write_audit(db, action="delete", resource_type="io_point", organisation_id=ctx.organisation_id,
                user_id=ctx.user.id, resource_id=point.id, details={"soft_delete": True})
    db.commit()
    return None
