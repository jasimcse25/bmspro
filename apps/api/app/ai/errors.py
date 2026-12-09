"""AI gateway errors."""


class AiError(Exception):
    """Base class for AI gateway errors."""


class NotConfiguredError(AiError):
    """Raised when a provider has no API key / endpoint configured.

    Providers must raise this *before* making any HTTP call, so an
    unconfigured gateway can never accidentally call a real provider.
    """
