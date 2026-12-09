"""Pluggable billing-provider interface (Phase 6).

No live billing provider has been chosen by Md, so there is no real
payment integration in this codebase. The interface defines the
operations the app needs (customer, subscription lifecycle, status);
the only implementation is a labelled test-mode stub that keeps its
state in memory, issues clearly-prefixed fake ids (`stub_cus_…`,
`stub_sub_…`), never touches a network, and never accepts or stores
card data. A future live provider is added by implementing
IBillingProvider and registering it in `get_billing_provider()` —
no billing endpoint changes.
"""
from __future__ import annotations

import itertools
import uuid
from abc import ABC, abstractmethod
from datetime import datetime, timezone


class BillingProviderError(Exception):
    """Raised by a billing provider for a failed billing operation."""


class IBillingProvider(ABC):
    """Billing-provider contract. Test-mode/sandbox semantics only:
    ids are provider-local references, no money moves, no card data."""

    provider_name: str = "base"

    @abstractmethod
    def create_customer(self, organisation_id: str, name: str, email: str | None = None) -> dict:
        """Create (or return) the provider-side customer for an org."""
        ...

    @abstractmethod
    def create_subscription(self, customer_id: str, plan_key: str) -> dict:
        """Start a subscription for a customer on a plan. Returns a dict
        with at least `external_subscription_id` and `status`."""
        ...

    @abstractmethod
    def cancel_subscription(self, external_subscription_id: str) -> dict:
        """Cancel a subscription. Returns a dict with `status`."""
        ...

    @abstractmethod
    def get_subscription_status(self, external_subscription_id: str) -> dict:
        """Current status of a subscription (`status`, `plan_key`)."""
        ...


class StubBillingProvider(IBillingProvider):
    """Labelled no-op/stub implementation (test mode only).

    State lives in memory per process; ids are fake and prefixed
    `stub_`. Nothing is charged, no account is created anywhere, and
    no network call is made. This is the ONLY provider in Phase 6.
    """

    provider_name = "stub"

    def __init__(self) -> None:
        self._customers: dict[str, dict] = {}
        self._subscriptions: dict[str, dict] = {}
        self._counter = itertools.count(1)

    def _next_id(self, prefix: str) -> str:
        return f"{prefix}_{next(self._counter):06d}_{uuid.uuid4().hex[:8]}"

    def create_customer(self, organisation_id: str, name: str, email: str | None = None) -> dict:
        existing = self._customers.get(organisation_id)
        if existing is not None:
            return existing
        customer = {
            "external_customer_id": self._next_id("stub_cus"),
            "organisation_id": organisation_id,
            "name": name,
            "email": email,
            "provider": "stub",
            "test_mode": True,
        }
        self._customers[organisation_id] = customer
        return customer

    def create_subscription(self, customer_id: str, plan_key: str) -> dict:
        sub = {
            "external_subscription_id": self._next_id("stub_sub"),
            "external_customer_id": customer_id,
            "plan_key": plan_key,
            "status": "active",
            "provider": "stub",
            "test_mode": True,
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        self._subscriptions[sub["external_subscription_id"]] = sub
        return sub

    def cancel_subscription(self, external_subscription_id: str) -> dict:
        sub = self._subscriptions.get(external_subscription_id)
        if sub is None:
            raise BillingProviderError(f"Unknown stub subscription '{external_subscription_id}'")
        sub["status"] = "cancelled"
        sub["cancelled_at"] = datetime.now(timezone.utc).isoformat()
        return sub

    def get_subscription_status(self, external_subscription_id: str) -> dict:
        sub = self._subscriptions.get(external_subscription_id)
        if sub is None:
            raise BillingProviderError(f"Unknown stub subscription '{external_subscription_id}'")
        return {"external_subscription_id": external_subscription_id,
                "status": sub["status"], "plan_key": sub["plan_key"],
                "provider": "stub", "test_mode": True}


# Single process-wide stub instance (its state is test-mode only).
_STUB = StubBillingProvider()


def get_billing_provider(name: str | None = None) -> IBillingProvider:
    """Return the configured billing provider.

    Only "stub" exists in Phase 6. Any other name raises — a live
    provider must be implemented and registered here deliberately,
    never silently substituted.
    """
    from app.core.config import get_settings

    wanted = (name or get_settings().billing_provider or "stub").strip().lower()
    if wanted == "stub":
        return _STUB
    raise BillingProviderError(
        f"Billing provider '{wanted}' is not implemented. Only the 'stub' "
        "test-mode provider exists in Phase 6; no live billing provider "
        "has been chosen."
    )
