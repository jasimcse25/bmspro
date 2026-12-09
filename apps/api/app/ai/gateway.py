"""AiGateway: provider registry + task-based routing (stub, Phase 1).

Routing rule (stub): an explicit provider name wins; otherwise the first
configured provider is used; if none is configured, NotConfiguredError is
raised. Health reporting is honest — it reflects configuration only and
never claims a provider is healthy when it has no credentials.
"""
from typing import Any

from app.ai.base import IAiProvider
from app.ai.errors import NotConfiguredError
from app.ai.providers.anthropic import AnthropicProvider
from app.ai.providers.gemini import GeminiProvider
from app.ai.providers.local import LocalProvider
from app.ai.providers.openai import OpenAiProvider
from app.core.config import get_settings


class AiGateway:
    def __init__(self, settings=None):
        settings = settings or get_settings()
        self.providers: dict[str, IAiProvider] = {
            "openai": OpenAiProvider(api_key=settings.openai_api_key),
            "anthropic": AnthropicProvider(api_key=settings.anthropic_api_key),
            "gemini": GeminiProvider(api_key=settings.google_api_key),
            "local": LocalProvider(base_url=settings.local_ai_base_url),
        }

    def get_health(self) -> dict[str, Any]:
        providers = {name: {"status": "configured" if p.configured else "not_configured"}
                     for name, p in self.providers.items()}
        any_configured = any(p.configured for p in self.providers.values())
        return {"status": "ok" if any_configured else "no_providers_configured", "providers": providers}

    def _select_provider(self, provider: str | None = None) -> IAiProvider:
        if provider:
            p = self.providers.get(provider)
            if p is None:
                raise NotConfiguredError(f"Unknown AI provider: {provider}")
            if not p.configured:
                raise NotConfiguredError(f"AI provider '{provider}' is not configured")
            return p
        for p in self.providers.values():
            if p.configured:
                return p
        raise NotConfiguredError("No AI provider is configured: set an API key or LOCAL_AI_BASE_URL")

    async def generate_text(self, prompt: str, provider: str | None = None, **kwargs: Any) -> str:
        return await self._select_provider(provider).generate_text(prompt, **kwargs)
