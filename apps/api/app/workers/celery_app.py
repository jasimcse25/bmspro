"""Celery application (Phase 6).

Broker/result backend: Redis (CELERY_BROKER_URL / REDIS_URL). Routing:
report generation -> `reports` queue, trend analysis -> `trends`
queue. `task_always_eager` follows the CELERY_TASK_ALWAYS_EAGER
setting (tests / single-process dev); in production it is False and a
worker runs `celery -A app.workers.celery_app worker` (see
docker-compose.yml `worker` service and docs/DEPLOYMENT_RUNBOOK.md).

No worker is started by importing this module.
"""
from celery import Celery

from app.core.config import get_settings

settings = get_settings()

celery_app = Celery(
    "bmspro",
    broker=settings.celery_broker_url,
    backend=settings.celery_broker_url,
    include=["app.workers.tasks"],
)
celery_app.conf.update(
    task_always_eager=settings.celery_task_always_eager,
    task_routes={
        "app.workers.tasks.generate_report_task": {"queue": "reports"},
        "app.workers.tasks.analyse_trend_task": {"queue": "trends"},
    },
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
)
