"""Shared HTTP helpers for the AI provider adapters.

All adapters call real provider HTTP APIs via httpx (already a pinned
dependency). Vendor errors are translated into the gateway taxonomy
(`app/ai/errors.py`) here — no vendor exception type or payload ever
leaks to callers, and no credential is ever included in an error.
"""
import json
import re
import time
from typing import Any

import httpx

from app.ai.base import AiResponse
from app.ai.errors import AiProviderError, NotConfiguredError

from app.core.config import get_settings

_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL)


def client_kwargs(timeout: float) -> dict[str, Any]:
    """httpx client kwargs shared by every AI provider adapter.

    trust_env=False always: provider calls must not depend on ambient
    proxy env vars (httpx fails to construct a client when NO_PROXY
    contains bracketed IPv6 entries such as "[::1]").

    Phase 6: an explicitly configured egress proxy is honoured —
    AI_HTTPS_PROXY wins when both are set (all provider APIs are
    HTTPS), else AI_HTTP_PROXY. When neither is set the client is
    built exactly as before (no `proxy` kwarg), preserving the
    direct behaviour. The proxy value comes from Settings only; the
    VM's runtime egress-proxy credentials are never read or copied
    here.
    """
    kwargs: dict[str, Any] = {"timeout": timeout, "trust_env": False}
    settings = get_settings()
    proxy = (settings.ai_https_proxy or "").strip() or (settings.ai_http_proxy or "").strip()
    if proxy:
        kwargs["proxy"] = proxy
    return kwargs


def parse_json_text(text: str) -> dict[str, Any] | None:
    """Parse a provider's text as JSON, tolerating a markdown fence.

    Returns None when the text is not valid JSON — the caller (gateway)
    treats that as a structured-output validation failure, never as a
    silent success."""
    if not text:
        return None
    candidate = text.strip()
    match = _FENCE_RE.search(candidate)
    if match:
        candidate = match.group(1).strip()
    try:
        parsed = json.loads(candidate)
    except (ValueError, TypeError):
        return None
    return parsed if isinstance(parsed, dict) else None


def translate_http_error(exc: Exception, provider: str) -> AiProviderError:
    """Map an httpx/provider HTTP failure to the §9 taxonomy.

    Messages are generic: no provider payload, key, or stack trace."""
    if isinstance(exc, httpx.TimeoutException):
        return AiProviderError(f"{provider} request timed out", "transient")
    if isinstance(exc, httpx.ConnectError):
        return AiProviderError(f"{provider} could not be reached", "provider_unavailable")
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        if status == 429:
            return AiProviderError(f"{provider} rate limit exceeded", "rate_limited")
        if status in (401, 403):
            return AiProviderError(f"{provider} authentication failed (check credentials)", "auth_error")
        if status == 400:
            return AiProviderError(f"{provider} rejected the request", "invalid_request")
        if status >= 500:
            return AiProviderError(f"{provider} returned a server error", "transient")
        return AiProviderError(f"{provider} request failed", "provider_unavailable")
    if isinstance(exc, httpx.HTTPError):
        return AiProviderError(f"{provider} request failed", "provider_unavailable")
    return AiProviderError(f"{provider} request failed", "provider_unavailable")


async def post_json(url: str, payload: dict[str, Any], headers: dict[str, str] | None,
                    timeout: float, provider: str, params: dict[str, str] | None = None) -> tuple[dict[str, Any], int]:
    """POST JSON and return (parsed body, latency_ms). Raises AiProviderError."""
    started = time.monotonic()
    try:
        # trust_env=False: provider calls must not depend on ambient proxy
        # env vars. httpx fails to construct a client when NO_PROXY
        # contains bracketed IPv6 entries (e.g. "[::1]" — present in this
        # VM's egress-proxy env), which would break every adapter call
        # with a confusing generic error. A deployment that needs an
        # egress proxy must configure it explicitly (Phase 6:
        # AI_HTTP_PROXY / AI_HTTPS_PROXY, honoured via client_kwargs()).
        async with httpx.AsyncClient(**client_kwargs(timeout)) as client:
            resp = await client.post(url, headers=headers or {}, params=params or {}, json=payload)
            resp.raise_for_status()
            body = resp.json()
    except Exception as exc:  # translated, never re-raised raw
        raise translate_http_error(exc, provider) from None
    if not isinstance(body, dict):
        raise AiProviderError(f"{provider} returned an unexpected response", "provider_unavailable")
    return body, int((time.monotonic() - started) * 1000)


async def get_json(url: str, headers: dict[str, str] | None, params: dict[str, str] | None,
                   timeout: float, provider: str) -> tuple[dict[str, Any], int]:
    """GET JSON and return (parsed body, latency_ms). Raises AiProviderError."""
    started = time.monotonic()
    try:
        # trust_env=False — see post_json above.
        async with httpx.AsyncClient(**client_kwargs(timeout)) as client:
            resp = await client.get(url, headers=headers or {}, params=params or {})
            resp.raise_for_status()
            body = resp.json()
    except Exception as exc:  # translated, never re-raised raw
        raise translate_http_error(exc, provider) from None
    if not isinstance(body, dict):
        raise AiProviderError(f"{provider} returned an unexpected response", "provider_unavailable")
    return body, int((time.monotonic() - started) * 1000)


def response_with_usage(provider: str, model: str, text: str, usage: dict[str, Any],
                        latency_ms: int, structured: dict[str, Any] | None = None,
                        finish_reason: str | None = None, raw: dict[str, Any] | None = None) -> AiResponse:
    prompt_tokens = usage.get("prompt_tokens")
    completion_tokens = usage.get("completion_tokens")
    total = usage.get("total_tokens")
    if total is None and prompt_tokens is not None and completion_tokens is not None:
        total = prompt_tokens + completion_tokens
    return AiResponse(
        text=text,
        provider=provider,
        model=model,
        structured=structured,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        total_tokens=total,
        latency_ms=latency_ms,
        finish_reason=finish_reason,
        raw=raw,
    )


def require_configured(configured: bool, message: str) -> None:
    if not configured:
        raise NotConfiguredError(message)
