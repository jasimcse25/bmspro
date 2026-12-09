import pytest

from app.ai.errors import NotConfiguredError
from app.ai.gateway import AiGateway
from app.ai.providers.anthropic import AnthropicProvider
from app.ai.providers.gemini import GeminiProvider
from app.ai.providers.local import LocalProvider
from app.ai.providers.openai import OpenAiProvider


def test_health_reports_not_configured_without_credentials():
    health = AiGateway().get_health()
    assert health["status"] == "no_providers_configured"
    assert set(health["providers"]) == {"openai", "anthropic", "gemini", "local"}
    assert all(p["status"] == "not_configured" for p in health["providers"].values())


@pytest.mark.asyncio
async def test_generate_raises_not_configured_without_credentials():
    with pytest.raises(NotConfiguredError):
        await AiGateway().generate_text("hello")


@pytest.mark.asyncio
async def test_each_provider_raises_before_any_http_call():
    for provider in (OpenAiProvider(), AnthropicProvider(), GeminiProvider(), LocalProvider()):
        assert provider.configured is False
        assert (await provider.check_health())["status"] == "not_configured"
        with pytest.raises(NotConfiguredError):
            await provider.generate_text("hello")
