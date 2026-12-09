"""HLC records (API_SPECIFICATION §18, Phase 3).

"HLC" is a high-level check/logic record linked to a control sequence
and to IO points (via the `hlc_io_points` link table). The exact
expansion of "HLC" is STILL unconfirmed by Md — this module uses the
schema's wording and nothing else (see IMPLEMENTATION_STATUS.md,
Phase 3 handover note).

Nested under /projects/{project_id}/hlc for collections; item routes
are /hlc/{id}. Tenant-scoped like projects. Roles: create/update
owner|admin|engineer (qa may PATCH status/result), delete owner|admin,
read any member. Soft-delete. Lists use the Phase 2 pagination envelope.
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.control_sequence import ControlSequence
from app.models.hlc import HlcIoPoint, HlcRecord
from app.models.io_point import IoPoint
from app.schemas.hlc import HlcCreate, HlcRead, HlcUpdate

router = APIRouter(tags=["hlc"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_QA_WRITE = Depends(require_roles("owner", "admin", "engineer", "qa"))
_DELETE = Depends(require_roles("owner", "admin"))


def _io_point_ids(db: Session, hlc_id: str) -> list[str]:
    rows = db.query(HlcIoPoint.io_point_id).filter_by(hlc_record_id=hlc_id).all()
    return [r[0] for r in rows]


def _to_read(db: Session, record: HlcRecord) -> dict:
    data = HlcRead.model_validate(record).model_dump()
    data["io_point_ids"] = _io_point_ids(db, record.id)
    return data


def _scoped_hlc(db: Session, org_id: str, hlc_id: str) -> HlcRecord:
    return scoped_row(db, HlcRecord, org_id, hlc_id, "HLC record")


def _check_reference_unique(db: Session, project_id: str, reference: str) -> None:
    existing = (
        db.query(HlcRecord)
        .filter_by(project_id=project_id, reference=reference)
        .filter(HlcRecord.deleted_at.is_(None))
        .first()
    )
    if existing is not None:
        raise ApiError(409, "conflict", f"Reference '{reference}' already exists in this project")


def _validate_links(db: Session, org_id: str, project_id: str,
                    control_sequence_id: str | None, io_point_ids: list[str]) -> None:
    if control_sequence_id:
        sequence = (
            db.query(ControlSequence)
            .filter_by(id=control_sequence_id, organisation_id=org_id, project_id=project_id)
            .filter(ControlSequence.deleted_at.is_(None))
            .first()
        )
        if sequence is None:
            raise ApiError(404, "not_found", "Control sequence not found in this project")
    for io_point_id in io_point_ids:
        point = (
            db.query(IoPoint)
            .filter_by(id=io_point_id, organisation_id=org_id, project_id=project_id)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if point is None:
            raise ApiError(400, "validation_error",
                           f"IO point {io_point_id} was not found in this project")


def _set_io_points(db: Session, hlc_id: str, io_point_ids: list[str]) -> None:
    db.query(HlcIoPoint).filter_by(hlc_record_id=hlc_id).delete()
    for io_point_id in dict.fromkeys(io_point_ids):  # de-duplicate, keep order
        db.add(HlcIoPoint(hlc_record_id=hlc_id, io_point_id=io_point_id))


@router.post("/projects/{project_id}/hlc", response_model=HlcRead, status_code=201)
def create_hlc(
    project_id: str,
    payload: HlcCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    _check_reference_unique(db, project_id, payload.reference)
    _validate_links(db, ctx.organisation_id, project_id,
                    payload.control_sequence_id, payload.io_point_ids)
    record = HlcRecord(
        organisation_id=ctx.organisation_id, project_id=project_id, created_by=ctx.user.id,
        reference=payload.reference, title=payload.title, description=payload.description,
        check_type=payload.check_type, control_sequence_id=payload.control_sequence_id,
        status="open",
    )
    db.add(record)
    db.flush()
    _set_io_points(db, record.id, payload.io_point_ids)
    write_audit(db, action="create", resource_type="hlc_record",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=record.id,
                details={"reference": record.reference, "project_id": project_id,
                         "io_point_ids": payload.io_point_ids})
    db.commit()
    db.refresh(record)
    return _to_read(db, record)


@router.get("/projects/{project_id}/hlc", response_model=Page[HlcRead])
def list_hlc(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    status: str | None = None,
    check_type: str | None = None,
    control_sequence_id: str | None = None,
    search: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(HlcRecord)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(HlcRecord.deleted_at.is_(None))
    )
    if status:
        q = q.filter(HlcRecord.status == status)
    if check_type:
        q = q.filter(HlcRecord.check_type == check_type)
    if control_sequence_id:
        q = q.filter(HlcRecord.control_sequence_id == control_sequence_id)
    if search:
        like = f"%{search}%"
        q = q.filter(
            HlcRecord.reference.ilike(like) | HlcRecord.title.ilike(like)
            | HlcRecord.description.ilike(like)
        )
    page_out = paginate(q.order_by(HlcRecord.reference, HlcRecord.created_at), page, page_size)
    page_out["items"] = [_to_read(db, r) for r in page_out["items"]]
    return page_out


@router.get("/hlc/{hlc_id}", response_model=HlcRead)
def get_hlc(hlc_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _to_read(db, _scoped_hlc(db, ctx.organisation_id, hlc_id))


@router.patch("/hlc/{hlc_id}", response_model=HlcRead)
def update_hlc(
    hlc_id: str,
    payload: HlcUpdate,
    ctx: TenantContext = _QA_WRITE,
    db: Session = Depends(get_db),
):
    record = _scoped_hlc(db, ctx.organisation_id, hlc_id)
    fields = payload.model_dump(exclude_unset=True)
    if ctx.role == "qa":
        # qa may update status/result (and description) only.
        disallowed = set(fields) - {"status", "result", "description"}
        if disallowed:
            raise ApiError(403, "forbidden",
                           f"Role 'qa' may only update status/result/description, not {sorted(disallowed)}")
    io_point_ids = fields.pop("io_point_ids", None)
    control_sequence_id = fields.get("control_sequence_id", record.control_sequence_id)
    if io_point_ids is not None or "control_sequence_id" in fields:
        _validate_links(db, ctx.organisation_id, record.project_id,
                        control_sequence_id, io_point_ids or [])
    # Apply the scalar fields (io_point_ids is a link-table relation, not
    # a column — it is handled separately below, not via apply_update).
    changed = []
    for field, value in fields.items():
        setattr(record, field, value)
        changed.append(field)
    if io_point_ids is not None:
        _set_io_points(db, record.id, io_point_ids)
        changed.append("io_point_ids")
    write_audit(db, action="update", resource_type="hlc_record",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=record.id, details={"fields": changed})
    db.commit()
    db.refresh(record)
    return _to_read(db, record)


@router.delete("/hlc/{hlc_id}", status_code=204)
def delete_hlc(hlc_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    record = _scoped_hlc(db, ctx.organisation_id, hlc_id)
    record.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="hlc_record",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=record.id, details={"soft_delete": True})
    db.commit()
    return None
