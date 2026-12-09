/**
 * Phase 6 helpers (pure, unit-tested in lib/__tests__/phase6.test.ts).
 *
 * Billing / subscription display, usage-vs-quota maths, Edge Connector
 * foundations display, deployment-config display (never secrets), and
 * audit-log filter helpers.
 *
 * Nothing here renders demo data as real: plan limits come from the
 * plan objects the API returns (`GET /api/v1/billing/plans`); when the
 * API publishes no limit for a quantity the UI says so instead of
 * inventing one. The static hardening/RLS statements in
 * `SECURITY_OVERVIEW` are the facts recorded in IMPLEMENTATION_STATUS.md
 * (Phase 5 verification) — they are labelled as documented state on the
 * security page, not presented as a live probe.
 */

import { ApiError, type Plan } from "@/lib/api";

/** Plan catalogue keys, in upgrade order (API_SPECIFICATION.md §29, DATABASE_SCHEMA.md §13.1). */
export const PLAN_ORDER = ["trial", "starter", "professional", "enterprise"] as const;
export type PlanKey = (typeof PLAN_ORDER)[number];

/** Audit actions (DATABASE_SCHEMA.md §1.2 — the audit_action enum). */
export const AUDIT_ACTIONS = [
  "create",
  "read",
  "update",
  "delete",
  "login",
  "logout",
  "export",
  "ai_call",
  "role_change",
  "entitlement_change",
  "restore",
] as const;

/** Roles that may manage billing (API_SPECIFICATION.md §29). */
export const BILLING_MANAGE_ROLES = ["owner", "billing_admin"] as const;
/** Roles that may read the subscription and usage (API_SPECIFICATION.md §29). */
export const BILLING_READ_ROLES = ["owner", "billing_admin", "admin"] as const;
/** Roles that may read the audit log (API_SPECIFICATION.md §31). */
export const AUDIT_READ_ROLES = ["owner", "admin"] as const;

/** True when the error is a 404 — the API route (or the resource) does not exist in this deployment. */
export function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** True when the error is a 403 — the caller's role may not use that endpoint. */
export function isForbiddenError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

export function planDisplayName(key: string): string {
  switch (key.toLowerCase()) {
    case "trial":
      return "Trial";
    case "starter":
      return "Starter";
    case "professional":
      return "Professional";
    case "enterprise":
      return "Enterprise";
    default:
      return key;
  }
}

/** The plan's key, tolerating the backend's field naming (`key`, `plan`, `id`, then `name`). */
export function planKeyOf(plan: Plan): string {
  const p = plan as unknown as Record<string, unknown>;
  const key = p.key ?? p.plan ?? p.id ?? p.name;
  return typeof key === "string" ? key : "unknown";
}

/** The plan's display name, preferring an explicit `name` over the key. */
export function planNameOf(plan: Plan): string {
  return plan.name ?? planDisplayName(planKeyOf(plan));
}

/**
 * One numeric limit from a plan. The real API returns flat fields
 * (seats, max_projects, max_io_points, ai_calls_per_month — see
 * PlanSchema); a `limits` object is tolerated as a fallback for
 * forward compatibility. Returns null when the plan publishes no
 * limit for that quantity (the UI must say so, never invent one).
 */
export function planLimit(plan: Plan, key: string): number | null {
  const flat: Record<string, unknown> = {
    max_ai_calls_per_month: plan.ai_calls_per_month,
    max_io_points: plan.max_io_points,
    max_projects: plan.max_projects,
    max_seats: plan.seats,
  };
  const flatValue = flat[key];
  if (typeof flatValue === "number" && Number.isFinite(flatValue) && flatValue >= 0) return flatValue;
  const limits = plan.limits;
  if (!limits || typeof limits !== "object") return null;
  const value: unknown = (limits as Record<string, unknown>)[key];
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  return null;
}

export function formatLimit(limit: number | null): string {
  return limit === null ? "No limit published" : String(limit);
}

/** Usage as a percentage of the quota, or null when no quota is published. */
export function usagePercent(used: number, limit: number | null): number | null {
  if (limit === null || limit <= 0) return null;
  return Math.round((used / limit) * 100);
}

/** "used / limit" label, or "used (no limit published)" when there is no quota. */
export function quotaLabel(used: number, limit: number | null): string {
  return limit === null ? `${used} (no limit published)` : `${used} / ${limit}`;
}

export type UsageState = "ok" | "near" | "over";

/** Usage state for the progress display: over quota, near (≥80%), or ok. */
export function usageState(used: number, limit: number | null): UsageState {
  if (limit === null) return "ok";
  if (used >= limit) return "over";
  if (used / limit >= 0.8) return "near";
  return "ok";
}

export function usageStateLabel(state: UsageState): string {
  switch (state) {
    case "over":
      return "Over quota";
    case "near":
      return "Near quota";
    default:
      return "Within quota";
  }
}

/** Short human-readable relative time ("3m ago", "2h ago", "5d ago"), or "—" for null. */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

// ---------------------------------------------------------- deployment config

/** Key names that must never be displayed, even if an API ever returned them. */
const SECRET_LIKE = /(key|secret|token|password|credential|dsn|private|database|connection_string)/i;

/**
 * Display value for one deployment-config entry. Secret-like keys are
 * never rendered — they show only that a value is configured via the
 * environment. Exception: `*_ref` fields are references BY NAME ONLY
 * (the deployment-config API validates them as plain names and rejects
 * anything that looks like a secret or URL), so those names are safe to
 * show. Non-secret values are shown as-is; null/undefined means
 * "not set". This is defence-in-depth: the deployment-config API must
 * never return a secret in the first place.
 */
export function deploymentDisplayValue(key: string, value: unknown): string {
  if (key.endsWith("_ref")) {
    if (value === null || value === undefined || value === "") return "Not set";
    return String(value);
  }
  if (SECRET_LIKE.test(key)) return "Configured via environment — value never shown";
  if (value === null || value === undefined || value === "") return "Not set";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** True when a deployment-config key is secret-like and must never be rendered. */
export function isSecretLikeKey(key: string): boolean {
  if (key.endsWith("_ref")) return false;
  return SECRET_LIKE.test(key);
}

// ---------------------------------------------------------- edge connectors

export function connectorHealthLabel(status: string | null | undefined): string {
  switch ((status ?? "").toLowerCase()) {
    case "registered":
      return "Registered — never connected";
    case "active":
      return "Active";
    case "healthy":
      return "Healthy";
    case "degraded":
      return "Degraded";
    case "offline":
      return "Offline";
    case "revoked":
      return "Revoked";
    case "never_seen":
    case "never-seen":
      return "Never seen";
    case "unknown":
    case "":
      return "Unknown";
    default:
      return status ?? "Unknown";
  }
}

/** Roles that may register an Edge Connector (deployment.py _WRITE). */
export const EDGE_CONNECTOR_REGISTER_ROLES = ["owner", "admin", "engineer"] as const;
/** Roles that may report connector health (deployment.py _WRITE). */
export const EDGE_CONNECTOR_HEALTH_ROLES = ["owner", "admin", "engineer"] as const;

/**
 * True when an audit record is a connector health report: the backend
 * writes action=update, resource_type=edge_connector,
 * details={event: "health_report", status} on every POST .../health.
 * Health history on the connector detail page is these records.
 */
export function isHealthReportAudit(record: {
  action: string;
  resource_type: string;
  details?: Record<string, unknown>;
}): boolean {
  return (
    record.action === "update" &&
    record.resource_type === "edge_connector" &&
    record.details?.event === "health_report"
  );
}

// ---------------------------------------------------------- audit log

export type AuditFilter = {
  action?: string;
  resource_type?: string;
  resource_id?: string;
  user_id?: string;
};

/** Query string for GET /audit from the filter form (empty values omitted). */
export function buildAuditQuery(filter: AuditFilter, page: number, pageSize: number): string {
  const params = new URLSearchParams();
  params.set("page", String(page));
  params.set("page_size", String(pageSize));
  if (filter.action) params.set("action", filter.action);
  if (filter.resource_type) params.set("resource_type", filter.resource_type);
  if (filter.resource_id) params.set("resource_id", filter.resource_id);
  if (filter.user_id) params.set("user_id", filter.user_id);
  return params.toString();
}

// ---------------------------------------------------------- security overview

/**
 * Documented auth-hardening state (API_SPECIFICATION.md §33,
 * TENANT_SECURITY_DESIGN.md §5.3, IMPLEMENTATION_STATUS.md Phases 1–2).
 * These are configuration facts recorded in the docs — the security page
 * labels the section as such; it is not a live probe of the backend.
 */
export const AUTH_HARDENING_ITEMS: { label: string; detail: string }[] = [
  {
    detail:
      "Access tokens live 15 minutes; refresh tokens rotate (single-use, stored only as SHA-256 hashes) and are revoked on logout and on organisation switch.",
    label: "JWT: 15-minute access tokens, rotating refresh tokens",
  },
  {
    detail:
      "Tokens are set by the Next.js proxy as httpOnly cookies (bmspro_access / bmspro_refresh, SameSite=Lax, Secure in production). The browser never holds token material and nothing is kept in localStorage.",
    label: "httpOnly-cookie token storage (no localStorage)",
  },
  {
    detail:
      "Login: 5 attempts/minute per IP and per account; register: 10 attempts/hour per IP. Exceeding a limit returns 429 rate_limited with a Retry-After header.",
    label: "Auth rate limits (login 5/min, register 10/hour)",
  },
  {
    detail:
      "The limiter is per-process (in-memory) — in a multi-process deployment each process has its own counters, so the limit is approximate. A Redis-backed limiter is a Phase 6 deployment item.",
    label: "Rate limiter is per-process only (known limitation)",
  },
  {
    detail:
      "Unknown email and wrong password return the identical 401, so login does not reveal whether an email is registered. No password reset exists yet (no email sending).",
    label: "Identical 401 for unknown email / wrong password",
  },
];

/**
 * Documented RLS/isolation state (IMPLEMENTATION_STATUS.md Phase 5).
 * Shown when the security-status API is not available in this deployment.
 */
export const RLS_DOCUMENTED_STATEMENT: { label: string; detail: string }[] = [
  {
    detail:
      "39 tables, 38 RLS policies — verified present on real PostgreSQL 16.16 in Phase 5 (migration 0007). Migration 0008 adds one policy each for subscriptions, deployment_configs, edge_connectors and edge_connector_commands (42 total); the 0008 policies' presence on Postgres has not been verified by this frontend worker. Every tenant query also filters by organisation_id in application code; RLS is defence-in-depth, not the only control.",
    label: "RLS policies present (38 verified in Phase 5; +4 in migration 0008)",
  },
  {
    detail:
      "All Postgres checks ran as the table owner, which bypasses RLS without FORCE RLS. A non-owner enforcement check (T-11/T-12) has NOT been run in this environment.",
    label: "RLS enforcement by a non-owner role: NOT verified here",
  },
  {
    detail:
      "The application role is the table owner in the current deployment model, so FORCE RLS is off. Phase 6 decided deliberately NOT to enable it (migration 0008): enabling FORCE RLS for the owner would break bootstrap flows — registration inserts an organisation before any tenant context exists. A separate application role is future work, recorded explicitly.",
    label: "FORCE ROW LEVEL SECURITY: OFF (deliberate Phase 6 decision)",
  },
  {
    detail:
      "HTTP isolation tests are green on SQLite (156 backend tests in Phase 5, incl. cross-org 404 for every resource type). The isolation suite is re-run in CI on every change.",
    label: "Application-level isolation tests: green (SQLite)",
  },
];
