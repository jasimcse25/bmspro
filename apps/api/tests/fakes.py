"""Labelled FAKE AI providers for tests ONLY.

These are test doubles: they return canned responses and record every
call (spy), so tests can assert the privacy gate made zero provider
calls, retries happened, fallback happened, etc. They are NEVER real
providers and must never be presented as such; production config must
never point at a fake. A fake's `provider_name` is "fake" (or
"fake-local" / "fake-fallback") so a fake can never be mistaken for a
real adapter in a response.
"""
import asyncio
import copy

from app.ai.base import AiHealth, AiRequest, AiResponse, IAiProvider
from app.ai.errors import AiProviderError


class FakeProvider(IAiProvider):
    """A configurable fake. `fail_category` + `fail_times` make the first
    N calls raise AiProviderError(category); `delay_seconds` makes calls
    slow (cancellation tests); `structured` is the canned structured
    dict returned when a schema is requested (None = no structured
    output, which fails gateway validation)."""

    provider_name = "fake"

    def __init__(self, *, name: str = "fake", text: str = "Fake provider response.",
                 structured: dict | None = None, tokens: tuple[int, int] = (10, 20),
                 fail_category: str | None = None, fail_times: int = 0,
                 delay_seconds: float = 0.0, healthy: bool = True):
        self.provider_name = name
        self.model = f"{name}-model"
        self.text = text
        self.structured = structured
        self.tokens = tokens
        self.fail_category = fail_category
        self.fail_times = fail_times
        self.delay_seconds = delay_seconds
        self._healthy = healthy
        self.calls: list[AiRequest] = []

    @property
    def configured(self) -> bool:
        return True

    async def check_health(self) -> AiHealth:
        return AiHealth(provider=self.provider_name, healthy=self._healthy,
                        latency_ms=1, detail="fake-ok", model=self.model)

    async def _respond(self, request: AiRequest, structured: bool) -> AiResponse:
        self.calls.append(request)
        if self.delay_seconds:
            await asyncio.sleep(self.delay_seconds)
        if self.fail_category and len(self.calls) <= self.fail_times:
            raise AiProviderError(f"fake {self.fail_category} failure", self.fail_category)
        return AiResponse(
            text=self.text,
            provider=self.provider_name,
            model=request.model or self.model,
            structured=copy.deepcopy(self.structured) if structured else None,
            prompt_tokens=self.tokens[0],
            completion_tokens=self.tokens[1],
            total_tokens=self.tokens[0] + self.tokens[1],
            latency_ms=5,
            finish_reason="stop",
        )

    async def generate_text(self, request: AiRequest) -> AiResponse:
        return await self._respond(request, structured=False)

    async def generate_structured_output(self, request: AiRequest) -> AiResponse:
        return await self._respond(request, structured=True)

    async def analyse_document(self, request: AiRequest) -> AiResponse:
        return await self._respond(request, structured=bool(request.structured_schema))

    async def review_engineering_requirements(self, request: AiRequest) -> AiResponse:
        return await self._respond(request, structured=bool(request.structured_schema))

    async def explain_engineering_issue(self, request: AiRequest) -> AiResponse:
        return await self._respond(request, structured=False)


def install_fake_service(providers, **settings_overrides):
    """Install an AiOrchestrationService built around the given (labelled
    fake) providers as the app's `get_ai_service` dependency override.
    The conftest `client` fixture clears overrides after each test.
    Returns (service, providers)."""
    from app.ai.gateway import AiOrchestrationService, get_ai_service
    from app.core.config import Settings
    from app.main import app

    base = {
        "ai_max_attempts": 3,
        "ai_retry_base_seconds": 0.01,
        "ai_monthly_call_quota_per_org": 1000,
        "ai_fallback_providers": "",
        "ai_allow_repair_attempt": True,
    }
    base.update(settings_overrides)
    base.setdefault("ai_default_provider", next(iter(providers)))
    service = AiOrchestrationService(settings=Settings(**base), providers=providers)
    app.dependency_overrides[get_ai_service] = lambda: service
    return service
