"""BACnet and Modbus offline tools (API_SPECIFICATION §21, Phase 4).

OFFLINE import/export/validation of mapping files only. **No endpoint
in this module opens a live network connection to a device** — there
are no socket/bacpypes/pymodbus imports anywhere in this codebase
(see `tests/test_protocols.py::test_no_live_network_client_in_protocols`).

CSV columns mirror the schema fields:
- BACnet: `io_point_id, device_instance, object_type, object_instance, object_name`
- Modbus: `io_point_id, device_address, register_type, register_address, data_type`

Import (multipart CSV) returns `{created, skipped, errors[]}` —
invalid rows are reported per row without failing the whole file.
Export is a CSV GET. Validate (JSON `{rows: [...]}`) returns
`{total_rows, rows_with_issues, issues: [{row, tag?, errors: [...]}]}`.
A duplicate key against existing DB rows (or within the file) is an
error in import/validate; a duplicate on single-create returns 409.
"""
import csv
import io

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.protocol_validation import (
    BACNET_COLUMNS,
    MODBUS_COLUMNS,
    coerce_bacnet_row,
    coerce_modbus_row,
    validate_bacnet_rows,
    validate_modbus_rows,
)
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.protocols import BacnetMapping, ModbusMapping
from app.schemas.protocols import (
    BacnetMappingCreate,
    BacnetMappingRead,
    BacnetMappingUpdate,
    ImportSummary,
    ModbusMappingCreate,
    ModbusMappingRead,
    ModbusMappingUpdate,
    ValidateRowsRequest,
    ValidateRowsResponse,
)

router = APIRouter(tags=["protocols"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))
_VALIDATE_ROLES = Depends(require_roles("owner", "admin", "engineer", "qa"))


# ------------------------------------------------------------------ helpers
def _read_csv_file(raw: bytes) -> tuple[list[dict], int]:
    """Decode a multipart CSV; returns (rows, skipped_blank_rows)."""
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="CSV file must be UTF-8 encoded")
    reader = csv.DictReader(io.StringIO(text))
    if reader.fieldnames is None:
        raise HTTPException(status_code=400, detail="CSV must have a header row")
    rows: list[dict] = []
    skipped = 0
    for raw_row in reader:
        row = {(k.strip() if k else k): (v.strip() if isinstance(v, str) else v)
               for k, v in raw_row.items() if k}
        if not any(v not in (None, "") for v in row.values()):
            skipped += 1
            continue
        rows.append(row)
    return rows, skipped


def _csv_response(rows: list[dict], fieldnames: list[str], filename: str) -> StreamingResponse:
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=fieldnames)
    writer.writeheader()
    for row in rows:
        writer.writerow({col: ("" if row.get(col) is None else row[col]) for col in fieldnames})
    return StreamingResponse(
        io.BytesIO(buf.getvalue().encode("utf-8")),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _bacnet_key_exists(db: Session, project_id: str, device_instance, object_type,
                       object_instance, exclude_id: str | None = None) -> bool:
    if device_instance is None or object_type is None or object_instance is None:
        return False
    q = (
        db.query(BacnetMapping)
        .filter_by(project_id=project_id, device_instance=device_instance,
                   object_type=object_type, object_instance=object_instance)
        .filter(BacnetMapping.deleted_at.is_(None))
    )
    if exclude_id:
        q = q.filter(BacnetMapping.id != exclude_id)
    return q.first() is not None


def _modbus_key_exists(db: Session, project_id: str, device_address, register_type,
                       register_address, exclude_id: str | None = None) -> bool:
    if device_address is None or register_type is None or register_address is None:
        return False
    q = (
        db.query(ModbusMapping)
        .filter_by(project_id=project_id, device_address=device_address,
                   register_type=register_type, register_address=register_address)
        .filter(ModbusMapping.deleted_at.is_(None))
    )
    if exclude_id:
        q = q.filter(ModbusMapping.id != exclude_id)
    return q.first() is not None


def _check_duplicate_bacnet(db: Session, project_id: str, data: dict, exclude_id: str | None = None) -> None:
    if _bacnet_key_exists(db, project_id, data.get("device_instance"), data.get("object_type"),
                          data.get("object_instance"), exclude_id):
        raise ApiError(409, "conflict",
                       "A BACnet mapping with this device_instance/object_type/object_instance "
                       "already exists in this project")


def _check_duplicate_modbus(db: Session, project_id: str, data: dict, exclude_id: str | None = None) -> None:
    if _modbus_key_exists(db, project_id, data.get("device_address"), data.get("register_type"),
                          data.get("register_address"), exclude_id):
        raise ApiError(409, "conflict",
                       "A Modbus mapping with this device_address/register_type/register_address "
                       "already exists in this project")


# -------------------------------------------------------------------- BACnet
@router.post("/projects/{project_id}/bacnet-mappings", response_model=BacnetMappingRead, status_code=201)
def create_bacnet_mapping(
    project_id: str,
    payload: BacnetMappingCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    data = payload.model_dump()
    _check_duplicate_bacnet(db, project_id, data)
    issues = validate_bacnet_rows(db, ctx.organisation_id, project_id, [data])
    if issues:
        raise ApiError(400, "validation_error", "; ".join(issues[0]["errors"]),
                       details={"issues": issues})
    mapping = BacnetMapping(organisation_id=ctx.organisation_id, project_id=project_id,
                            created_by=ctx.user.id, **data)
    db.add(mapping)
    write_audit(db, action="create", resource_type="bacnet_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=mapping.id, details={"project_id": project_id})
    db.commit()
    db.refresh(mapping)
    return mapping


@router.get("/projects/{project_id}/bacnet-mappings", response_model=Page[BacnetMappingRead])
def list_bacnet_mappings(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    io_point_id: str | None = None,
    object_type: str | None = None,
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(BacnetMapping)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(BacnetMapping.deleted_at.is_(None))
    )
    if io_point_id:
        q = q.filter(BacnetMapping.io_point_id == io_point_id)
    if object_type:
        q = q.filter(BacnetMapping.object_type == object_type)
    if search:
        q = q.filter(BacnetMapping.object_name.ilike(f"%{search}%"))
    return paginate(q.order_by(BacnetMapping.created_at), page, page_size)


@router.post("/projects/{project_id}/bacnet-mappings/validate", response_model=ValidateRowsResponse)
def validate_bacnet(
    project_id: str,
    payload: ValidateRowsRequest,
    ctx: TenantContext = _VALIDATE_ROLES,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    rows = [dict(r) for r in payload.rows]
    issues = validate_bacnet_rows(db, ctx.organisation_id, project_id, rows)
    return ValidateRowsResponse(total_rows=len(rows), rows_with_issues=len(issues), issues=issues)


@router.post("/projects/{project_id}/bacnet-mappings/import", response_model=ImportSummary)
async def import_bacnet_mappings(
    project_id: str,
    file: UploadFile = File(...),
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    rows, skipped = _read_csv_file(await file.read())
    issues = validate_bacnet_rows(db, ctx.organisation_id, project_id, rows, row_offset=1)
    errors_by_row = {issue["row"]: issue for issue in issues}
    created = failed = 0
    errors: list[dict] = []
    for idx, row in enumerate(rows):
        file_row = idx + 2  # header is row 1
        if file_row in errors_by_row:
            failed += 1
            errors.append(errors_by_row[file_row])
            continue
        mapping = BacnetMapping(
            organisation_id=ctx.organisation_id, project_id=project_id,
            created_by=ctx.user.id, source_file_storage_key=file.filename,
            **coerce_bacnet_row(row))
        db.add(mapping)
        created += 1
    write_audit(db, action="create", resource_type="bacnet_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                details={"event": "import", "created": created, "skipped": skipped,
                         "failed": failed, "filename": file.filename, "project_id": project_id})
    db.commit()
    return ImportSummary(created=created, skipped=skipped, errors=errors)


@router.get("/projects/{project_id}/bacnet-mappings/export")
def export_bacnet_mappings(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    rows = (
        db.query(BacnetMapping)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(BacnetMapping.deleted_at.is_(None))
        .order_by(BacnetMapping.created_at)
        .all()
    )
    write_audit(db, action="export", resource_type="bacnet_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                details={"rows": len(rows), "project_id": project_id})
    db.commit()
    return _csv_response(
        [{"io_point_id": r.io_point_id, "device_instance": r.device_instance,
          "object_type": r.object_type, "object_instance": r.object_instance,
          "object_name": r.object_name} for r in rows],
        BACNET_COLUMNS, "bacnet-mappings-export.csv")


@router.get("/bacnet-mappings/{mapping_id}", response_model=BacnetMappingRead)
def get_bacnet_mapping(mapping_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return scoped_row(db, BacnetMapping, ctx.organisation_id, mapping_id, "BACnet mapping")


@router.patch("/bacnet-mappings/{mapping_id}", response_model=BacnetMappingRead)
def update_bacnet_mapping(
    mapping_id: str,
    payload: BacnetMappingUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    mapping = scoped_row(db, BacnetMapping, ctx.organisation_id, mapping_id, "BACnet mapping")
    fields = payload.model_dump(exclude_unset=True)
    merged = {**{c: getattr(mapping, c) for c in
                 ("io_point_id", "device_instance", "object_type", "object_instance", "object_name")},
              **fields}
    _check_duplicate_bacnet(db, mapping.project_id, merged, exclude_id=mapping.id)
    issues = validate_bacnet_rows(db, ctx.organisation_id, mapping.project_id, [merged],
                                 exclude_id=mapping.id)
    if issues:
        raise ApiError(400, "validation_error", "; ".join(issues[0]["errors"]),
                       details={"issues": issues})
    changed = []
    for field, value in fields.items():
        setattr(mapping, field, value)
        changed.append(field)
    write_audit(db, action="update", resource_type="bacnet_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=mapping.id, details={"fields": changed})
    db.commit()
    db.refresh(mapping)
    return mapping


@router.delete("/bacnet-mappings/{mapping_id}", status_code=204)
def delete_bacnet_mapping(mapping_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    mapping = scoped_row(db, BacnetMapping, ctx.organisation_id, mapping_id, "BACnet mapping")
    mapping.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="bacnet_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=mapping.id, details={"soft_delete": True})
    db.commit()
    return None


# -------------------------------------------------------------------- Modbus
@router.post("/projects/{project_id}/modbus-mappings", response_model=ModbusMappingRead, status_code=201)
def create_modbus_mapping(
    project_id: str,
    payload: ModbusMappingCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    data = payload.model_dump()
    _check_duplicate_modbus(db, project_id, data)
    issues = validate_modbus_rows(db, ctx.organisation_id, project_id, [data])
    if issues:
        raise ApiError(400, "validation_error", "; ".join(issues[0]["errors"]),
                       details={"issues": issues})
    mapping = ModbusMapping(organisation_id=ctx.organisation_id, project_id=project_id,
                            created_by=ctx.user.id, **data)
    db.add(mapping)
    write_audit(db, action="create", resource_type="modbus_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=mapping.id, details={"project_id": project_id})
    db.commit()
    db.refresh(mapping)
    return mapping


@router.get("/projects/{project_id}/modbus-mappings", response_model=Page[ModbusMappingRead])
def list_modbus_mappings(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    io_point_id: str | None = None,
    register_type: str | None = None,
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(ModbusMapping)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(ModbusMapping.deleted_at.is_(None))
    )
    if io_point_id:
        q = q.filter(ModbusMapping.io_point_id == io_point_id)
    if register_type:
        q = q.filter(ModbusMapping.register_type == register_type)
    if search:
        q = q.filter(ModbusMapping.data_type.ilike(f"%{search}%"))
    return paginate(q.order_by(ModbusMapping.created_at), page, page_size)


@router.post("/projects/{project_id}/modbus-mappings/validate", response_model=ValidateRowsResponse)
def validate_modbus(
    project_id: str,
    payload: ValidateRowsRequest,
    ctx: TenantContext = _VALIDATE_ROLES,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    rows = [dict(r) for r in payload.rows]
    issues = validate_modbus_rows(db, ctx.organisation_id, project_id, rows)
    return ValidateRowsResponse(total_rows=len(rows), rows_with_issues=len(issues), issues=issues)


@router.post("/projects/{project_id}/modbus-mappings/import", response_model=ImportSummary)
async def import_modbus_mappings(
    project_id: str,
    file: UploadFile = File(...),
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    rows, skipped = _read_csv_file(await file.read())
    issues = validate_modbus_rows(db, ctx.organisation_id, project_id, rows, row_offset=1)
    errors_by_row = {issue["row"]: issue for issue in issues}
    created = failed = 0
    errors: list[dict] = []
    for idx, row in enumerate(rows):
        file_row = idx + 2  # header is row 1
        if file_row in errors_by_row:
            failed += 1
            errors.append(errors_by_row[file_row])
            continue
        mapping = ModbusMapping(
            organisation_id=ctx.organisation_id, project_id=project_id,
            created_by=ctx.user.id, source_file_storage_key=file.filename,
            **coerce_modbus_row(row))
        db.add(mapping)
        created += 1
    write_audit(db, action="create", resource_type="modbus_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                details={"event": "import", "created": created, "skipped": skipped,
                         "failed": failed, "filename": file.filename, "project_id": project_id})
    db.commit()
    return ImportSummary(created=created, skipped=skipped, errors=errors)


@router.get("/projects/{project_id}/modbus-mappings/export")
def export_modbus_mappings(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    rows = (
        db.query(ModbusMapping)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(ModbusMapping.deleted_at.is_(None))
        .order_by(ModbusMapping.created_at)
        .all()
    )
    write_audit(db, action="export", resource_type="modbus_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                details={"rows": len(rows), "project_id": project_id})
    db.commit()
    return _csv_response(
        [{"io_point_id": r.io_point_id, "device_address": r.device_address,
          "register_type": r.register_type, "register_address": r.register_address,
          "data_type": r.data_type} for r in rows],
        MODBUS_COLUMNS, "modbus-mappings-export.csv")


@router.get("/modbus-mappings/{mapping_id}", response_model=ModbusMappingRead)
def get_modbus_mapping(mapping_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return scoped_row(db, ModbusMapping, ctx.organisation_id, mapping_id, "Modbus mapping")


@router.patch("/modbus-mappings/{mapping_id}", response_model=ModbusMappingRead)
def update_modbus_mapping(
    mapping_id: str,
    payload: ModbusMappingUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    mapping = scoped_row(db, ModbusMapping, ctx.organisation_id, mapping_id, "Modbus mapping")
    fields = payload.model_dump(exclude_unset=True)
    merged = {**{c: getattr(mapping, c) for c in
                 ("io_point_id", "device_address", "register_type", "register_address", "data_type")},
              **fields}
    _check_duplicate_modbus(db, mapping.project_id, merged, exclude_id=mapping.id)
    issues = validate_modbus_rows(db, ctx.organisation_id, mapping.project_id, [merged],
                                 exclude_id=mapping.id)
    if issues:
        raise ApiError(400, "validation_error", "; ".join(issues[0]["errors"]),
                       details={"issues": issues})
    changed = []
    for field, value in fields.items():
        setattr(mapping, field, value)
        changed.append(field)
    write_audit(db, action="update", resource_type="modbus_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=mapping.id, details={"fields": changed})
    db.commit()
    db.refresh(mapping)
    return mapping


@router.delete("/modbus-mappings/{mapping_id}", status_code=204)
def delete_modbus_mapping(mapping_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    mapping = scoped_row(db, ModbusMapping, ctx.organisation_id, mapping_id, "Modbus mapping")
    mapping.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="modbus_mapping",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=mapping.id, details={"soft_delete": True})
    db.commit()
    return None
