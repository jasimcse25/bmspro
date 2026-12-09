"""Dispatch helper shared by the report + trend endpoints (Phase 6).

- `CELERY_TASK_ALWAYS_EAGER=true`: run the task synchronously
  in-process via `.apply()` (tests / single-process dev).
- Otherwise: ping the Redis broker first (short timeout). If the
  broker is unreachable, return None immediately — the caller falls
  back to in-process generation instead of letting Celery's publish
  retry loop hang the request. If the broker answers, dispatch with
  `.delay()` and await the result briefly; any failure returns None
  and the caller falls back in-process.
"""
from app.core.config import get_settings


def run_task_or_none(task, args: list, timeout: int = 60) -> dict | None:
    settings = get_settings()
    try:
        if settings.celery_task_always_eager:
            return task.apply(args=args).get()
        import redis

        client = redis.Redis.from_url(
            settings.celery_broker_url, socket_connect_timeout=2, socket_timeout=2
        )
        client.ping()
    except Exception:
        return None
    try:
        return task.delay(*args).get(timeout=timeout)
    except Exception:
        return None
