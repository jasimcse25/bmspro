import { describe, expect, it } from "vitest";
import {
  ApiError,
  AuditRecordSchema,
  BillingUsageSchema,
  DeploymentConfigSchema,
  EdgeConnectorCommandSchema,
  EdgeConnectorSchema,
  PlanSchema,
  SecurityStatusSchema,
  SubscriptionSchema,
  listResponseSchema,
  pageSchema,
} from "../api";
import {
  AUDIT_ACTIONS,
  AUTH_HARDENING_ITEMS,
  RLS_DOCUMENTED_STATEMENT,
  buildAuditQuery,
  connectorHealthLabel,
  deploymentDisplayValue,
  isForbiddenError,
  isHealthReportAudit,
  isNotFoundError,
  isSecretLikeKey,
  planDisplayName,
  planKeyOf,
  planLimit,
  planNameOf,
  quotaLabel,
  timeAgo,
  usagePercent,
  usageState,
} from "../phase6";

describe("Phase 6 billing schemas (real backend shapes, apps/api/app/schemas/billing.py)", () => {
  it("parses a subscription in the real shape (plan_key, billing_provider)", () => {
    const parsed = SubscriptionSchema.safeParse({
      billing_provider: "stub",
      cancelled_at: null,
      created_at: "2026-12-09T10:00:00Z",
      current_period_end: "2027-01-09T10:00:00Z",
      current_period_start: "2026-12-09T10:00:00Z",
      external_customer_id: "stub_cus_1",
      external_subscription_id: "stub_sub_1",
      id: "sub-1",
      organisation_id: "org-1",
      plan_key: "professional",
      seats: 25,
      status: "active",
      trial_ends_at: null,
      updated_at: "2026-12-09T10:00:00Z",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.plan_key).toBe("professional");
      expect(parsed.data.billing_provider).toBe("stub");
    }
    // The Phase 0 spec's `plan` field is NOT the contract — it must not parse as a plan key.
    expect(SubscriptionSchema.safeParse({ id: "x", organisation_id: "o", plan: "starter", status: "active" }).success).toBe(false);
  });

  it("parses billing usage with quotas in the real shape", () => {
    const parsed = BillingUsageSchema.safeParse({
      ai_calls: 120,
      ai_calls_quota: 5000,
      ai_calls_remaining: 4880,
      ai_tokens: 45000,
      cost_estimate: null,
      currency: "USD",
      io_points_limit: 10000,
      io_points_used: 12,
      plan_key: "professional",
      projects_limit: 25,
      projects_used: 2,
      seats_limit: 25,
      seats_used: 3,
      status: "active",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.ai_calls_quota).toBe(5000);
      expect(parsed.data.projects_limit).toBe(25);
    }
  });

  it("parses a plan with flat limit fields (no limits object)", () => {
    const parsed = PlanSchema.safeParse({
      ai_calls_per_month: 5000,
      description: "For growing teams.",
      id: "plan-1",
      is_active: true,
      key: "professional",
      max_io_points: 10000,
      max_projects: 25,
      name: "Professional",
      seats: 25,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.max_projects).toBe(25);
      expect(parsed.data.seats).toBe(25);
    }
  });

  it("parses plan lists as a bare array (the real GET /billing/plans shape)", () => {
    const plan = {
      ai_calls_per_month: 500,
      id: "plan-1",
      key: "starter",
      max_io_points: 1000,
      max_projects: 5,
      name: "Starter",
      seats: 5,
    };
    expect(listResponseSchema(PlanSchema).safeParse([plan]).success).toBe(true);
  });
});

describe("Phase 6 plan / usage helpers", () => {
  it("resolves plan keys and display names", () => {
    expect(planKeyOf({ key: "professional" } as never)).toBe("professional");
    expect(planKeyOf({ plan: "starter" } as never)).toBe("starter");
    expect(planNameOf({ key: "enterprise" } as never)).toBe("Enterprise");
    expect(planNameOf({ key: "starter", name: "Starter (custom)" } as never)).toBe("Starter (custom)");
    expect(planDisplayName("trial")).toBe("Trial");
    expect(planDisplayName("custom-plan")).toBe("custom-plan");
  });

  it("reads numeric limits from the flat plan fields", () => {
    const plan = PlanSchema.parse({
      ai_calls_per_month: 5000,
      id: "plan-1",
      key: "professional",
      max_io_points: 10000,
      max_projects: 25,
      name: "Professional",
      seats: 25,
    });
    expect(planLimit(plan, "max_projects")).toBe(25);
    expect(planLimit(plan, "max_io_points")).toBe(10000);
    expect(planLimit(plan, "max_ai_calls_per_month")).toBe(5000);
    expect(planLimit(plan, "max_seats")).toBe(25);
    expect(planLimit(plan, "max_unknown_thing")).toBe(null);
  });

  it("computes usage percent / labels / state", () => {
    expect(usagePercent(5, 10)).toBe(50);
    expect(usagePercent(0, 10)).toBe(0);
    expect(usagePercent(5, null)).toBe(null);
    expect(quotaLabel(5, 10)).toBe("5 / 10");
    expect(quotaLabel(5, null)).toBe("5 (no limit published)");
    expect(usageState(5, 10)).toBe("ok");
    expect(usageState(8, 10)).toBe("near");
    expect(usageState(10, 10)).toBe("over");
    expect(usageState(12, 10)).toBe("over");
    expect(usageState(5, null)).toBe("ok");
  });
});

describe("Phase 6 error helpers", () => {
  it("identifies 404 (route/resource missing) and 403 (role refused)", () => {
    expect(isNotFoundError(new ApiError("x", 404))).toBe(true);
    expect(isNotFoundError(new ApiError("x", 403))).toBe(false);
    expect(isNotFoundError(new Error("x"))).toBe(false);
    expect(isForbiddenError(new ApiError("x", 403))).toBe(true);
    expect(isForbiddenError(new ApiError("x", 404))).toBe(false);
  });
});

describe("Phase 6 deployment-config display (never secrets)", () => {
  it("masks secret-like keys, shows *_ref names (validated plain names), shows ordinary values", () => {
    expect(deploymentDisplayValue("database_url", "postgres://x")).toBe(
      "Configured via environment — value never shown",
    );
    expect(deploymentDisplayValue("GOOGLE_API_KEY", "AIza-real-looking")).toBe(
      "Configured via environment — value never shown",
    );
    expect(deploymentDisplayValue("s3_secret_key", "abc")).toBe(
      "Configured via environment — value never shown",
    );
    // *_ref fields are references by name only — the API rejects secrets/URLs in them.
    expect(deploymentDisplayValue("database_ref", "bmspro-prod")).toBe("bmspro-prod");
    expect(deploymentDisplayValue("ai_credentials_ref", "gemini-prod-key-ref")).toBe("gemini-prod-key-ref");
    expect(deploymentDisplayValue("edition", "saas")).toBe("saas");
    expect(deploymentDisplayValue("backup_schedule_cron", "0 2 * * *")).toBe("0 2 * * *");
    expect(deploymentDisplayValue("backup_retention_days", 30)).toBe("30");
    expect(deploymentDisplayValue("something", null)).toBe("Not set");
    expect(deploymentDisplayValue("something", undefined)).toBe("Not set");
    expect(isSecretLikeKey("jwt_secret")).toBe(true);
    expect(isSecretLikeKey("database_ref")).toBe(false);
    expect(isSecretLikeKey("edition")).toBe(false);
  });

  it("parses a deployment-config response in the real shape", () => {
    const parsed = DeploymentConfigSchema.safeParse({
      ai_credentials_ref: "gemini-prod",
      backup_retention_days: 30,
      backup_schedule_cron: "0 2 * * *",
      created_at: "2026-12-09T10:00:00Z",
      database_ref: "bmspro-prod",
      edition: "saas",
      id: "cfg-1",
      notes: null,
      organisation_id: "org-1",
      redis_ref: "bmspro-redis",
      storage_bucket_ref: "bmspro-saas",
      updated_at: "2026-12-09T10:00:00Z",
    });
    expect(parsed.success).toBe(true);
  });
});

describe("Phase 6 edge connector helpers", () => {
  it("labels connector health states (real statuses: registered/active/offline/revoked)", () => {
    expect(connectorHealthLabel("registered")).toBe("Registered — never connected");
    expect(connectorHealthLabel("active")).toBe("Active");
    expect(connectorHealthLabel("offline")).toBe("Offline");
    expect(connectorHealthLabel("revoked")).toBe("Revoked");
    expect(connectorHealthLabel(undefined)).toBe("Unknown");
  });

  it("formats last-seen times", () => {
    expect(timeAgo(null)).toBe("—");
    expect(timeAgo(undefined)).toBe("—");
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    expect(timeAgo(twoHoursAgo)).toBe("2h ago");
  });

  it("parses connector and command shapes", () => {
    expect(
      EdgeConnectorSchema.safeParse({
        allowlist: ["bacnet:read"],
        created_at: "2026-12-09T10:00:00Z",
        id: "conn-1",
        last_health: null,
        last_seen_at: null,
        name: "Riverside gateway",
        organisation_id: "org-1",
        outbound_only: true,
        read_only: true,
        status: "registered",
        updated_at: "2026-12-09T10:00:00Z",
      }).success,
    ).toBe(true);
    expect(
      EdgeConnectorCommandSchema.safeParse({
        command: "bacnet:read",
        connector_id: "conn-1",
        created_at: "2026-12-09T10:00:00Z",
        id: "cmd-1",
        organisation_id: "org-1",
        payload: {},
        status: "pending",
        updated_at: "2026-12-09T10:00:00Z",
      }).success,
    ).toBe(true);
    expect(
      SecurityStatusSchema.safeParse({ force_rls: false, policies_count: 38, rls_enabled: true }).success,
    ).toBe(true);
  });

  it("identifies health-report audit records (the health history source)", () => {
    expect(
      isHealthReportAudit({ action: "update", details: { event: "health_report", status: "active" }, resource_type: "edge_connector" }),
    ).toBe(true);
    expect(
      isHealthReportAudit({ action: "update", details: { event: "plan_change" }, resource_type: "edge_connector" }),
    ).toBe(false);
    expect(
      isHealthReportAudit({ action: "create", details: { event: "health_report" }, resource_type: "edge_connector" }),
    ).toBe(false);
  });
});

describe("Phase 6 audit helpers", () => {
  it("lists the documented audit actions and builds the filter query", () => {
    expect(AUDIT_ACTIONS).toContain("ai_call");
    expect(AUDIT_ACTIONS).toContain("entitlement_change");
    expect(AUDIT_ACTIONS).toContain("login");
    const query = buildAuditQuery({ action: "login", resource_type: "project" }, 2, 20);
    expect(query).toContain("action=login");
    expect(query).toContain("resource_type=project");
    expect(query).toContain("page=2");
    expect(query).toContain("page_size=20");
    expect(buildAuditQuery({}, 1, 20)).toBe("page=1&page_size=20");
  });

  it("parses an audit record in the §31 shape", () => {
    const parsed = AuditRecordSchema.safeParse({
      action: "login",
      actor_type: "user",
      created_at: "2026-12-09T10:00:00Z",
      details: {},
      id: "audit-1",
      organisation_id: "org-1",
      resource_id: null,
      resource_type: "user",
      user_id: "user-1",
    });
    expect(parsed.success).toBe(true);
    expect(pageSchema(AuditRecordSchema).safeParse({
      items: [],
      page: 1,
      page_size: 20,
      total_items: 0,
      total_pages: 0,
    }).success).toBe(true);
  });

  it("documents the hardening and RLS statements without inventing live state", () => {
    expect(AUTH_HARDENING_ITEMS.length).toBeGreaterThan(0);
    expect(AUTH_HARDENING_ITEMS.some((i) => i.label.includes("httpOnly"))).toBe(true);
    expect(AUTH_HARDENING_ITEMS.some((i) => i.detail.includes("per-process"))).toBe(true);
    expect(RLS_DOCUMENTED_STATEMENT.some((i) => i.label.includes("FORCE"))).toBe(true);
    expect(RLS_DOCUMENTED_STATEMENT.some((i) => i.detail.includes("NOT been run"))).toBe(true);
    expect(RLS_DOCUMENTED_STATEMENT.some((i) => i.detail.includes("migration 0008"))).toBe(true);
  });
});
