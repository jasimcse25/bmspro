"""Siemens / Desigo workspace row validation (API §22, Phase 5).

Shared by the single-create endpoints, CSV import, and the JSON
`/validate` endpoints so all three paths enforce the same rules.
Pure data validation — no network code, no device connection.
OFFLINE / import-based only: items are linked to IO points and
equipment by **tag within the same project + organisation**; an
unknown tag is a per-row error, never a cross-organisation lookup.

CSV columns: `reference, title, item_type, io_point_tag,
io_point_id, equipment_tag, equipment_id, source`. Either the tag
or the id may identify the IO point / equipment; the tag wins when
both are given. `reference` is required; `item_type` must be in the
workspace allowlist. `row` in an issue is the 1-based line number:
for JSON `/validate` it is the 1-based index in the submitted list
(`row_offset=0`); for CSV import the header is row 1, so callers
pass `row_offset=1` and the reported row is `index + 2`.
"""
from sqlalchemy.orm import Session

from app.models.equipment import Equipment
from app.models.io_point import IoPoint
from app.models.siemens import DESIGO_ITEM_TYPES, SIEMENS_ITEM_TYPES

WORKSPACE_COLUMNS = ["reference", "title", "item_type", "io_point_tag", "io_point_id",
                     "equipment_tag", "equipment_id", "source"]


def item_types_for(workspace: str) -> tuple[str, ...]:
    return SIEMENS_ITEM_TYPES if workspace == "siemens" else DESIGO_ITEM_TYPES


def _resolve_io_point(db: Session, org_id: str, project_id: str, row: dict, errors: list[str]):
    tag = row.get("io_point_tag")
    point_id = row.get("io_point_id")
    if tag not in (None, ""):
        point = (
            db.query(IoPoint)
            .filter_by(tag=tag, organisation_id=org_id, project_id=project_id)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if point is None:
            errors.append(f"io_point_tag '{tag}' was not found in this project")
            return None
        return point.id
    if point_id not in (None, ""):
        point = (
            db.query(IoPoint)
            .filter_by(id=point_id, organisation_id=org_id, project_id=project_id)
            .filter(IoPoint.deleted_at.is_(None))
            .first()
        )
        if point is None:
            errors.append(f"io_point_id {point_id} was not found in this project")
            return None
        return point.id
    return None


def _resolve_equipment(db: Session, org_id: str, project_id: str, row: dict, errors: list[str]):
    tag = row.get("equipment_tag")
    equipment_id = row.get("equipment_id")
    if tag not in (None, ""):
        item = (
            db.query(Equipment)
            .filter_by(tag=tag, organisation_id=org_id, project_id=project_id)
            .filter(Equipment.deleted_at.is_(None))
            .first()
        )
        if item is None:
            errors.append(f"equipment_tag '{tag}' was not found in this project")
            return None
        return item.id
    if equipment_id not in (None, ""):
        item = (
            db.query(Equipment)
            .filter_by(id=equipment_id, organisation_id=org_id, project_id=project_id)
            .filter(Equipment.deleted_at.is_(None))
            .first()
        )
        if item is None:
            errors.append(f"equipment_id {equipment_id} was not found in this project")
            return None
        return item.id
    return None


def validate_workspace_rows(db: Session, org_id: str, project_id: str, workspace: str,
                            rows: list[dict], row_offset: int = 0) -> list[dict]:
    """Validate workspace rows; returns issues [{row, tag?, errors}]."""
    allowed = item_types_for(workspace)
    issues: list[dict] = []
    for idx, raw in enumerate(rows):
        row = {k: (v.strip() if isinstance(v, str) else v) for k, v in raw.items() if k}
        errors: list[str] = []
        if not row.get("reference"):
            errors.append("reference is required")
        item_type = row.get("item_type")
        if item_type not in (None, "") and item_type not in allowed:
            errors.append(f"item_type must be one of {', '.join(allowed)}")
        _resolve_io_point(db, org_id, project_id, row, errors)
        _resolve_equipment(db, org_id, project_id, row, errors)
        if errors:
            issue = {"row": idx + 1 + row_offset, "errors": errors}
            if row.get("reference"):
                issue["tag"] = row["reference"]
            issues.append(issue)
    return issues


def coerce_workspace_row(db: Session, org_id: str, project_id: str, row: dict) -> dict:
    """Convert a validated row to typed item fields (tag → id)."""
    errors: list[str] = []
    return {
        "reference": row.get("reference"),
        "title": row.get("title") or None,
        "item_type": row.get("item_type") or None,
        "io_point_id": _resolve_io_point(db, org_id, project_id, row, errors),
        "equipment_id": _resolve_equipment(db, org_id, project_id, row, errors),
        "source": row.get("source") or "imported file",
        "payload": {},
    }
