"""Billing / subscriptions (API_SPECIFICATION §29, Phase 6).

No live billing provider exists — Md has not chosen one. All
provider operations go through the pluggable IBillingProvider; the
only implementation is the labelled `stub` test-mode provider (no
network, no charges, no card data). Endpoints:

- GET  /billing/plans — public catalogue (any member).
- GET  /billing/subscriptions — current (live) subscription; a trial
  is created lazily when the organisation has none.
- POST /billing/subscriptions — start a subscription on a plan
  (owner/billing_admin). When a live subscription already exists this
  changes its plan instead of creating a second live one.
- POST /billing/subscriptions/{id}/change-plan — change plan.
- POST /billing/subscriptions/{id}/cancel — cancel.
- PATCH /billing/subscriptions/{id} — change plan and/or cancel
  (API §29 compatibility).
- GET  /billing/usage — current-period usage vs plan quota.

Every mutation is audited (`subscription` resource). No endpoint
accepts or returns card data or payment tokens.
"""
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.billing import BillingProviderError, get_billing_provider
from app.core.audit import write_audit
from app.core.database import get_db
from app.core.entitlements import (
    get_active_subscription,
    get_or_create_trial_subscription,
    get_plan_limits,
)
from app.core.errors import ApiError
from app.core.security import TenantContext, require_roles, resolve_tenant
from app.models.ai import AiUsageRecord
from app.models.billing import (
    LIVE_SUBSCRIPTION_STATUSES,
    PLAN_KEYS,
    Subscription,
    SubscriptionPlan,
)
from app.models.io_point import IoPoint
from app.models.project import Project
from app.models.user import Membership
from app.schemas.billing import (
    PlanRead,
    SubscriptionChangePlan,
    SubscriptionCreate,
    SubscriptionPatch,
    SubscriptionRead,
    UsageRead,
)

router = APIRouter(prefix="/billing", tags=["billing"])

_READ = Depends(resolve_tenant)
_BILLING_READ = Depends(require_roles("owner", "admin", "billing_admin"))
_BILLING_WRITE = Depends(require_roles("owner", "billing_admin"))


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _month_start(now: datetime) -> datetime:
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def _validate_plan(db: Session, plan_key: str) -> SubscriptionPlan:
    if plan_key not in PLAN_KEYS:
        raise ApiError(400, "validation_error", f"Unknown plan '{plan_key}'",
                       details={"fields": {"plan_key": [f"must be one of {', '.join(PLAN_KEYS)}"]}})
    plan = db.query(SubscriptionPlan).filter_by(key=plan_key, is_active=True).first()
    if plan is None:
        # Catalogue row missing (e.g. pre-seed DB): the plan key is valid
        # but not seeded — fail closed rather than inventing limits.
        raise ApiError(503, "service_unavailable",
                       f"Plan '{plan_key}' is not available (catalogue not seeded)")
    return plan


def _start_subscription(db: Session, ctx: TenantContext, plan: SubscriptionPlan) -> Subscription:
    """Create a live subscription via the billing provider (stub)."""
    provider = get_billing_provider()
    try:
        customer = provider.create_customer(ctx.organisation_id, ctx.organisation.name)
        sub = provider.create_subscription(customer["external_customer_id"], plan.key)
    except BillingProviderError as exc:
        raise ApiError(502, "provider_unavailable", f"Billing provider failed: {exc}") from exc
    now = _utcnow()
    record = Subscription(
        organisation_id=ctx.organisation_id,
        plan_key=plan.key,
        status="trialing" if plan.key == "trial" else "active",
        seats=plan.seats,
        current_period_start=now,
        current_period_end=now + timedelta(days=30),
        trial_ends_at=now + timedelta(days=14) if plan.key == "trial" else None,
        external_subscription_id=sub["external_subscription_id"],
        external_customer_id=customer["external_customer_id"],
        billing_provider=provider.provider_name,
        created_by=ctx.user.id,
    )
    db.add(record)
    db.flush()
    return record


def _audit(db: Session, ctx: TenantContext, action: str, record: Subscription, details: dict) -> None:
    write_audit(db, action=action, resource_type="subscription",
                organisation_id=ctx.organisation_id, user_id=ctx.user.id,
                resource_id=record.id, details=details)


@router.get("/plans", response_model=list[PlanRead])
def list_plans(ctx: TenantContext = _READ, db: Session = Depends(get_db)):
    plans = (
        db.query(SubscriptionPlan)
        .filter_by(is_active=True)
        .order_by(SubscriptionPlan.seats)
        .all()
    )
    return plans


@router.get("/subscriptions", response_model=SubscriptionRead)
def get_current_subscription(ctx: TenantContext = _BILLING_READ, db: Session = Depends(get_db)):
    sub = get_or_create_trial_subscription(db, ctx.organisation_id, ctx.user.id)
    db.commit()
    db.refresh(sub)
    return sub


@router.post("/subscriptions", response_model=SubscriptionRead, status_code=201)
def start_subscription(payload: SubscriptionCreate, ctx: TenantContext = _BILLING_WRITE,
                       db: Session = Depends(get_db)):
    plan = _validate_plan(db, payload.plan_key)
    existing = get_active_subscription(db, ctx.organisation_id)
    if existing is not None:
        if existing.plan_key == plan.key:
            raise ApiError(409, "conflict", f"Organisation already has a live '{plan.key}' subscription",
                           details={"subscription_id": existing.id})
        return _change_plan(db, ctx, existing, plan)
    record = _start_subscription(db, ctx, plan)
    _audit(db, ctx, "create", record, {"plan": plan.key, "status": record.status,
                                        "provider": record.billing_provider})
    db.commit()
    db.refresh(record)
    return record


def _change_plan(db: Session, ctx: TenantContext, record: Subscription,
                 plan: SubscriptionPlan) -> Subscription:
    old_plan = record.plan_key
    record.plan_key = plan.key
    record.seats = plan.seats
    record.status = "trialing" if plan.key == "trial" else "active"
    record.cancelled_at = None
    now = _utcnow()
    record.current_period_start = now
    record.current_period_end = now + timedelta(days=30)
    record.trial_ends_at = now + timedelta(days=14) if plan.key == "trial" else None
    _audit(db, ctx, "update", record, {"event": "plan_change", "old_plan": old_plan,
                                        "new_plan": plan.key})
    db.commit()
    db.refresh(record)
    return record


def _cancel(db: Session, ctx: TenantContext, record: Subscription) -> Subscription:
    if record.status == "cancelled":
        raise ApiError(409, "conflict", "Subscription is already cancelled")
    provider = get_billing_provider()
    if record.external_subscription_id:
        try:
            provider.cancel_subscription(record.external_subscription_id)
        except BillingProviderError:
            # Stub state is per-process; a subscription created before a
            # restart is unknown to the stub. Cancellation is still
            # recorded locally — the stub holds no money.
            pass
    record.status = "cancelled"
    record.cancelled_at = _utcnow()
    _audit(db, ctx, "update", record, {"event": "cancel", "plan": record.plan_key})
    db.commit()
    db.refresh(record)
    return record


def _scoped_subscription(db: Session, ctx: TenantContext, subscription_id: str) -> Subscription:
    record = (
        db.query(Subscription)
        .filter_by(id=subscription_id, organisation_id=ctx.organisation_id)
        .first()
    )
    if record is None:
        raise ApiError(404, "not_found", "Subscription not found")
    return record


@router.post("/subscriptions/{subscription_id}/change-plan", response_model=SubscriptionRead)
def change_plan(subscription_id: str, payload: SubscriptionChangePlan,
                ctx: TenantContext = _BILLING_WRITE, db: Session = Depends(get_db)):
    record = _scoped_subscription(db, ctx, subscription_id)
    if record.status not in LIVE_SUBSCRIPTION_STATUSES:
        raise ApiError(409, "conflict", f"Cannot change plan of a '{record.status}' subscription")
    plan = _validate_plan(db, payload.plan_key)
    if record.plan_key == plan.key:
        raise ApiError(409, "conflict", f"Subscription is already on plan '{plan.key}'")
    return _change_plan(db, ctx, record, plan)


@router.post("/subscriptions/{subscription_id}/cancel", response_model=SubscriptionRead)
def cancel_subscription(subscription_id: str, ctx: TenantContext = _BILLING_WRITE,
                        db: Session = Depends(get_db)):
    record = _scoped_subscription(db, ctx, subscription_id)
    return _cancel(db, ctx, record)


@router.patch("/subscriptions/{subscription_id}", response_model=SubscriptionRead)
def patch_subscription(subscription_id: str, payload: SubscriptionPatch,
                       ctx: TenantContext = _BILLING_WRITE, db: Session = Depends(get_db)):
    record = _scoped_subscription(db, ctx, subscription_id)
    if payload.status is not None and payload.status != "cancelled":
        raise ApiError(400, "validation_error", "Only status 'cancelled' may be set via PATCH",
                       details={"fields": {"status": ["must be 'cancelled'"]}})
    if payload.plan_key is not None:
        if record.status not in LIVE_SUBSCRIPTION_STATUSES:
            raise ApiError(409, "conflict", f"Cannot change plan of a '{record.status}' subscription")
        plan = _validate_plan(db, payload.plan_key)
        if record.plan_key != plan.key:
            record = _change_plan(db, ctx, record, plan)
    if payload.status == "cancelled":
        record = _cancel(db, ctx, record)
    if payload.plan_key is None and payload.status is None:
        raise ApiError(400, "validation_error", "Provide plan_key and/or status",
                       details={"fields": {"plan_key": ["required when status is absent"]}})
    return record


@router.get("/usage", response_model=UsageRead)
def get_usage(ctx: TenantContext = _BILLING_READ, db: Session = Depends(get_db)):
    sub = get_or_create_trial_subscription(db, ctx.organisation_id, ctx.user.id)
    limits = get_plan_limits(db, ctx.organisation_id)
    month_start = _month_start(_utcnow())
    usage_rows = (
        db.query(AiUsageRecord)
        .filter(AiUsageRecord.organisation_id == ctx.organisation_id,
                AiUsageRecord.created_at >= month_start)
        .all()
    )
    ai_calls = len(usage_rows)
    ai_tokens = sum((r.total_tokens or 0) for r in usage_rows)
    cost = sum(float(r.cost_estimate) for r in usage_rows if r.cost_estimate is not None)
    projects_used = (
        db.query(Project).filter_by(organisation_id=ctx.organisation_id)
        .filter(Project.deleted_at.is_(None)).count()
    )
    seats_used = (
        db.query(Membership).filter_by(organisation_id=ctx.organisation_id)
        .filter(Membership.deleted_at.is_(None)).count()
    )
    io_used = (
        db.query(IoPoint).filter_by(organisation_id=ctx.organisation_id)
        .filter(IoPoint.deleted_at.is_(None)).count()
    )
    db.commit()  # persist the lazy trial subscription, if one was created
    return UsageRead(
        plan_key=limits["plan_key"],
        status=sub.status,
        ai_calls=ai_calls,
        ai_calls_quota=limits["ai_calls_per_month"],
        ai_calls_remaining=max(0, limits["ai_calls_per_month"] - ai_calls),
        ai_tokens=ai_tokens,
        cost_estimate=round(cost, 6) if usage_rows else None,
        currency="USD",
        projects_used=projects_used,
        projects_limit=limits["projects"],
        seats_used=seats_used,
        seats_limit=limits["seats"],
        io_points_used=io_used,
        io_points_limit=limits["io_points"],
    )
