"""OpenAI provider (skeleton, Phase 1). Raises NotConfiguredError without
an API key; never makes a real call without credentials."""
from typing import Any

import httpx

from app.ai.base import IAiProvider
from app.ai.errors import NotConfiguredError


class OpenAiProvider(IAiProvider):
    name = "openai"

    def __init__(self, api_key: str = "", model: str = "gpt-4o-mini"):
        self.api_key = api_key
        self.model = model

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    def _require_configured(self) -> None:
        if not self.configured:
            raise NotConfiguredError("OpenAI provider is not configured: set OPENAI_API_KEY")

    async def check_health(self) -> dict[str, Any]:
        return {"provider": self.name, "status": "configured" if self.configured else "not_configured",
                "model": self.model}

    async def generate_text(self, prompt: str, **kwargs: Any) -> str:
        self._require_configured()
        async with httpx.AsyncClient(timeout=60.0) as client:  # pragma: no cover - needs credentials
            resp = await client.post(
                "https://api.openai.com/v1/chat/completions",
                headers={"Authorization": f"Bearer {self.api_key}"},
                json={"model": self.model, "messages": [{"role": "user", "content": prompt}]},
            )
            resp.raise_for_status()
            return resp.json()["choices"][0]["message"]["content"]

    async def generate_structured_output(self, prompt: str, schema: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
        self._require_configured()
        raise NotImplementedError("OpenAI structured output is not implemented yet — Phase 1")

    async def analyse_document(self, content: bytes, filename: str, **kwargs: Any) -> dict[str, Any]:
        self._require_configured()
        raise NotImplementedError("OpenAI document analysis is not implemented yet — Phase 1")

    async def review_engineering_requirements(self, requirements: str, **kwargs: Any) -> dict[str, Any]:
        self._require_configured()
        raise NotImplementedError("OpenAI requirements review is not implemented yet — Phase 1")

    async def explain_engineering_issue(self, issue: str, context: str | None = None, **kwargs: Any) -> str:
        self._require_configured()
        raise NotImplementedError("OpenAI issue explanation is not implemented yet — Phase 1")
