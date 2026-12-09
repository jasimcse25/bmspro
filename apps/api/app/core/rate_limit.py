"""In-memory sliding-window rate limiter (Phase 2).

Choice recorded (API_SPECIFICATION §33, TENANT_SECURITY_DESIGN §5.3):
slowapi 0.1.9 is in principle compatible with FastAPI 0.115.6, but the
required login policy is two-dimensional — 5 attempts/minute per IP **and**
per account (email) — which slowapi's single key function per endpoint
does not express cleanly, and the in-memory limiter avoids adding a new
dependency. Exceeding a limit raises 429 with the error envelope
(code `rate_limited`) and a `Retry-After` header.

Limitation: per-process only. In a multi-process/multi-host deployment
each process has its own counters, so the limit is approximate. A
Redis-backed limiter is a Phase 6 hardening item.
"""
import threading
import time
from collections import deque

from fastapi import HTTPException


class RateLimiter:
    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def check(self, key: str, limit: int, window_seconds: int) -> None:
        """Record one attempt under `key`; raise 429 if over `limit`."""
        now = time.monotonic()
        with self._lock:
            dq = self._hits.setdefault(key, deque())
            while dq and dq[0] <= now - window_seconds:
                dq.popleft()
            if len(dq) >= limit:
                retry_after = max(1, int(dq[0] + window_seconds - now))
                raise HTTPException(
                    status_code=429,
                    detail="Too many requests. Please try again later.",
                    headers={"Retry-After": str(retry_after)},
                )
            dq.append(now)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


login_limiter = RateLimiter()
register_limiter = RateLimiter()


def reset_rate_limits() -> None:
    """Test helper: clear all counters (called between tests)."""
    login_limiter.reset()
    register_limiter.reset()
