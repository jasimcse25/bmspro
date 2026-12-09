"""Plan entitlements (Phase 6).

Server-side enforcement of the plan catalogue: every limit check
raises 403 `entitlement_required` when exceeded, even for an owner
(TENANT_SECURITY_DESIGN §3.3). Limits come from the organisation's
live subscription + its plan row; an organisation with no subscription
is treated as the `trial` plan (a trial subscription is created lazily
by the billing endpoints). When no plan row exists at all (e.g. a
fresh database before migration 0008's seed), the in-code
PLAN_LIMITS catalogue is the fallback — the limits are identical to
the seeded rows.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.models.billing import (
    LIVE_SUBSCRIPTION_STATUSES,
    PLAN_LIMITS,
    Subscription,
    SubscriptionPlan,
)
from app.models.io_point import IoPoint
from app.models.project import Project
from app.models.user import Membership


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def get_active_subscription(db: Session, organisation_id: str) -> Subscription | None:
    return (
        db.query(Subscription)
        .filter(
            Subscription.organisation_id == organisation_id,
            Subscription.status.in_(LIVE_SUBSCRIPTION_STATUSES),
        )
        .order_by(Subscription.created_at.desc())
        .first()
    )


def get_plan_limits(db: Session, organisation_id: str) -> dict:
    """Effective limits for an organisation: {seats, projects,
    io_points, ai_calls_per_month, plan_key}."""
    sub = get_active_subscription(db, organisation_id)
    plan_key = sub.plan_key if sub else "trial"
    plan = db.query(SubscriptionPlan).filter_by(key=plan_key, is_active=True).first()
    if plan is not None:
        return {
            "plan_key": plan.key,
            "seats": plan.seats,
            "projects": plan.max_projects,
            "io_points": plan.max_io_points,
            "ai_calls_per_month": plan.ai_calls_per_month,
        }
    limits = dict(PLAN_LIMITS.get(plan_key, PLAN_LIMITS["trial"]))
    limits["plan_key"] = plan_key
    return limits


def get_latest_subscription(db: Session, organisation_id: str) -> Subscription | None:
    """Most recent subscription of any status (live, cancelled, expired)."""
    return (
        db.query(Subscription)
        .filter_by(organisation_id=organisation_id)
        .order_by(Subscription.created_at.desc(), Subscription.id.desc())
        .first()
    )


def get_or_create_trial_subscription(db: Session, organisation_id: str,
                                     user_id: str | None = None) -> Subscription:
    """Return the organisation's subscription, creating a 14-day trial
    when none exists. The trial is the default plan for every new
    organisation; it is created lazily so organisations created before
    Phase 6 also get one. Caller commits.

    Coordinator fix (Phase 6, 2026-12-09) — two behaviours corrected:
    1. If ANY subscription exists (including cancelled/expired), it is
       returned instead of a fresh trial. Previously a cancelled
       subscription was followed by a silently re-created trial on the
       next GET, so "cancel" never stuck visibly.
    2. The create is race-safe: two concurrent first requests used to
       both pass the SELECT and then 500 on the partial unique index
       on live subscriptions. On IntegrityError the session is rolled
       back and the winning row is returned instead.
    """
    latest = get_latest_subscription(db, organisation_id)
    if latest is not None:
        return latest
    now = _utcnow()
    sub = Subscription(
        organisation_id=organisation_id,
        plan_key="trial",
        status="trialing",
        seats=PLAN_LIMITS["trial"]["seats"],
        current_period_start=now,
        current_period_end=now + timedelta(days=14),
        trial_ends_at=now + timedelta(days=14),
        billing_provider="stub",
        created_by=user_id,
    )
    db.add(sub)
    try:
        db.flush()
    except IntegrityError:
        # Concurrent first request won the race; return its row.
        db.rollback()
        latest = get_latest_subscription(db, organisation_id)
        if latest is not None:
            return latest
        raise
    return sub


def _deny(what: str, used: int, limit: int, plan_key: str) -> None:
    raise ApiError(
        403,
        "entitlement_required",
        f"Plan limit exceeded: {what} ({used}/{limit} used on plan '{plan_key}'). "
        "Change plan to raise the limit.",
        details={"limit": what, "used": used, "plan_limit": limit, "plan": plan_key},
    )


def check_project_limit(db: Session, organisation_id: str) -> None:
    limits = get_plan_limits(db, organisation_id)
    used = (
        db.query(Project)
        .filter_by(organisation_id=organisation_id)
        .filter(Project.deleted_at.is_(None))
        .count()
    )
    if used >= limits["projects"]:
        _deny("projects", used, limits["projects"], limits["plan_key"])


def check_io_point_limit(db: Session, organisation_id: str, additional: int = 1) -> None:
    limits = get_plan_limits(db, organisation_id)
    used = (
        db.query(IoPoint)
        .filter_by(organisation_id=organisation_id)
        .filter(IoPoint.deleted_at.is_(None))
        .count()
    )
    if used + additional > limits["io_points"]:
        _deny("io_points", used, limits["io_points"], limits["plan_key"])


def check_seat_limit(db: Session, organisation_id: str) -> None:
    limits = get_plan_limits(db, organisation_id)
    used = (
        db.query(Membership)
        .filter_by(organisation_id=organisation_id)
        .filter(Membership.deleted_at.is_(None))
        .count()
    )
    if used >= limits["seats"]:
        _deny("seats", used, limits["seats"], limits["plan_key"])
