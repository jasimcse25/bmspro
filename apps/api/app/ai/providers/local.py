"""Local / OpenAI-compatible provider (Phase 3 — real adapter over HTTP).

Points at a self-hosted / on-prem OpenAI-compatible endpoint. The base
URL comes **only** from deployment config (`LOCAL_AI_BASE_URL`); it is
validated as an http/https URL at construction and is never taken from
a client request — that is the allowlist (AI_PROVIDER_ARCHITECTURE §6).
An optional key (`LOCAL_AI_API_KEY`) is sent as a Bearer token when set.

The local adapter is **not** an external provider for the privacy gate
(§7): its endpoint is inside the deployment's trust boundary. Raises
`NotConfiguredError` without a base URL, before any HTTP call.
"""
from typing import Any
from urllib.parse import urlparse

from app.ai.base import AiHealth, AiRequest, AiResponse, IAiProvider
from app.ai.errors import AiProviderError, NotConfiguredError
from app.ai.providers._http import (
    get_json,
    parse_json_text,
    post_json,
    require_configured,
    response_with_usage,
)


def _validate_base_url(base_url: str) -> str:
    url = base_url.rstrip("/")
    if not url:
        return ""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"LOCAL_AI_BASE_URL must be an http(s) URL, got: {base_url!r}")
    return url


class LocalProvider(IAiProvider):
    provider_name = "local"

    def __init__(self, base_url: str = "", model: str = "local-model", api_key: str = ""):
        self.base_url = _validate_base_url(base_url)
        self.model = model
        self.api_key = api_key

    @property
    def configured(self) -> bool:
        return bool(self.base_url)

    def _require_configured(self) -> None:
        require_configured(self.configured, "Local AI provider is not configured: set LOCAL_AI_BASE_URL")

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    async def check_health(self) -> AiHealth:
        """List-models probe against the configured endpoint only."""
        if not self.configured:
            return AiHealth(provider=self.provider_name, healthy=False, configured=False,
                            detail="not_configured", model=self.model)
        try:
            _, latency_ms = await get_json(
                f"{self.base_url}/v1/models", self._headers(), None, 10.0, self.provider_name
            )
            return AiHealth(provider=self.provider_name, healthy=True, latency_ms=latency_ms,
                            detail="ok", model=self.model)
        except AiProviderError as exc:
            return AiHealth(provider=self.provider_name, healthy=False, detail=str(exc), model=self.model)

    async def _complete(self, request: AiRequest, structured: bool) -> AiResponse:
        self._require_configured()
        model = request.model or self.model
        payload: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": request.prompt}],
        }
        if structured and request.structured_schema:
            payload["response_format"] = {"type": "json_object"}
        if request.max_tokens is not None:
            payload["max_tokens"] = request.max_tokens
        elif structured:
            payload["max_tokens"] = 4096
        if request.temperature is not None:
            payload["temperature"] = request.temperature
        body, latency_ms = await post_json(
            f"{self.base_url}/v1/chat/completions", payload, self._headers(), 120.0, self.provider_name
        )
        try:
            choice = body["choices"][0]
            text = choice["message"]["content"] or ""
            finish_reason = choice.get("finish_reason")
        except (KeyError, IndexError, TypeError):
            raise AiProviderError("Local provider returned an unexpected response", "provider_unavailable") from None
        usage = body.get("usage") or {}
        parsed = parse_json_text(text) if structured else None
        return response_with_usage(self.provider_name, model, text, usage, latency_ms,
                                   structured=parsed, finish_reason=finish_reason, raw=body)

    async def generate_text(self, request: AiRequest) -> AiResponse:
        return await self._complete(request, structured=False)

    async def generate_structured_output(self, request: AiRequest) -> AiResponse:
        if not request.structured_schema:
            raise AiProviderError("Structured output requires a schema", "invalid_request")
        return await self._complete(request, structured=True)

    async def analyse_document(self, request: AiRequest) -> AiResponse:
        if request.structured_schema:
            return await self._complete(request, structured=True)
        return await self._complete(request, structured=False)

    async def review_engineering_requirements(self, request: AiRequest) -> AiResponse:
        if request.structured_schema:
            return await self._complete(request, structured=True)
        return await self._complete(request, structured=False)

    async def explain_engineering_issue(self, request: AiRequest) -> AiResponse:
        return await self._complete(request, structured=False)
