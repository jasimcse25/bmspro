"""IO point-list validation (Phase 2, roadmap §4).

Shared by POST /io-points/validate and POST /io-points/import. CSV
columns (API_SPECIFICATION §14): tag, project_id or project_code,
controller_tag or controller_id, equipment_tag or equipment_id,
system_tag, signal_type, engineering_unit, description, is_critical.

Validation rules:
- tag is required; signal_type is required and must be in SIGNAL_TYPES.
- engineering_unit, when given, must be in ENGINEERING_UNITS.
- is_critical, when given, must parse as a boolean (true/false/1/0/
  yes/no, case-insensitive).
- project must resolve (project_id, else project_code) within the active
  organisation; unknown project is an error.
- controller/equipment/system references, when given, must resolve within
  the same organisation (and project, where applicable); unknown refs are
  errors. Tags resolve by code, then tag, then name.
- duplicate tags: within the file (same project) and against existing
  non-deleted DB rows in the organisation. For /validate both are
  reported as issues; for /import a within-file duplicate is an error
  row, while a tag that already exists in the DB means "update in place"
  (not an error).

`row` in every issue is the 1-based line number in the CSV file
(header is row 1). For JSON input to /validate, `row` is the 1-based
index of the row in the submitted list.
"""
from sqlalchemy.orm import Session

from app.models.controller import Controller
from app.models.equipment import Equipment
from app.models.io_point import IoPoint
from app.models.project import Project
from app.models.system import System

# Phase 2 import/validate allowlist. Note: MSI/MSO are accepted here
# (multi-state input/output); the single-point API (schemas/io_point.py)
# also accepts the Phase 0 free-form values. MV is NOT in this list —
# use MSI/MSO for multi-state points in imports.
SIGNAL_TYPES = ("AI", "AO", "DI", "DO", "AV", "BV", "MSI", "MSO")

ENGINEERING_UNITS = (
    "%",
    "°C",
    "°F",
    "Pa",
    "kPa",
    "bar",
    "m3/h",
    "l/s",
    "ppm",
    "V",
    "A",
    "kW",
    "W",
    "kWh",
    "m",
    "mm",
    "Hz",
    "rpm",
    "lux",
    "dB",
    "m/s",
    "kg",
    "—",  # unitless
    "",
)

_BOOL_VALUES = {"true": True, "false": False, "1": True, "0": False, "yes": True, "no": False}


def parse_bool(value, field: str) -> tuple[bool | None, str | None]:
    """Parse an is_critical-style value; returns (value, error-or-None)."""
    if value is None or (isinstance(value, str) and value.strip() == ""):
        return None, None
    if isinstance(value, bool):
        return value, None
    key = str(value).strip().lower()
    if key in _BOOL_VALUES:
        return _BOOL_VALUES[key], None
    return None, f"invalid {field} value '{value}' (expected true/false/1/0/yes/no)"


def _clean(value):
    if value is None:
        return None
    if isinstance(value, str):
        value = value.strip()
        return value or None
    return value


class _Refs:
    """Per-organisation reference lookups, loaded once per validation."""

    def __init__(self, db: Session, org_id: str):
        self.db = db
        self.org_id = org_id
        self.projects = db.query(Project).filter_by(organisation_id=org_id).filter(Project.deleted_at.is_(None)).all()
        self.by_project_id = {p.id: p for p in self.projects}
        self.by_project_code = {p.code: p for p in self.projects if p.code}
        self.controllers = (
            db.query(Controller).filter_by(organisation_id=org_id).filter(Controller.deleted_at.is_(None)).all()
        )
        self.equipment = (
            db.query(Equipment).filter_by(organisation_id=org_id).filter(Equipment.deleted_at.is_(None)).all()
        )
        self.systems = db.query(System).filter_by(organisation_id=org_id).filter(System.deleted_at.is_(None)).all()
        # Existing IO tags per project: {(project_id, tag): point}
        self.existing_tags: dict[tuple[str, str], IoPoint] = {}
        for pt in db.query(IoPoint).filter_by(organisation_id=org_id).filter(IoPoint.deleted_at.is_(None)).all():
            if pt.tag:
                self.existing_tags[(pt.project_id, pt.tag)] = pt

    def resolve_project(self, row: dict) -> tuple[Project | None, str | None]:
        pid = _clean(row.get("project_id"))
        if pid:
            project = self.by_project_id.get(str(pid))
            return project, None if project else f"unknown project_id '{pid}'"
        code = _clean(row.get("project_code"))
        if code:
            project = self.by_project_code.get(code)
            return project, None if project else f"unknown project_code '{code}'"
        return None, "project_id or project_code is required"

    def _by_tag_or_id(self, rows, row, id_key: str, tag_key: str, label: str):
        ident = _clean(row.get(id_key))
        if ident:
            for r in rows:
                if r.id == str(ident):
                    return r, None
            return None, f"unknown {label} id '{ident}'"
        tag = _clean(row.get(tag_key))
        if tag:
            for r in rows:
                if getattr(r, "code", None) == tag or getattr(r, "tag", None) == tag or r.name == tag:
                    return r, None
            return None, f"unknown {label} '{tag}'"
        return None, None

    def resolve_controller(self, row: dict, project_id: str | None):
        ctrl, err = self._by_tag_or_id(self.controllers, row, "controller_id", "controller_tag", "controller")
        if err or ctrl is None:
            return ctrl, err
        if project_id and ctrl.project_id != project_id:
            return None, "controller belongs to a different project"
        return ctrl, None

    def resolve_equipment(self, row: dict, project_id: str | None):
        eq, err = self._by_tag_or_id(self.equipment, row, "equipment_id", "equipment_tag", "equipment")
        if err or eq is None:
            return eq, err
        if project_id and eq.project_id != project_id:
            return None, "equipment belongs to a different project"
        return eq, None

    def resolve_system(self, row: dict, project_id: str | None):
        tag = _clean(row.get("system_tag"))
        if not tag:
            return None, None
        for s in self.systems:
            if s.code == tag or s.name == tag:
                if project_id and s.project_id != project_id:
                    return None, "system belongs to a different project"
                return s, None
        return None, f"unknown system '{tag}'"


def validate_rows(
    db: Session,
    org_id: str,
    rows: list[dict],
    *,
    existing_tag_is_error: bool = True,
    row_offset: int = 0,
) -> list[dict]:
    """Validate rows; returns [{row, tag, errors: [...]}] for rows with
    issues. `row` is 1-based within the submitted list, plus `row_offset`
    (pass 1 for CSV input so the header counts as row 1)."""
    refs = _Refs(db, org_id)
    issues: list[dict] = []
    seen_tags: set[tuple[str, str]] = set()
    for idx, raw in enumerate(rows):
        row = raw if isinstance(raw, dict) else {}
        errors: list[str] = []
        tag = _clean(row.get("tag"))
        if not tag:
            errors.append("tag is required")
        signal_type = _clean(row.get("signal_type")) or _clean(row.get("point_type"))
        if not signal_type:
            errors.append("signal_type is required")
        elif signal_type not in SIGNAL_TYPES:
            errors.append(f"invalid signal_type '{signal_type}' (allowed: {', '.join(SIGNAL_TYPES)})")
        unit = _clean(row.get("engineering_unit"))
        if unit is not None and unit not in ENGINEERING_UNITS:
            errors.append(f"invalid engineering_unit '{unit}'")
        _, bool_err = parse_bool(row.get("is_critical"), "is_critical")
        if bool_err:
            errors.append(bool_err)
        project, proj_err = refs.resolve_project(row)
        if proj_err:
            errors.append(proj_err)
        project_id = project.id if project else None
        _, err = refs.resolve_controller(row, project_id)
        if err:
            errors.append(err)
        _, err = refs.resolve_equipment(row, project_id)
        if err:
            errors.append(err)
        _, err = refs.resolve_system(row, project_id)
        if err:
            errors.append(err)
        if tag and project_id:
            key = (project_id, tag)
            if key in seen_tags:
                errors.append(f"duplicate tag '{tag}' within the file")
            else:
                seen_tags.add(key)
            if key in refs.existing_tags and existing_tag_is_error:
                errors.append(f"duplicate tag '{tag}' already exists in this project")
        if errors:
            issues.append({"row": idx + 1 + row_offset, "tag": tag, "errors": errors})
    return issues


def get_refs(db: Session, org_id: str) -> _Refs:
    """Load the per-organisation reference lookups once (for imports)."""
    return _Refs(db, org_id)


def resolve_row(refs: _Refs, row: dict) -> dict:
    """Resolve a validated row into IoPoint field values + project.

    Assumes the row passed validate_rows(..., existing_tag_is_error=False).
    Raises ValueError with a message on unresolvable references.
    """
    project, err = refs.resolve_project(row)
    if err or project is None:
        raise ValueError(err or "unknown project")
    ctrl, err = refs.resolve_controller(row, project.id)
    if err:
        raise ValueError(err)
    eq, err = refs.resolve_equipment(row, project.id)
    if err:
        raise ValueError(err)
    system, err = refs.resolve_system(row, project.id)
    if err:
        raise ValueError(err)
    is_critical, bool_err = parse_bool(row.get("is_critical"), "is_critical")
    if bool_err:
        raise ValueError(bool_err)
    tag = _clean(row.get("tag"))
    signal_type = _clean(row.get("signal_type")) or _clean(row.get("point_type"))
    existing = refs.existing_tags.get((project.id, tag)) if tag else None
    return {
        "project": project,
        "controller_id": ctrl.id if ctrl else None,
        "equipment_id": eq.id if eq else None,
        "system_id": system.id if system else None,
        "name": _clean(row.get("name")) or tag or "",
        "tag": tag,
        "point_type": signal_type,
        "signal_type": signal_type,
        "engineering_unit": _clean(row.get("engineering_unit")),
        "description": _clean(row.get("description")),
        "is_critical": bool(is_critical),
        "existing": existing,
    }


def resolve_row_for_import(db: Session, org_id: str, row: dict) -> dict:
    """Single-row convenience wrapper around resolve_row."""
    return resolve_row(get_refs(db, org_id), row)
