"""OpenAI provider (Phase 3 — real adapter over the HTTP API).

Uses httpx (pinned dependency); no vendor SDK. Structured output uses
the provider's JSON-schema response format where a schema is supplied.
Raises `NotConfiguredError` without an API key, before any HTTP call.
No credential is ever logged or returned.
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

_BASE_URL = "https://api.openai.com/v1"


class OpenAiProvider(IAiProvider):
    provider_name = "openai"

    def __init__(self, api_key: str = "", model: str = "gpt-4o-mini"):
        self.api_key = api_key
        self.model = model

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    def _require_configured(self) -> None:
        require_configured(self.configured, "OpenAI provider is not configured: set OPENAI_API_KEY")

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}

    async def check_health(self) -> AiHealth:
        """List-models probe: no customer content, no billable call."""
        if not self.configured:
            return AiHealth(provider=self.provider_name, healthy=False, configured=False,
                            detail="not_configured", model=self.model)
        try:
            _, latency_ms = await get_json(f"{_BASE_URL}/models", self._headers(), None, 10.0, self.provider_name)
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
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "result", "schema": request.structured_schema, "strict": False},
            }
        if request.max_tokens is not None:
            payload["max_tokens"] = request.max_tokens
        elif structured:
            payload["max_tokens"] = 4096
        if request.temperature is not None:
            payload["temperature"] = request.temperature
        body, latency_ms = await post_json(
            f"{_BASE_URL}/chat/completions", payload, self._headers(), 60.0, self.provider_name
        )
        try:
            choice = body["choices"][0]
            text = choice["message"]["content"] or ""
            finish_reason = choice.get("finish_reason")
        except (KeyError, IndexError, TypeError):
            raise AiProviderError("OpenAI returned an unexpected response", "provider_unavailable") from None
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
        # The gateway assembles the prompt from the extracted document text;
        # the adapter only runs the (structured) completion.
        if request.structured_schema:
            return await self._complete(request, structured=True)
        return await self._complete(request, structured=False)

    async def review_engineering_requirements(self, request: AiRequest) -> AiResponse:
        if request.structured_schema:
            return await self._complete(request, structured=True)
        return await self._complete(request, structured=False)

    async def explain_engineering_issue(self, request: AiRequest) -> AiResponse:
        return await self._complete(request, structured=False)
