"""AI gateway error taxonomy (AI_PROVIDER_ARCHITECTURE §9).

Adapters translate vendor errors into these categories; the gateway acts
on the taxonomy, not on vendor strings. No error carries credentials,
provider payloads, or full prompts/responses — messages are generic and
safe to return to the client.
"""


class AiError(Exception):
    """Base class for AI gateway errors."""


class NotConfiguredError(AiError):
    """Raised when a provider has no API key / endpoint configured.

    Providers must raise this *before* making any HTTP call, so an
    unconfigured gateway can never accidentally call a real provider.
    """


class AiAuthorisationRequiredError(AiError):
    """Privacy gate (§7): an external provider send was requested without
    organisation consent or a per-request authorisation. No provider call
    is made when this is raised."""


class AiEntitlementError(AiError):
    """The organisation's monthly AI call quota is exceeded (403)."""


class AiValidationError(AiError):
    """Structured provider output failed Pydantic validation (after any
    repair attempt). Nothing invalid is stored."""


class AiCancelledError(AiError):
    """The session was cancelled while a provider call was in flight."""


class AiProviderError(AiError):
    """A provider call failed. `category` is one of the taxonomy values
    in §9; only `transient` and `rate_limited` are retried."""

    CATEGORIES = ("transient", "rate_limited", "auth_error", "invalid_request",
                  "provider_unavailable", "unsupported")

    def __init__(self, message: str, category: str = "provider_unavailable"):
        super().__init__(message)
        if category not in self.CATEGORIES:
            raise ValueError(f"Unknown AI error category: {category}")
        self.category = category

    @property
    def retryable(self) -> bool:
        return self.category in ("transient", "rate_limited")
