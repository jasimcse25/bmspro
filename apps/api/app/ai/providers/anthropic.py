"""Anthropic provider (Phase 3 — real adapter over the HTTP API).

Uses httpx (pinned dependency); no vendor SDK. The Anthropic Messages
API has no JSON-schema response-format mode, so structured output is
requested with a "respond with valid JSON only" instruction and the
text is parsed as JSON by the shared helper; the gateway still validates
the parsed dict against the Pydantic model before storing it.
Raises `NotConfiguredError` without an API key, before any HTTP call.
"""
from typing import Any

from app.ai.base import AiHealth, AiRequest, AiResponse, IAiProvider
from app.ai.errors import AiProviderError, NotConfiguredError
from app.ai.providers._http import (
    parse_json_text,
    post_json,
    require_configured,
    response_with_usage,
)

_BASE_URL = "https://api.anthropic.com/v1"
_API_VERSION = "2023-06-01"


class AnthropicProvider(IAiProvider):
    provider_name = "anthropic"

    def __init__(self, api_key: str = "", model: str = "claude-sonnet-4-5"):
        self.api_key = api_key
        self.model = model

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    def _require_configured(self) -> None:
        require_configured(self.configured, "Anthropic provider is not configured: set ANTHROPIC_API_KEY")

    def _headers(self) -> dict[str, str]:
        return {"x-api-key": self.api_key, "anthropic-version": _API_VERSION,
                "Content-Type": "application/json"}

    async def check_health(self) -> AiHealth:
        """Anthropic has no list-models endpoint, so health is a minimal
        1-token messages call with a fixed "ping" prompt — no customer
        content, short timeout (AI_PROVIDER_ARCHITECTURE §2 allows a
        minimal call as the liveness check)."""
        if not self.configured:
            return AiHealth(provider=self.provider_name, healthy=False, configured=False,
                            detail="not_configured", model=self.model)
        try:
            _, latency_ms = await post_json(
                f"{_BASE_URL}/messages",
                {"model": self.model, "max_tokens": 1,
                 "messages": [{"role": "user", "content": "ping"}]},
                self._headers(), 10.0, self.provider_name,
            )
            return AiHealth(provider=self.provider_name, healthy=True, latency_ms=latency_ms,
                            detail="ok", model=self.model)
        except AiProviderError as exc:
            return AiHealth(provider=self.provider_name, healthy=False, detail=str(exc), model=self.model)

    async def _complete(self, request: AiRequest, structured: bool) -> AiResponse:
        self._require_configured()
        model = request.model or self.model
        content = request.prompt
        if structured and request.structured_schema:
            content += "\n\nRespond with valid JSON only, matching the schema described above. No other text."
        payload: dict[str, Any] = {
            "model": model,
            "max_tokens": request.max_tokens or (4096 if structured else 2048),
            "messages": [{"role": "user", "content": content}],
        }
        if request.temperature is not None:
            payload["temperature"] = request.temperature
        body, latency_ms = await post_json(
            f"{_BASE_URL}/messages", payload, self._headers(), 60.0, self.provider_name
        )
        try:
            text = "".join(
                block.get("text", "") for block in body["content"] if block.get("type") == "text"
            )
            finish_reason = body.get("stop_reason")
        except (KeyError, TypeError, AttributeError):
            raise AiProviderError("Anthropic returned an unexpected response", "provider_unavailable") from None
        raw_usage = body.get("usage") or {}
        usage = {
            "prompt_tokens": raw_usage.get("input_tokens"),
            "completion_tokens": raw_usage.get("output_tokens"),
            "total_tokens": (raw_usage.get("input_tokens") or 0) + (raw_usage.get("output_tokens") or 0)
            if raw_usage.get("input_tokens") is not None or raw_usage.get("output_tokens") is not None else None,
        }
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
