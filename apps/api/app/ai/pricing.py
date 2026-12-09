"""AI usage price table (AI_PROVIDER_ARCHITECTURE §11).

Prices are **estimates in USD per 1,000,000 tokens** (input, output),
used only to compute `cost_estimate` on usage rows. They are labelled
estimates, not invoices, and must be updated when a provider changes
prices. A deployment may override the whole table with the
`AI_PRICE_TABLE_JSON` env var (same shape). Unknown provider/model
pairs have no price and produce a NULL cost estimate — never a made-up
number.

The figures below are the list prices published by the providers as of
Phase 3 (Dec 2026); they are a starting point for estimates only.
"""
import json

from app.core.config import get_settings

# (input USD per 1M tokens, output USD per 1M tokens)
_DEFAULT_PRICES: dict[str, dict[str, tuple[float, float]]] = {
    "openai": {
        "gpt-4o-mini": (0.15, 0.60),
        "gpt-4o": (2.50, 10.00),
    },
    "anthropic": {
        "claude-sonnet-4-5": (3.00, 15.00),
        "claude-haiku-4-5": (1.00, 5.00),
    },
    "gemini": {
        "gemini-2.0-flash": (0.10, 0.40),
        "gemini-2.5-pro": (1.25, 10.00),
    },
    # A self-hosted local endpoint has no per-token provider price.
    "local": {
        "local-model": (0.0, 0.0),
    },
}

CURRENCY = "USD"


def price_table() -> dict[str, dict[str, tuple[float, float]]]:
    """The active price table: env override if set and valid, else default."""
    override = get_settings().ai_price_table_json.strip()
    if not override:
        return _DEFAULT_PRICES
    try:
        parsed = json.loads(override)
        table: dict[str, dict[str, tuple[float, float]]] = {}
        for provider, models in parsed.items():
            table[provider] = {m: (float(p[0]), float(p[1])) for m, p in models.items()}
        return table
    except (ValueError, TypeError, KeyError, IndexError):
        return _DEFAULT_PRICES


def estimate_cost(provider: str, model: str, prompt_tokens: int | None,
                  completion_tokens: int | None) -> tuple[float | None, str | None]:
    """Estimated cost for one call, or (None, None) when the price is unknown.

    A local provider reports 0.0 (no per-token charge). Unknown
    provider/model pairs return None — the usage row records a NULL
    estimate rather than a fabricated price.
    """
    if prompt_tokens is None and completion_tokens is None:
        return None, None
    prices = price_table().get(provider, {})
    pair = prices.get(model)
    if pair is None:
        # A local-model name that is not in the table is still free.
        if provider == "local":
            return 0.0, CURRENCY
        return None, None
    prompt_tokens = prompt_tokens or 0
    completion_tokens = completion_tokens or 0
    cost = (prompt_tokens * pair[0] + completion_tokens * pair[1]) / 1_000_000
    return round(cost, 6), CURRENCY
