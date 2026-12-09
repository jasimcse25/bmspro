"""Local / self-hosted AI provider (skeleton, Phase 1). Raises
NotConfiguredError without a base URL; never makes a real call without
an endpoint configured. Used for Enterprise Private Cloud deployments."""
from typing import Any

import httpx

from app.ai.base import IAiProvider
from app.ai.errors import NotConfiguredError


class LocalProvider(IAiProvider):
    name = "local"

    def __init__(self, base_url: str = "", model: str = "local-model"):
        self.base_url = base_url.rstrip("/")
        self.model = model

    @property
    def configured(self) -> bool:
        return bool(self.base_url)

    def _require_configured(self) -> None:
        if not self.configured:
            raise NotConfiguredError("Local AI provider is not configured: set LOCAL_AI_BASE_URL")

    async def check_health(self) -> dict[str, Any]:
        return {"provider": self.name, "status": "configured" if self.configured else "not_configured",
                "base_url": self.base_url or None}

    async def generate_text(self, prompt: str, **kwargs: Any) -> str:
        self._require_configured()
        async with httpx.AsyncClient(timeout=120.0, base_url=self.base_url) as client:  # pragma: no cover
            resp = await client.post("/v1/chat/completions",
                                     json={"model": self.model, "messages": [{"role": "user", "content": prompt}]})
            resp.raise_for_status()
            return resp.json()["choices"][0]["message"]["content"]

    async def generate_structured_output(self, prompt: str, schema: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
        self._require_configured()
        raise NotImplementedError("Local structured output is not implemented yet — Phase 1")

    async def analyse_document(self, content: bytes, filename: str, **kwargs: Any) -> dict[str, Any]:
        self._require_configured()
        raise NotImplementedError("Local document analysis is not implemented yet — Phase 1")

    async def review_engineering_requirements(self, requirements: str, **kwargs: Any) -> dict[str, Any]:
        self._require_configured()
        raise NotImplementedError("Local requirements review is not implemented yet — Phase 1")

    async def explain_engineering_issue(self, issue: str, context: str | None = None, **kwargs: Any) -> str:
        self._require_configured()
        raise NotImplementedError("Local issue explanation is not implemented yet — Phase 1")
