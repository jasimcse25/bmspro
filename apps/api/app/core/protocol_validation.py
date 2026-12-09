"""BACnet / Modbus offline-mapping row validation (API §21, Phase 4).

Shared by the single-create endpoints, CSV import, and the JSON
`/validate` endpoints so all three paths enforce the same rules.
Pure data validation — no network code, no device connection.

Validation rules (DATABASE_SCHEMA §§9.2–9.3):
- BACnet: `device_instance` / `object_instance` integers >= 0;
  `object_type` in the allowlist; duplicate
  (device_instance, object_type, object_instance) within the project
  (DB rows) and within the submitted file → error.
- Modbus: `device_address` 0–247; `register_type` in
  (coil, discrete_input, holding_register, input_register);
  `register_address` >= 0; `data_type` in the allowlist; duplicate
  (device_address, register_type, register_address) within the project
  and within the file → error.
- Either protocol: a supplied `io_point_id` must resolve to an IO
  point in the same organisation + project.

`row` in an issue is the 1-based line number: for JSON `/validate`
it is the 1-based index in the submitted list (`row_offset=0`); for
CSV import the header is row 1, so callers pass `row_offset=1` and
the reported row is `index + 2`.
"""
from sqlalchemy.orm import Session

from app.models.io_point import IoPoint
from app.models.protocols import (
    BACNET_OBJECT_TYPES,
    MODBUS_DATA_TYPES,
    MODBUS_REGISTER_TYPES,
    BacnetMapping,
    ModbusMapping,
)

BACNET_COLUMNS = ["io_point_id", "device_instance", "object_type", "object_instance", "object_name"]
MODBUS_COLUMNS = ["io_point_id", "device_address", "register_type", "register_address", "data_type"]


def _coerce_int(value, field: str, errors: list[str]):
    """Parse an int from a CSV/JSON value; None/"" stays None."""
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        errors.append(f"{field} must be an integer")
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            errors.append(f"{field} must be an integer")
            return None
    errors.append(f"{field} must be an integer")
    return None


def _check_io_point(db: Session, org_id: str, project_id: str, io_point_id, errors: list[str]) -> None:
    if io_point_id in (None, ""):
        return
    point = (
        db.query(IoPoint)
        .filter_by(id=io_point_id, organisation_id=org_id, project_id=project_id)
        .filter(IoPoint.deleted_at.is_(None))
        .first()
    )
    if point is None:
        errors.append(f"io_point_id {io_point_id} was not found in this project")


def _tag_bacnet(row: dict) -> str | None:
    return row.get("object_name") or None


def _tag_modbus(row: dict) -> str | None:
    rt, ra = row.get("register_type"), row.get("register_address")
    if rt not in (None, "") and ra not in (None, ""):
        return f"{rt}:{ra}"
    return None


def validate_bacnet_rows(db: Session, org_id: str, project_id: str,
                         rows: list[dict], row_offset: int = 0,
                         exclude_id: str | None = None) -> list[dict]:
    """Validate BACnet mapping rows; returns issues [{row, tag?, errors}].

    `exclude_id` skips one existing mapping's key when checking
    duplicates against the DB (used by PATCH, where the row being
    updated legitimately matches its own key)."""
    existing = {
        (m.device_instance, m.object_type, m.object_instance)
        for m in db.query(BacnetMapping)
        .filter_by(project_id=project_id, organisation_id=org_id)
        .filter(BacnetMapping.deleted_at.is_(None))
        .filter(BacnetMapping.device_instance.is_not(None),
                BacnetMapping.object_type.is_not(None),
                BacnetMapping.object_instance.is_not(None))
        .all()
        if m.id != exclude_id
    }
    seen: set[tuple] = set()
    issues: list[dict] = []
    for idx, raw in enumerate(rows):
        row = {k: (v.strip() if isinstance(v, str) else v) for k, v in raw.items() if k}
        errors: list[str] = []
        device_instance = _coerce_int(row.get("device_instance"), "device_instance", errors)
        object_instance = _coerce_int(row.get("object_instance"), "object_instance", errors)
        object_type = row.get("object_type")
        if device_instance is not None and device_instance < 0:
            errors.append("device_instance must be >= 0")
        if object_instance is not None and object_instance < 0:
            errors.append("object_instance must be >= 0")
        if object_type not in (None, "") and object_type not in BACNET_OBJECT_TYPES:
            errors.append(f"object_type must be one of {', '.join(BACNET_OBJECT_TYPES)}")
        _check_io_point(db, org_id, project_id, row.get("io_point_id"), errors)
        key = (device_instance, object_type or None, object_instance)
        if all(v is not None for v in key):
            if key in existing:
                errors.append(
                    f"duplicate BACnet object in this project: "
                    f"device_instance={key[0]}, object_type={key[1]}, object_instance={key[2]}")
            elif key in seen:
                errors.append(
                    f"duplicate BACnet object in this file: "
                    f"device_instance={key[0]}, object_type={key[1]}, object_instance={key[2]}")
            else:
                seen.add(key)
        if errors:
            issue = {"row": idx + 1 + row_offset, "errors": errors}
            tag = _tag_bacnet(row)
            if tag:
                issue["tag"] = tag
            issues.append(issue)
    return issues


def validate_modbus_rows(db: Session, org_id: str, project_id: str,
                         rows: list[dict], row_offset: int = 0,
                         exclude_id: str | None = None) -> list[dict]:
    """Validate Modbus mapping rows; returns issues [{row, tag?, errors}].

    `exclude_id` skips one existing mapping's key when checking
    duplicates against the DB (used by PATCH)."""
    existing = {
        (m.device_address, m.register_type, m.register_address)
        for m in db.query(ModbusMapping)
        .filter_by(project_id=project_id, organisation_id=org_id)
        .filter(ModbusMapping.deleted_at.is_(None))
        .filter(ModbusMapping.device_address.is_not(None),
                ModbusMapping.register_type.is_not(None),
                ModbusMapping.register_address.is_not(None))
        .all()
        if m.id != exclude_id
    }
    seen: set[tuple] = set()
    issues: list[dict] = []
    for idx, raw in enumerate(rows):
        row = {k: (v.strip() if isinstance(v, str) else v) for k, v in raw.items() if k}
        errors: list[str] = []
        device_address = _coerce_int(row.get("device_address"), "device_address", errors)
        register_address = _coerce_int(row.get("register_address"), "register_address", errors)
        register_type = row.get("register_type")
        data_type = row.get("data_type")
        if device_address is not None and not 0 <= device_address <= 247:
            errors.append("device_address must be between 0 and 247")
        if register_address is not None and register_address < 0:
            errors.append("register_address must be >= 0")
        if register_type not in (None, "") and register_type not in MODBUS_REGISTER_TYPES:
            errors.append(f"register_type must be one of {', '.join(MODBUS_REGISTER_TYPES)}")
        if data_type not in (None, "") and data_type not in MODBUS_DATA_TYPES:
            errors.append(f"data_type must be one of {', '.join(MODBUS_DATA_TYPES)}")
        _check_io_point(db, org_id, project_id, row.get("io_point_id"), errors)
        key = (device_address, register_type or None, register_address)
        if all(v is not None for v in key):
            if key in existing:
                errors.append(
                    f"duplicate Modbus register in this project: "
                    f"device_address={key[0]}, register_type={key[1]}, register_address={key[2]}")
            elif key in seen:
                errors.append(
                    f"duplicate Modbus register in this file: "
                    f"device_address={key[0]}, register_type={key[1]}, register_address={key[2]}")
            else:
                seen.add(key)
        if errors:
            issue = {"row": idx + 1 + row_offset, "errors": errors}
            tag = _tag_modbus(row)
            if tag:
                issue["tag"] = tag
            issues.append(issue)
    return issues


def coerce_bacnet_row(row: dict) -> dict:
    """Convert a validated CSV/JSON row to typed mapping fields."""
    errors: list[str] = []
    return {
        "io_point_id": row.get("io_point_id") or None,
        "device_instance": _coerce_int(row.get("device_instance"), "device_instance", errors),
        "object_type": row.get("object_type") or None,
        "object_instance": _coerce_int(row.get("object_instance"), "object_instance", errors),
        "object_name": row.get("object_name") or None,
    }


def coerce_modbus_row(row: dict) -> dict:
    """Convert a validated CSV/JSON row to typed mapping fields."""
    errors: list[str] = []
    return {
        "io_point_id": row.get("io_point_id") or None,
        "device_address": _coerce_int(row.get("device_address"), "device_address", errors),
        "register_type": row.get("register_type") or None,
        "register_address": _coerce_int(row.get("register_address"), "register_address", errors),
        "data_type": row.get("data_type") or None,
    }
