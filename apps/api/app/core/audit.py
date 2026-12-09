"""Append-only audit writes (TENANT_SECURITY_DESIGN §7).

Audit rows are written in the same transaction as the audited action
where feasible. `details` must never contain passwords, tokens, provider
keys, or full document content — summaries and ids only.
"""
import uuid

from sqlalchemy.orm import Session

from app.models.auth import AuditRecord


def write_audit(
    db: Session,
    *,
    action: str,
    resource_type: str,
    organisation_id: str | None = None,
    user_id: str | None = None,
    resource_id: str | None = None,
    details: dict | None = None,
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> AuditRecord:
    record = AuditRecord(
        id=str(uuid.uuid4()),
        organisation_id=organisation_id,
        user_id=user_id,
        actor_type="user" if user_id else "system",
        action=action,
        resource_type=resource_type,
        resource_id=resource_id,
        details=details or {},
        ip_address=ip_address,
        user_agent=user_agent,
    )
    db.add(record)
    return record
