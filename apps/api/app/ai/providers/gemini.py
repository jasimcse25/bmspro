"""Google Gemini provider (Phase 3 — real adapter over the HTTP API).

Uses httpx (pinned dependency); no vendor SDK. Structured output uses
`generationConfig.response_mime_type: application/json` with
`response_schema` where a schema is supplied. The API key is sent as a
query parameter (the provider's API design); it is never logged or
returned. Raises `NotConfiguredError` without an API key, before any
HTTP call.
"""
from typing import Any

from app.ai.base import AiHealth, AiRequest, AiResponse, IAiProvider
from app.ai.errors import AiProviderError, NotConfiguredError
from app.ai.providers._http import (
    get_json,
    parse_json_text,
    post_json,
    require_configured,
    response_with_usage,
)

_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"


class GeminiProvider(IAiProvider):
    provider_name = "gemini"

    def __init__(self, api_key: str = "", model: str = "gemini-3.5-flash-lite"):
        self.api_key = api_key
        self.model = model

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    def _require_configured(self) -> None:
        require_configured(self.configured, "Gemini provider is not configured: set GOOGLE_API_KEY")

    def _headers(self) -> dict[str, str]:
        return {"Content-Type": "application/json"}

    async def check_health(self) -> AiHealth:
        """List-models probe: no customer content, no billable call."""
        if not self.configured:
            return AiHealth(provider=self.provider_name, healthy=False, configured=False,
                            detail="not_configured", model=self.model)
        try:
            _, latency_ms = await get_json(
                f"{_BASE_URL}/models", self._headers(), {"key": self.api_key}, 10.0, self.provider_name
            )
            return AiHealth(provider=self.provider_name, healthy=True, latency_ms=latency_ms,
                            detail="ok", model=self.model)
        except AiProviderError as exc:
            return AiHealth(provider=self.provider_name, healthy=False, detail=str(exc), model=self.model)

    async def _complete(self, request: AiRequest, structured: bool) -> AiResponse:
        self._require_configured()
        model = request.model or self.model
        payload: dict[str, Any] = {
            "contents": [{"parts": [{"text": request.prompt}]}],
        }
        generation_config: dict[str, Any] = {}
        if structured and request.structured_schema:
            generation_config["response_mime_type"] = "application/json"
            generation_config["response_schema"] = request.structured_schema
        if request.max_tokens is not None:
            generation_config["max_output_tokens"] = request.max_tokens
        if request.temperature is not None:
            generation_config["temperature"] = request.temperature
        if generation_config:
            payload["generationConfig"] = generation_config
        body, latency_ms = await post_json(
            f"{_BASE_URL}/models/{model}:generateContent", payload, self._headers(),
            60.0, self.provider_name, params={"key": self.api_key},
        )
        try:
            candidate = body["candidates"][0]
            text = "".join(part.get("text", "") for part in candidate["content"]["parts"])
            finish_reason = candidate.get("finishReason")
        except (KeyError, IndexError, TypeError):
            raise AiProviderError("Gemini returned an unexpected response", "provider_unavailable") from None
        raw_usage = body.get("usageMetadata") or {}
        usage = {
            "prompt_tokens": raw_usage.get("promptTokenCount"),
            "completion_tokens": raw_usage.get("candidatesTokenCount"),
            "total_tokens": raw_usage.get("totalTokenCount"),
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
