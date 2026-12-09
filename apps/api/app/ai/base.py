"""Abstract AI provider interface (Phase 1 skeleton).

All methods are async. Concrete providers raise NotConfiguredError when
they have no credentials/endpoint; otherwise they call their provider API.
No method may make a real call without credentials.
"""
from abc import ABC, abstractmethod
from typing import Any


class IAiProvider(ABC):
    name: str = "base"

    @property
    @abstractmethod
    def configured(self) -> bool:
        """True only when the provider has everything it needs to call its API."""

    @abstractmethod
    async def check_health(self) -> dict[str, Any]:
        """Lightweight health report; must not require a billable call."""

    @abstractmethod
    async def generate_text(self, prompt: str, **kwargs: Any) -> str:
        ...

    @abstractmethod
    async def generate_structured_output(self, prompt: str, schema: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
        ...

    @abstractmethod
    async def analyse_document(self, content: bytes, filename: str, **kwargs: Any) -> dict[str, Any]:
        ...

    @abstractmethod
    async def review_engineering_requirements(self, requirements: str, **kwargs: Any) -> dict[str, Any]:
        ...

    @abstractmethod
    async def explain_engineering_issue(self, issue: str, context: str | None = None, **kwargs: Any) -> str:
        ...
