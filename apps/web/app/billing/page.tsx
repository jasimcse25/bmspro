"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ApiError,
  cancelSubscription,
  changePlanSubscription,
  createSubscription,
  getBillingUsage,
  getDashboardSummary,
  getSubscription,
  listMemberships,
  listPlans,
  type Plan,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import {
  BILLING_MANAGE_ROLES,
  BILLING_READ_ROLES,
  isForbiddenError,
  isNotFoundError,
  planDisplayName,
  planKeyOf,
  planLimit,
  planNameOf,
  quotaLabel,
  usagePercent,
  usageState,
  usageStateLabel,
} from "@/lib/phase6";

/**
 * Billing / subscription (Phase 6, API_SPECIFICATION.md §29,
 * DATABASE_SCHEMA.md §13.1, app/models/billing.py PLAN_LIMITS).
 *
 * NO billing provider is connected: the only provider is the labelled
 * `stub` test-mode provider (no network, no charges, no card data).
 * There is no payment UI and no card form anywhere on this page. The
 * banner at the top says so plainly.
 *
 * Real backend behaviour (apps/api/app/api/v1/billing.py):
 * - GET /billing/subscriptions LAZILY CREATES a 14-day trial when the
 *   organisation has none — opening this page creates the trial. The
 *   subscription card says so.
 * - POST /billing/subscriptions {plan_key} starts a subscription, or
 *   changes the plan when a live one already exists.
 * - Plan change / cancel are POST .../change-plan {plan_key} and POST
 *   .../cancel. Every mutation is audited.
 * - GET /billing/usage returns current-period usage WITH the quotas
 *   (ai_calls_quota, projects_limit, seats_limit, io_points_limit).
 *   Project / IO-point / seat counts fall back to the live dashboard
 *   summary and membership list only when the usage response is
 *   unavailable. Plan limits are the SEEDED catalogue (migration 0008):
 *   trial 3 seats / 5 projects / 500 IO / 100 AI calls; starter 5/5/
 *   1000/500; professional 25/25/10000/5000; enterprise 100/100/
 *   100000/50000. NOTE: the seeded trial row (5 projects / 500 IO)
 *   differs from the in-code PLAN_LIMITS fallback in
 *   app/models/billing.py (2 projects / 200 IO) — the UI shows the
 *   seeded catalogue the API returns; the mismatch is recorded in
 *   IMPLEMENTATION_STATUS.md for the backend worker to reconcile.
 *
 * When a billing route answers 404 the page shows an honest "not
 * available yet" state instead of inventing a subscription or a plan
 * catalogue. (With the Phase 6 backend deployed, GET /subscriptions
 * never 404s — the "no subscription yet" branch below is defensive
 * only, for a backend that returns 404 instead of the lazy trial.)
 */

function limitRows(plan: Plan): { label: string; value: string }[] {
  return [
    { label: "Seats", value: String(plan.seats) },
    { label: "Projects", value: String(plan.max_projects) },
    { label: "IO points", value: String(plan.max_io_points) },
    { label: "AI calls / month", value: String(plan.ai_calls_per_month) },
  ];
}

export default function BillingPage() {
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const org = auth.activeOrganisation;
  const orgId = org?.id;
  const role = auth.activeRole;
  const canReadBilling = role !== null && BILLING_READ_ROLES.includes(role as (typeof BILLING_READ_ROLES)[number]);
  const canManageBilling = role !== null && BILLING_MANAGE_ROLES.includes(role as (typeof BILLING_MANAGE_ROLES)[number]);

  const plansQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => listPlans(orgId as string),
    queryKey: ["billing-plans", orgId],
  });
  const subscriptionQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId) && canReadBilling,
    queryFn: () => getSubscription(orgId as string),
    queryKey: ["billing-subscription", orgId],
    retry: false,
  });
  const usageQuery = useQuery({
    // Serialised behind the subscription query on purpose: both
    // endpoints lazily create the trial, and firing them concurrently
    // on a fresh organisation races in the backend (the second insert
    // violates the one-live-subscription unique index → 500). The
    // subscription read creates the trial; usage then reads it.
    enabled: auth.isAuthenticated && Boolean(orgId) && canReadBilling && subscriptionQuery.isSuccess,
    queryFn: () => getBillingUsage(orgId as string),
    queryKey: ["billing-usage", orgId],
    retry: false,
  });
  const summaryQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getDashboardSummary(orgId as string),
    queryKey: ["dashboard-summary", orgId],
  });
  const membersQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => listMemberships(orgId as string, 1, 1),
    queryKey: ["memberships", orgId, "count"],
  });

  const [selectedPlan, setSelectedPlan] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }
  if (!org) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Billing</h1>
        <p className="mt-2 text-sm text-slate-400">
          You do not belong to any organisation yet. Billing is per organisation — join or create one first.
        </p>
      </div>
    );
  }

  const billingApiMissing = isNotFoundError(plansQuery.error);
  const subscriptionMissing = isNotFoundError(subscriptionQuery.error);
  const subscription = subscriptionQuery.data ?? null;
  const usage = usageQuery.data ?? null;
  const plans = plansQuery.data ?? [];
  const currentPlan = subscription
    ? plans.find((p) => planKeyOf(p).toLowerCase() === subscription.plan_key.toLowerCase()) ?? null
    : null;

  const projectsUsed = usage?.projects_used ?? summaryQuery.data?.projects_count ?? null;
  const ioPointsUsed = usage?.io_points_used ?? summaryQuery.data?.io_points_count ?? null;
  const seatsUsed = usage?.seats_used ?? membersQuery.data?.total_items ?? null;
  const aiCallsUsed = usage?.ai_calls ?? null;

  const usageRows: { label: string; used: number | null; limit: number | null }[] = [
    {
      label: "Projects",
      limit: usage?.projects_limit ?? (currentPlan ? planLimit(currentPlan, "max_projects") : null),
      used: projectsUsed,
    },
    {
      label: "IO points",
      limit: usage?.io_points_limit ?? (currentPlan ? planLimit(currentPlan, "max_io_points") : null),
      used: ioPointsUsed,
    },
    {
      label: "AI calls (this period)",
      limit: usage?.ai_calls_quota ?? (currentPlan ? planLimit(currentPlan, "max_ai_calls_per_month") : null),
      used: aiCallsUsed,
    },
    {
      label: "Seats",
      limit: usage?.seats_limit ?? (currentPlan ? planLimit(currentPlan, "max_seats") : null),
      used: seatsUsed,
    },
  ];

  async function refreshBilling() {
    await queryClient.invalidateQueries({ queryKey: ["billing-subscription", orgId] });
    await queryClient.invalidateQueries({ queryKey: ["billing-usage", orgId] });
    await queryClient.invalidateQueries({ queryKey: ["billing-plans", orgId] });
  }

  async function onStart(planKey: string) {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await createSubscription(planKey, orgId as string);
      setMessage(`Subscription started on the ${planDisplayName(planKey)} plan (test mode — no payment taken).`);
      await refreshBilling();
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not start the subscription.");
    } finally {
      setBusy(false);
    }
  }

  async function onChangePlan(planKey: string) {
    if (!subscription) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await changePlanSubscription(subscription.id, planKey, orgId as string);
      setMessage(`Plan changed to ${planDisplayName(planKey)} (test mode — no payment taken).`);
      setSelectedPlan(null);
      await refreshBilling();
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not change the plan.");
    } finally {
      setBusy(false);
    }
  }

  async function onCancel() {
    if (!subscription) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await cancelSubscription(subscription.id, orgId as string);
      setMessage("Subscription cancelled. History is retained; the plan no longer renews.");
      setConfirmCancel(false);
      await refreshBilling();
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not cancel the subscription.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Billing</h1>
      <p className="mt-1 text-sm text-slate-400">
        Subscription and usage for {org.name} — your role here is {role ?? "—"}.
      </p>

      <div className="mt-4 max-w-2xl rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200" role="note">
        Billing provider not connected — test mode. The only provider is the labelled stub provider:
        no payment is taken and no card details are collected anywhere on this page. A subscription
        here only records the plan and its entitlements for this organisation.
      </div>

      {error && <p className="mt-4 max-w-2xl rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">{error}</p>}
      {message && <p className="mt-4 max-w-2xl rounded-md bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200" role="status">{message}</p>}

      {billingApiMissing ? (
        <Card className="mt-6 max-w-2xl">
          <CardHeader>
            <CardTitle>Billing API not available yet</CardTitle>
            <CardDescription>
              This deployment does not expose the billing endpoints yet (GET /billing/plans returned
              404). Subscriptions, usage and the plan catalogue cannot be shown until the Phase 6
              billing API is deployed — nothing on this page is a substitute for it.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="mt-6 grid max-w-2xl gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Current subscription</CardTitle>
              <CardDescription>
                One active subscription per organisation; history is retained on change. A 14-day
                trial is created automatically for organisations without one (the backend creates it
                when this page is first opened).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {subscriptionQuery.isPending && canReadBilling && <p className="text-slate-400">Loading subscription…</p>}
              {!canReadBilling && (
                <p className="text-slate-400">
                  Your role ({role}) cannot view subscription details. Only owner, billing_admin and
                  admin can read the subscription and usage; any member can see the plan catalogue below.
                </p>
              )}
              {canReadBilling && isForbiddenError(subscriptionQuery.error) && (
                <p className="text-amber-300">The API refused subscription access for your role (403).</p>
              )}
              {canReadBilling && subscriptionMissing && (
                <div className="space-y-2">
                  <p className="text-slate-200">No subscription yet for this organisation.</p>
                  <p className="text-slate-400">
                    Start a trial to record a subscription. Test mode — no payment is taken.
                  </p>
                  {canManageBilling ? (
                    <Button disabled={busy} onClick={() => void onStart("trial")}>
                      {busy ? "Starting…" : "Start trial"}
                    </Button>
                  ) : (
                    <p className="text-slate-500">Only an owner or billing_admin can start a subscription.</p>
                  )}
                </div>
              )}
              {subscription && (
                <div className="space-y-2">
                  <p>
                    Plan: <span className="font-medium text-slate-100">{planDisplayName(subscription.plan_key)}</span>{" "}
                    <Badge variant="secondary">{subscription.status}</Badge>
                  </p>
                  {subscription.seats != null && <p>Seats on plan: {subscription.seats}</p>}
                  {subscription.current_period_start && (
                    <p>
                      Current period: {new Date(subscription.current_period_start).toLocaleDateString()}
                      {subscription.current_period_end ? ` – ${new Date(subscription.current_period_end).toLocaleDateString()}` : ""}
                    </p>
                  )}
                  {subscription.trial_ends_at && (
                    <p>Trial ends: {new Date(subscription.trial_ends_at).toLocaleDateString()}</p>
                  )}
                  {subscription.cancelled_at && (
                    <p>Cancelled: {new Date(subscription.cancelled_at).toLocaleDateString()}</p>
                  )}
                  <p className="text-slate-500">
                    Billing provider: {subscription.billing_provider ?? "stub"} (test mode — no live provider, no payment taken).
                  </p>
                  {canManageBilling && subscription.status !== "cancelled" && (
                    <div className="space-y-2 border-t border-slate-800 pt-3">
                      <label className="block text-sm font-medium" htmlFor="change-plan">Change plan</label>
                      <div className="flex flex-wrap gap-2">
                        <select
                          className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm"
                          id="change-plan"
                          onChange={(e) => setSelectedPlan(e.target.value || null)}
                          value={selectedPlan ?? ""}
                        >
                          <option value="">Choose a plan…</option>
                          {plans
                            .map((p) => planKeyOf(p))
                            .filter((k) => k !== subscription.plan_key)
                            .map((k) => (
                              <option key={k} value={k}>{planDisplayName(k)}</option>
                            ))}
                        </select>
                        <Button disabled={!selectedPlan || busy} onClick={() => void onChangePlan(selectedPlan as string)} type="button">
                          {busy ? "Changing…" : "Change plan"}
                        </Button>
                      </div>
                      {!confirmCancel ? (
                        <Button onClick={() => setConfirmCancel(true)} type="button" variant="destructive">
                          Cancel subscription
                        </Button>
                      ) : (
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-amber-300">Cancel this subscription? History is retained, but the plan stops.</span>
                          <Button disabled={busy} onClick={() => void onCancel()} type="button" variant="destructive">
                            {busy ? "Cancelling…" : "Yes, cancel"}
                          </Button>
                          <Button onClick={() => setConfirmCancel(false)} type="button" variant="outline">
                            Keep subscription
                          </Button>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Usage vs quota</CardTitle>
              <CardDescription>
                Current-period usage against the current plan&apos;s published limits. Costs are
                estimates (NULL when the provider/model price is unknown); AI usage is also on the{" "}
                <a className="text-sky-400 hover:underline" href="/ai">AI Gateway</a> page.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {!canReadBilling && (
                <p className="text-slate-400">Usage is visible to owner, billing_admin and admin only.</p>
              )}
              {canReadBilling && usageQuery.isPending && <p className="text-slate-400">Loading usage…</p>}
              {canReadBilling && usageQuery.isError && !isNotFoundError(usageQuery.error) && (
                <p className="text-amber-300">Could not load usage — the API may be unreachable.</p>
              )}
              {canReadBilling && usage && usage.cost_estimate != null && (
                <p>
                  Estimated cost this period: {usage.cost_estimate} {usage.currency ?? "USD"}{" "}
                  <span className="text-slate-500">(estimate only)</span>
                </p>
              )}
              {usageRows.map((row) => {
                const percent = row.used === null ? null : usagePercent(row.used, row.limit);
                const state = row.used === null ? "ok" : usageState(row.used, row.limit);
                const testId = `usage-value-${row.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;
                return (
                  <div key={row.label}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-200">{row.label}</span>
                      <span className="text-slate-400" data-testid={testId}>
                        {row.used === null ? "Not reported" : quotaLabel(row.used, row.limit)}{" "}
                        {row.used !== null && row.limit !== null && (
                          <span className={state === "over" ? "text-red-300" : state === "near" ? "text-amber-300" : "text-slate-500"}>
                            · {usageStateLabel(state)}
                          </span>
                        )}
                      </span>
                    </div>
                    {percent !== null && (
                      <div
                        aria-label={`${row.label} usage ${percent}% of quota`}
                        className="mt-1 h-2 w-full overflow-hidden rounded bg-slate-800"
                        role="progressbar"
                        aria-valuenow={percent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <div
                          className={state === "over" ? "h-full bg-red-400" : state === "near" ? "h-full bg-amber-400" : "h-full bg-sky-400"}
                          style={{ width: `${Math.min(100, percent)}%` }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
              {!subscription && (
                <p className="text-slate-500">Quotas apply once a plan is selected — the limits above come from the current plan.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Plans</CardTitle>
              <CardDescription>
                The plan catalogue for this edition (seeded by the backend — trial, starter,
                professional, enterprise).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {plansQuery.isPending && <p className="text-slate-400">Loading plans…</p>}
              {plansQuery.isError && !billingApiMissing && (
                <p className="text-amber-300">Could not load the plan catalogue — the API may be unreachable.</p>
              )}
              {plansQuery.isSuccess && plans.length === 0 && (
                <p className="text-slate-400">The API returned no plans.</p>
              )}
              {plans.map((plan) => {
                const key = planKeyOf(plan);
                const isCurrent = subscription?.plan_key.toLowerCase() === key.toLowerCase();
                return (
                  <div className="rounded-md border border-slate-800 px-3 py-2" key={key}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-100">
                        {planNameOf(plan)} {isCurrent && <Badge variant="secondary">Current plan</Badge>}
                      </span>
                      {!isCurrent && canManageBilling && (
                        <Button
                          disabled={busy}
                          onClick={() => void (subscription ? onChangePlan(key) : onStart(key))}
                          size="sm"
                          type="button"
                        >
                          {subscription ? `Switch to ${planDisplayName(key)}` : `Select ${planDisplayName(key)}`}
                        </Button>
                      )}
                    </div>
                    {plan.description && <p className="mt-1 text-slate-400">{plan.description}</p>}
                    <ul className="mt-2 space-y-0.5 text-slate-400">
                      {limitRows(plan).map((row) => (
                        <li key={row.label}>
                          {row.label}: <span className="text-slate-200">{row.value}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
