"""Shared helpers for the Phase 2 entity routers (buildings, systems,
equipment, controllers, documents).

Follows the Phase 1 pattern from projects.py / io_points.py: parent
lookups 404 when the parent belongs to another organisation, item
lookups 404 cross-org, soft-delete via `deleted_at`.
"""
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models.project import Project


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def scoped_project(db: Session, org_id: str, project_id: str) -> Project:
    project = (
        db.query(Project)
        .filter_by(id=project_id, organisation_id=org_id)
        .filter(Project.deleted_at.is_(None))
        .first()
    )
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


def scoped_row(db: Session, model, org_id: str, row_id: str, label: str):
    row = (
        db.query(model)
        .filter_by(id=row_id, organisation_id=org_id)
        .filter(model.deleted_at.is_(None))
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail=f"{label} not found")
    return row


def create_kwargs(payload, metadata_attr: str) -> dict:
    """model_dump() with the `metadata` key renamed to the model's
    `<x>_metadata` attribute (`metadata` is reserved by SQLAlchemy)."""
    data = payload.model_dump()
    metadata = data.pop("metadata", None)
    if metadata is not None:
        data[metadata_attr] = metadata
    return data


def apply_update(row, payload, metadata_attr: str) -> list[str]:
    """Apply a PATCH payload; returns the list of changed field names."""
    changed = []
    for field, value in payload.model_dump(exclude_unset=True).items():
        if field == "metadata":
            setattr(row, metadata_attr, value)
        else:
            setattr(row, field, value)
        changed.append(field)
    return changed
