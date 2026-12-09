"""Tenant isolation via the X-Organisation-Id header.

Every tenant-scoped endpoint requires this header and validates it as a
UUID. A missing/invalid header is a 400; an unknown organisation is a 404
(checked in the routers). No authentication is implemented in Phase 1 —
see app/api/v1/auth.py.
"""
import uuid

from fastapi import Header, HTTPException


def get_organisation_id(x_organisation_id: str | None = Header(default=None, alias="X-Organisation-Id")) -> str:
    if not x_organisation_id:
        raise HTTPException(status_code=400, detail="Missing X-Organisation-Id header")
    try:
        return str(uuid.UUID(x_organisation_id))
    except (ValueError, AttributeError, TypeError):
        raise HTTPException(status_code=400, detail="X-Organisation-Id must be a valid UUID")
