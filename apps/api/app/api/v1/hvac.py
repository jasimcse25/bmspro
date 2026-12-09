"""HVAC profiles + built-in templates (API_SPECIFICATION §20, Phase 4).

Profiles are engineering data (schedules, setpoints, operating
modes) — never a live control path. Templates are built-in code
definitions (`app/hvac/templates.py`); there is no `hvac_templates`
DB table. Applying a template is explicit only (never automatic) and
creates, in ONE transaction, a system + equipment + IO points +
hvac_profiles + one control-sequence DRAFT (SDS); a failure anywhere
rolls the whole apply back. Created rows are labelled
template-derived (`template_key` in system/equipment/IO-point
metadata; the sequence content carries a template header).
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.v1.common import scoped_project, scoped_row, utcnow
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.errors import ApiError
from app.core.pagination import Page, paginate
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.hvac.templates import TEMPLATES, get_template, template_list_view
from app.models.building import Building
from app.models.control_sequence import ControlSequence
from app.models.equipment import Equipment
from app.models.hvac import HvacProfile
from app.models.io_point import IoPoint
from app.models.system import System
from app.schemas.hvac import (
    HvacProfileCreate,
    HvacProfileRead,
    HvacProfileUpdate,
    HvacTemplateApplyRequest,
    HvacTemplateApplyResult,
    HvacTemplateRead,
)

router = APIRouter(tags=["hvac"])

_READ = Depends(resolve_tenant)
_WRITE = Depends(require_roles("owner", "admin", "engineer"))
_DELETE = Depends(require_roles("owner", "admin"))


def _scoped_profile(db: Session, org_id: str, profile_id: str) -> HvacProfile:
    return scoped_row(db, HvacProfile, org_id, profile_id, "HVAC profile")


def _validate_parent(db: Session, org_id: str, project_id: str,
                     system_id: str | None, equipment_id: str | None) -> None:
    if system_id:
        system = (
            db.query(System)
            .filter_by(id=system_id, organisation_id=org_id, project_id=project_id)
            .filter(System.deleted_at.is_(None))
            .first()
        )
        if system is None:
            raise ApiError(404, "not_found", "System not found in this project")
    if equipment_id:
        equipment = (
            db.query(Equipment)
            .filter_by(id=equipment_id, organisation_id=org_id, project_id=project_id)
            .filter(Equipment.deleted_at.is_(None))
            .first()
        )
        if equipment is None:
            raise ApiError(404, "not_found", "Equipment not found in this project")


# ------------------------------------------------------------------ profiles
@router.post("/projects/{project_id}/hvac-profiles", response_model=HvacProfileRead, status_code=201)
def create_hvac_profile(
    project_id: str,
    payload: HvacProfileCreate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    _validate_parent(db, ctx.organisation_id, project_id,
                     payload.system_id, payload.equipment_id)
    profile = HvacProfile(
        organisation_id=ctx.organisation_id, project_id=project_id, created_by=ctx.user.id,
        name=payload.name, profile_type=payload.profile_type,
        system_id=payload.system_id, equipment_id=payload.equipment_id,
        settings=payload.settings,
    )
    db.add(profile)
    write_audit(db, action="create", resource_type="hvac_profile",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=profile.id,
                details={"name": profile.name, "profile_type": profile.profile_type,
                         "project_id": project_id})
    db.commit()
    db.refresh(profile)
    return profile


@router.get("/projects/{project_id}/hvac-profiles", response_model=Page[HvacProfileRead])
def list_hvac_profiles(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    system_id: str | None = None,
    equipment_id: str | None = None,
    profile_type: str | None = None,
):
    scoped_project(db, ctx.organisation_id, project_id)
    q = (
        db.query(HvacProfile)
        .filter_by(project_id=project_id, organisation_id=ctx.organisation_id)
        .filter(HvacProfile.deleted_at.is_(None))
    )
    if system_id:
        q = q.filter(HvacProfile.system_id == system_id)
    if equipment_id:
        q = q.filter(HvacProfile.equipment_id == equipment_id)
    if profile_type:
        q = q.filter(HvacProfile.profile_type == profile_type)
    return paginate(q.order_by(HvacProfile.created_at), page, page_size)


@router.get("/hvac-profiles/{profile_id}", response_model=HvacProfileRead)
def get_hvac_profile(profile_id: str, ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    return _scoped_profile(db, ctx.organisation_id, profile_id)


@router.patch("/hvac-profiles/{profile_id}", response_model=HvacProfileRead)
def update_hvac_profile(
    profile_id: str,
    payload: HvacProfileUpdate,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    profile = _scoped_profile(db, ctx.organisation_id, profile_id)
    fields = payload.model_dump(exclude_unset=True)
    if "system_id" in fields or "equipment_id" in fields:
        _validate_parent(db, ctx.organisation_id, profile.project_id,
                         fields.get("system_id", profile.system_id),
                         fields.get("equipment_id", profile.equipment_id))
    changed = []
    for field, value in fields.items():
        setattr(profile, field, value)
        changed.append(field)
    write_audit(db, action="update", resource_type="hvac_profile",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=profile.id, details={"fields": changed})
    db.commit()
    db.refresh(profile)
    return profile


@router.delete("/hvac-profiles/{profile_id}", status_code=204)
def delete_hvac_profile(profile_id: str, ctx: TenantContext = _DELETE, db: Session = Depends(get_db)):
    profile = _scoped_profile(db, ctx.organisation_id, profile_id)
    profile.deleted_at = utcnow()
    write_audit(db, action="delete", resource_type="hvac_profile",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=profile.id, details={"soft_delete": True})
    db.commit()
    return None


# ----------------------------------------------------------------- templates
@router.get("/projects/{project_id}/hvac-templates", response_model=list[HvacTemplateRead])
def list_hvac_templates(
    project_id: str,
    ctx: TenantContext = _READ,
    db: Session = Depends(get_db),
):
    scoped_project(db, ctx.organisation_id, project_id)
    return [template_list_view(t) for t in TEMPLATES]


@router.post("/projects/{project_id}/hvac-templates/{key}/apply",
             response_model=HvacTemplateApplyResult, status_code=201)
def apply_hvac_template(
    project_id: str,
    key: str,
    payload: HvacTemplateApplyRequest,
    ctx: TenantContext = _WRITE,
    db: Session = Depends(get_db),
):
    template = get_template(key)
    if template is None:
        raise ApiError(404, "not_found", f"Unknown HVAC template: {key}")
    project = scoped_project(db, ctx.organisation_id, project_id)
    building_id = payload.building_id
    if building_id:
        building = (
            db.query(Building)
            .filter_by(id=building_id, organisation_id=ctx.organisation_id, project_id=project_id)
            .filter(Building.deleted_at.is_(None))
            .first()
        )
        if building is None:
            raise ApiError(404, "not_found", "Building not found in this project")
    prefix = payload.name_prefix or template["default_prefix"]
    system_name = payload.system_name or f"{template['name']} System"

    def _fill(text: str) -> str:
        return text.replace("{prefix}", prefix)

    try:
        system = System(
            organisation_id=ctx.organisation_id, project_id=project_id,
            building_id=building_id, created_by=ctx.user.id,
            name=system_name, system_type=template["system_type"],
            description=f"Created from HVAC template '{key}'",
            system_metadata={"template_key": key},
        )
        db.add(system)
        db.flush()

        equipment_rows: list[Equipment] = []
        for item in template["equipment"]:
            equipment = Equipment(
                organisation_id=ctx.organisation_id, project_id=project_id,
                system_id=system.id, building_id=building_id, created_by=ctx.user.id,
                name=_fill(item["name_template"]), tag=_fill(item["tag_template"]),
                equipment_type=item["equipment_type"],
                description=item.get("description"),
                equipment_metadata={"template_key": key},
            )
            db.add(equipment)
            equipment_rows.append(equipment)
        db.flush()

        io_point_ids: list[str] = []
        for item in template["io_points"]:
            tag = _fill(item["tag_template"])
            clash = (
                db.query(IoPoint)
                .filter_by(project_id=project_id, tag=tag)
                .filter(IoPoint.deleted_at.is_(None))
                .first()
            )
            if clash:
                raise ApiError(409, "conflict",
                               f"IO point tag '{tag}' already exists in this project")
            point = IoPoint(
                organisation_id=ctx.organisation_id, project_id=project_id,
                system_id=system.id,
                equipment_id=equipment_rows[item["equipment_index"]].id,
                created_by=ctx.user.id,
                name=item["name"], tag=tag, point_type=item["point_type"],
                signal_type=item["signal_type"], engineering_unit=item.get("engineering_unit"),
                description=item.get("description"),
                point_metadata={"template_key": key},
            )
            db.add(point)
            db.flush()
            io_point_ids.append(point.id)

        profile_ids: list[str] = []
        for item in template["profiles"]:
            profile = HvacProfile(
                organisation_id=ctx.organisation_id, project_id=project_id,
                system_id=system.id,
                equipment_id=equipment_rows[item["equipment_index"]].id,
                created_by=ctx.user.id,
                name=_fill(item["name_template"]), profile_type=item["profile_type"],
                settings=dict(item["settings"]),
            )
            db.add(profile)
            db.flush()
            profile_ids.append(profile.id)

        # One control-sequence DRAFT (SDS) from the template outline.
        base_ref = f"SEQ-{key.upper()}-01"
        reference = base_ref
        suffix = 2
        while (
            db.query(ControlSequence)
            .filter_by(project_id=project_id, reference=reference)
            .filter(ControlSequence.deleted_at.is_(None))
            .first()
        ):
            reference = f"SEQ-{key.upper()}-{suffix:02d}"
            suffix += 1
        sequence = ControlSequence(
            organisation_id=ctx.organisation_id, project_id=project_id,
            system_id=system.id, created_by=ctx.user.id,
            reference=reference, title=f"{system_name} — Sequence of Operation",
            sequence_type="sds", version=1, status="draft",
            content=(f"[Template-derived draft — HVAC template '{key}'. "
                     f"Review before approval.]\n\n{template['sequence_outline']}"),
        )
        db.add(sequence)
        db.flush()

        write_audit(db, action="create", resource_type="hvac_template_apply",
                    organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                    resource_id=system.id,
                    details={"template_key": key, "project_id": project_id,
                             "system_id": system.id,
                             "equipment_ids": [e.id for e in equipment_rows],
                             "io_point_ids": io_point_ids, "profile_ids": profile_ids,
                             "control_sequence_id": sequence.id})
        db.commit()
    except ApiError:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise
    return HvacTemplateApplyResult(
        system_id=system.id,
        equipment_ids=[e.id for e in equipment_rows],
        io_point_ids=io_point_ids,
        profile_ids=profile_ids,
        control_sequence_id=sequence.id,
    )
