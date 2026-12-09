"""Google Gemini provider (skeleton, Phase 1). Raises NotConfiguredError
without an API key; never makes a real call without credentials."""
from typing import Any

import httpx

from app.ai.base import IAiProvider
from app.ai.errors import NotConfiguredError


class GeminiProvider(IAiProvider):
    name = "gemini"

    def __init__(self, api_key: str = "", model: str = "gemini-2.0-flash"):
        self.api_key = api_key
        self.model = model

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    def _require_configured(self) -> None:
        if not self.configured:
            raise NotConfiguredError("Gemini provider is not configured: set GOOGLE_API_KEY")

    async def check_health(self) -> dict[str, Any]:
        return {"provider": self.name, "status": "configured" if self.configured else "not_configured",
                "model": self.model}

    async def generate_text(self, prompt: str, **kwargs: Any) -> str:
        self._require_configured()
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}:generateContent"
        async with httpx.AsyncClient(timeout=60.0) as client:  # pragma: no cover - needs credentials
            resp = await client.post(url, params={"key": self.api_key},
                                     json={"contents": [{"parts": [{"text": prompt}]}]})
            resp.raise_for_status()
            return resp.json()["candidates"][0]["content"]["parts"][0]["text"]

    async def generate_structured_output(self, prompt: str, schema: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
        self._require_configured()
        raise NotImplementedError("Gemini structured output is not implemented yet — Phase 1")

    async def analyse_document(self, content: bytes, filename: str, **kwargs: Any) -> dict[str, Any]:
        self._require_configured()
        raise NotImplementedError("Gemini document analysis is not implemented yet — Phase 1")

    async def review_engineering_requirements(self, requirements: str, **kwargs: Any) -> dict[str, Any]:
        self._require_configured()
        raise NotImplementedError("Gemini requirements review is not implemented yet — Phase 1")

    async def explain_engineering_issue(self, issue: str, context: str | None = None, **kwargs: Any) -> str:
        self._require_configured()
        raise NotImplementedError("Gemini issue explanation is not implemented yet — Phase 1")
