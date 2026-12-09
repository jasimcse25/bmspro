"""Billing schemas (API_SPECIFICATION §29, Phase 6)."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class PlanRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    key: str
    name: str
    description: str | None = None
    seats: int
    max_projects: int
    max_io_points: int
    ai_calls_per_month: int
    is_active: bool = True


class SubscriptionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    organisation_id: str
    plan_key: str
    status: str
    seats: int | None = None
    current_period_start: datetime | None = None
    current_period_end: datetime | None = None
    trial_ends_at: datetime | None = None
    cancelled_at: datetime | None = None
    external_subscription_id: str | None = None
    external_customer_id: str | None = None
    billing_provider: str = "stub"
    created_at: datetime
    updated_at: datetime
    created_by: str | None = None


class SubscriptionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan_key: str = Field(min_length=1, max_length=32)


class SubscriptionChangePlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan_key: str = Field(min_length=1, max_length=32)


class SubscriptionPatch(BaseModel):
    """PATCH: change plan and/or cancel. At least one field required."""

    model_config = ConfigDict(extra="forbid")
    plan_key: str | None = None
    status: str | None = None  # only "cancelled" is accepted here


class UsageRead(BaseModel):
    plan_key: str
    status: str
    ai_calls: int
    ai_calls_quota: int
    ai_calls_remaining: int
    ai_tokens: int
    cost_estimate: float | None = None
    currency: str = "USD"
    projects_used: int
    projects_limit: int
    seats_used: int
    seats_limit: int
    io_points_used: int
    io_points_limit: int
