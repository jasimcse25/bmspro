"""Health (API_SPECIFICATION §5, Phase 6).

`GET /health` is liveness only (no dependency checks, always 200
when the process answers). `GET /api/v1/health` is readiness: it
checks the database (SELECT 1) and the storage root (exists and is
writable) and returns 503 with per-dependency status when a
dependency is down. Phase 6 addition: the checks are real — earlier
phases returned a static ok.
"""
import os

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.core.config import get_settings
from app.core.database import engine

router = APIRouter(tags=["health"])


def _check_database() -> str:
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return "ok"
    except Exception:
        return "down"


def _check_storage() -> str:
    try:
        path = get_settings().storage_path
        os.makedirs(path, exist_ok=True)
        return "ok" if os.access(path, os.W_OK) else "down"
    except Exception:
        return "down"


@router.get("/health")
def health():
    return {"status": "ok", "service": "bmspro-api"}


@router.get("/api/v1/health")
def health_v1():
    database = _check_database()
    storage = _check_storage()
    status = "ok" if database == "ok" and storage == "ok" else "degraded"
    body = {"status": status, "service": "bmspro-api", "api_version": "v1",
            "database": database, "storage": storage}
    if status != "ok":
        return JSONResponse(status_code=503, content=body)
    return body
