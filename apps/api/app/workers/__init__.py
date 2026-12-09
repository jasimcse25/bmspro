"""Celery workers package (Phase 6)."""
from app.workers.celery_app import celery_app

__all__ = ["celery_app"]
