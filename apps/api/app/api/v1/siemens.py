"""Siemens workspace (API_SPECIFICATION §22.1, Phase 5).

OFFLINE / import-based data organisation only. **No native Siemens
ABT Site integration is claimed or built** — no endpoint here opens
a live network connection to a Siemens system, and there is no
socket / ABT / Desigo client code anywhere in this module (see
`tests/test_phase5.py::test_no_live_network_client_in_siemens_desigo`,
which AST-scans this module and `desigo.py`).

Items are linked to IO points / equipment by tag (or id) within the
same project + organisation — an unknown tag is a per-row error,
never a cross-organisation lookup. CSV import returns
`{created, skipped, errors[]}` (per-row errors, no whole-file
failure), consistent with the Phase 4 protocol import.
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
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.core.workspace_validation import (
    WORKSPACE_COLUMNS,
    coerce_workspace_row,
    item_types_for,
    validate_workspace_rows,
)
from app.models.equipment import Equipment
from app.models.io_point import IoPoint
from app.models.siemens import DesigoItem, SiemensItem
from app.schemas.siemens import (
    ImportSummary,
    ValidateRowsRequest,
    ValidateRowsResponse,
    WorkspaceItemCreate,
    WorkspaceItemRead,
    WorkspaceItemUpdate,
)

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))
_VALIDATE_ROLES = Depends(require_roles("owner", "admin", "engineer", "qa"))


def _read_csv_file(raw: bytes) -> tuple[list[dict], int]:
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


def _check_item_type(workspace: str, item_type: str | None) -> None:
    allowed = item_types_for(workspace)
    if item_type is not None and item_type not in allowed:
        raise ApiError(400, "validation_error",
                       f"item_type must be one of {', '.join(allowed)}")


def make_workspace_router(workspace: str, model, label: str, resource_type: str) -> APIRouter:
    """Build the CRUD + import/export/validate router for one
    workspace (`siemens` or `desigo`). The two workspaces are
    separate tables with an identical shape (DATABASE_SCHEMA
    §§9.4–9.5)."""
    router = APIRouter(tags=[workspace])
    collection = f"/projects/{{project_id}}/{workspace}-items"
    item_route = f"/{workspace}-items/{{item_id}}"

    @router.post(collection, response_model=WorkspaceItemRead, status_code=201)
    def create_item(project_id: str, payload: WorkspaceItemCreate,
                    ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
        scoped_project(db, ctx.organisation_id, project_id)
        _check_item_type(workspace, payload.item_type)
        _validate_links(db, ctx.organisation_id, project_id,
                        payload.io_point_id, payload.equipment_id)
        item = model(organisation_id=ctx.organisation_id, project_id=project_id,
                     created_by=ctx.user.id, source=payload.source or "manual",
                     **payload.model_dump(exclude={"source"}))
        # model_dump includes source=None handling above; keep payload as given.
        db.add(item)
        write_audit(db, action="create", resource_type=resource_type,
                    organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                    resource_id=item.id,
                    details={"reference": item.reference, "project_id": project_id})
        db.commit()
        db.refresh(item)
        return item

    @router.get(collection, response_model=Page[WorkspaceItemRead])
    def list_items(project_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db),
                   page: int = Query(default=1, ge=1), page_size: int = Query(default=20, ge=1, le=100),
                   item_type: str | None = None, io_point_id: str | None = None,
                   equipment_id: str | None = None, search: str | None = None):
        scoped_project(db, ctx.organisation_id, project_id)
        q = (db.query(model)
             .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
             .filter(model.deleted_at.is_(None)))
        if item_type:
            q = q.filter(model.item_type == item_type)
        if io_point_id:
            q = q.filter(model.io_point_id == io_point_id)
        if equipment_id:
            q = q.filter(model.equipment_id == equipment_id)
        if search:
            like = f"%{search}%"
            q = q.filter(model.reference.ilike(like) | model.title.ilike(like))
        return paginate(q.order_by(model.created_at), page, page_size)

    @router.post(f"{collection}/validate", response_model=ValidateRowsResponse)
    def validate_items(project_id: str, payload: ValidateRowsRequest,
                       ctx: TenantContext = _VALIDATE_ROLES, db: Session = Depends(get_db)):
        scoped_project(db, ctx.organisation_id, project_id)
        rows = [dict(r) for r in payload.rows]
        issues = validate_workspace_rows(db, ctx.organisation_id, project_id, workspace, rows)
        return ValidateRowsResponse(total_rows=len(rows), rows_with_issues=len(issues), issues=issues)

    @router.post(f"{collection}/import", response_model=ImportSummary)
    async def import_items(project_id: str, file: UploadFile = File(...),
                           ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
        scoped_project(db, ctx.organisation_id, project_id)
        rows, skipped = _read_csv_file(await file.read())
        issues = validate_workspace_rows(db, ctx.organisation_id, project_id, workspace,
                                         rows, row_offset=1)
        errors_by_row = {issue["row"]: issue for issue in issues}
        created = failed = 0
        errors: list[dict] = []
        for idx, row in enumerate(rows):
            file_row = idx + 2  # header is row 1
            if file_row in errors_by_row:
                failed += 1
                errors.append(errors_by_row[file_row])
                continue
            item = model(organisation_id=ctx.organisation_id, project_id=project_id,
                         created_by=ctx.user.id,
                         **coerce_workspace_row(db, ctx.organisation_id, project_id, row))
            db.add(item)
            created += 1
        write_audit(db, action="create", resource_type=resource_type,
                    organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                    details={"event": "import", "created": created, "skipped": skipped,
                             "failed": failed, "filename": file.filename, "project_id": project_id})
        db.commit()
        return ImportSummary(created=created, skipped=skipped, errors=errors)

    @router.get(f"{collection}/export")
    def export_items(project_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
        scoped_project(db, ctx.organisation_id, project_id)
        rows = (db.query(model)
                .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
                .filter(model.deleted_at.is_(None))
                .order_by(model.created_at).all())
        write_audit(db, action="export", resource_type=resource_type,
                    organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                    details={"rows": len(rows), "project_id": project_id})
        db.commit()
        return _csv_response(
            [{"reference": r.reference, "title": r.title, "item_type": r.item_type,
              "io_point_tag": "", "io_point_id": r.io_point_id,
              "equipment_tag": "", "equipment_id": r.equipment_id,
              "source": r.source} for r in rows],
            WORKSPACE_COLUMNS, f"{workspace}-items-export.csv")

    @router.get(item_route, response_model=WorkspaceItemRead)
    def get_item(item_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
        return scoped_row(db, model, ctx.organisation_id, item_id, label)

    @router.patch(item_route, response_model=WorkspaceItemRead)
    def update_item(item_id: str, payload: WorkspaceItemUpdate,
                    ctx: TenantContext = _WRITE, db: Session = Depends(get_db)):
        item = scoped_row(db, model, ctx.organisation_id, item_id, label)
        fields = payload.model_dump(exclude_unset=True)
        _check_item_type(workspace, fields.get("item_type", item.item_type)
                         if "item_type" in fields else None)
        _validate_links(db, ctx.organisation_id, item.project_id,
                        fields.get("io_point_id", item.io_point_id)
                        if "io_point_id" in fields else None,
                        fields.get("equipment_id", item.equipment_id)
                        if "equipment_id" in fields else None)
        changed = []
        for field, value in fields.items():
            setattr(item, field, value)
            changed.append(field)
        write_audit(db, action="update", resource_type=resource_type,
                    organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                    resource_id=item.id, details={"fields": changed})
        db.commit()
        db.refresh(item)
        return item

    @router.delete(item_route, status_code=204)
    def delete_item(item_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
        item = scoped_row(db, model, ctx.organisation_id, item_id, label)
        item.deleted_at = utcnow()
        write_audit(db, action="delete", resource_type=resource_type,
                    organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                    resource_id=item.id, details={"soft_delete": True})
        db.commit()
        return None

    return router


router = make_workspace_router("siemens", SiemensItem, "Siemens item", "siemens_item")
