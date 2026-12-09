"""Billing models (DATABASE_SCHEMA §13, Phase 6).

`subscription_plans` is the seeded plan catalogue (global reference
data — no `organisation_id`; see the migration note). `subscriptions`
is the per-organisation subscription record (Phase 0 §13.1 called it
`subscription_records`; the implemented table is `subscriptions`,
matching API §29). At most one record per organisation may be in a
live status (trialing/active/past_due) — partial unique index in
migration 0008. No card data, no payment tokens, no provider secrets
are stored anywhere in these tables.
"""
from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import TimestampedBase

# Conservative documented catalogue (see docs/DATABASE_SCHEMA.md §13.2
# and the seed rows in migration 0008). Limits are per organisation.
PLAN_KEYS = ("trial", "starter", "professional", "enterprise")

PLAN_LIMITS: dict[str, dict[str, int]] = {
    "trial": {"seats": 3, "projects": 5, "io_points": 500, "ai_calls_per_month": 100},
    "starter": {"seats": 5, "projects": 5, "io_points": 1000, "ai_calls_per_month": 500},
    "professional": {"seats": 25, "projects": 25, "io_points": 10000, "ai_calls_per_month": 5000},
    "enterprise": {"seats": 100, "projects": 100, "io_points": 100000, "ai_calls_per_month": 50000},
}

SUBSCRIPTION_STATUSES = ("trialing", "active", "past_due", "cancelled", "expired")
# Statuses that count as "live" for the one-live-subscription rule.
LIVE_SUBSCRIPTION_STATUSES = ("trialing", "active", "past_due")


class SubscriptionPlan(TimestampedBase):
    __tablename__ = "subscription_plans"

    key: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    seats: Mapped[int] = mapped_column(Integer, nullable=False)
    max_projects: Mapped[int] = mapped_column(Integer, nullable=False)
    max_io_points: Mapped[int] = mapped_column(Integer, nullable=False)
    ai_calls_per_month: Mapped[int] = mapped_column(Integer, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # NOTE on booleans: this column uses a Python-side default only —
    # no server default at all. The Phase 4 bug was
    # `server_default=sa.text("0")` on Boolean columns (SQLite tolerates
    # 0, Postgres does not); migration 0008 contains no text "0"/"1"
    # boolean server default anywhere (asserted by test_rls.py).


class Subscription(TimestampedBase):
    __tablename__ = "subscriptions"

    # One live subscription per organisation (migration 0008). Declared
    # here too so create_all test databases enforce it — coordinator fix
    # (Phase 6): the index previously lived only in the migration, so the
    # SQLite test DB silently allowed duplicate live rows and the
    # IntegrityError race guard in get_or_create_trial_subscription could
    # never trigger there.
    __table_args__ = (
        Index("uq_subscriptions_one_live_per_org", "organisation_id", unique=True,
              postgresql_where=text("status IN ('trialing','active','past_due')"),
              sqlite_where=text("status IN ('trialing','active','past_due')")),
    )

    organisation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    plan_key: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="trialing")
    seats: Mapped[int | None] = mapped_column(Integer, nullable=True)
    current_period_start: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    current_period_end: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    trial_ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    external_subscription_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    external_customer_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    billing_provider: Mapped[str] = mapped_column(String(32), nullable=False, default="stub")
    subscription_metadata: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # No soft-delete: subscription history is retained; cancellation /
    # expiry is a status change (DATABASE_SCHEMA §13.1).
