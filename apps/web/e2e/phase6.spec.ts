import { expect, test } from "@playwright/test";

/**
 * Live Phase 6 flow: register → billing (lazy trial, usage vs quota,
 * plan catalogue, change plan to Starter, cancel) → deployment view
 * (no config recorded yet, edition + API/AI health) → Edge Connector
 * (register with allowlist, detail, manual health report, audit-derived
 * health history) → admin security (RLS statement, audit log filtered
 * by action) → sign out.
 *
 * Skipped unless E2E_LIVE_API=1, because it needs a real Phase 6
 * backend running at NEXT_PUBLIC_API_URL (default http://localhost:8000)
 * with a fresh database (alembic upgrade head, migration 0008). The web
 * app under test is the production build; the browser talks to FastAPI
 * only through the Next.js httpOnly-cookie proxy (/api/proxy/...). Run:
 *
 *   cd apps/api && DATABASE_URL=<fresh sqlite file> \
 *     .venv/bin/alembic upgrade head && \
 *     DATABASE_URL=<same> GOOGLE_API_KEY= \
 *     .venv/bin/uvicorn app.main:app --port 8000
 *   cd apps/web && npm run build
 *   E2E_LIVE_API=1 npx playwright test e2e/phase6.spec.ts
 *
 * Backend behaviour the spec relies on (apps/api/app/api/v1/billing.py,
 * deployment.py — read, not assumed):
 * - GET /billing/subscriptions lazily creates a 14-day trial, so a new
 *   organisation already has a "trialing" Trial subscription on first
 *   load. Plan limits are the seeded catalogue (migration 0008: trial
 *   3 seats / 5 projects / 500 IO / 100 AI calls; starter 5/5/1000/500).
 *   NOTE: the seeded trial row (5 projects / 500 IO) differs from the
 *   in-code PLAN_LIMITS fallback in app/models/billing.py (2 / 200).
 * - GET /billing/usage MUST NOT run concurrently with GET
 *   /billing/subscriptions on a fresh organisation: both lazily create
 *   the trial and the second insert violates the one-live-subscription
 *   unique index (500, seen live 2026-12-09). The billing page
 *   serialises usage behind the subscription query; the backend race
 *   itself is a backend bug for the backend worker to fix.
 * - Cancelling records the cancellation, but the NEXT read of
 *   /billing/subscriptions lazily creates a fresh trial again — the
 *   spec therefore asserts the "Subscription cancelled" message, not a
 *   persistent cancelled badge.
 * - Edge Connector health history comes from the audit log
 *   (details.event="health_report"); the spec reports health once and
 *   asserts the history entry appears.
 */
const live = process.env.E2E_LIVE_API === "1";
test.skip(!live, "needs a live Phase 6 backend (E2E_LIVE_API=1)");

test("phase 6: billing, deployment, edge connector, security audit", async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const email = `e2e-p6-${stamp}@example.com`;

  // Register (new org) and land on the dashboard.
  await page.goto("/login");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByLabel("Full name").fill("E2E Phase 6 Tester");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill("password1234");
  await page.getByLabel("Organisation name (optional)").fill(`E2E P6 Org ${stamp}`);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  // ---- Billing: lazy trial + usage vs quota + plan catalogue.
  await page.goto("/billing");
  await expect(page.getByText("Billing provider not connected")).toBeVisible();
  await expect(page.getByText("trialing", { exact: true })).toBeVisible();
  await expect(page.getByTestId("usage-value-projects")).toContainText("0 / 5"); // trial plan (seeded: 5)
  await expect(page.getByTestId("usage-value-io-points")).toContainText("0 / 500"); // trial plan (seeded: 500)
  await expect(page.getByTestId("usage-value-ai-calls-this-period")).toContainText("0 / 100"); // trial plan (seeded: 100)
  await expect(page.getByTestId("usage-value-seats")).toContainText("1 / 3"); // trial plan (seeded: 3)
  await expect(page.getByRole("button", { name: "Switch to Professional" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch to Enterprise" })).toBeVisible();

  // Change plan to Starter via the plan card, then cancel.
  await page.getByRole("button", { name: "Switch to Starter" }).click();
  await expect(page.getByText("Plan changed to Starter")).toBeVisible();
  await expect(page.getByText("active", { exact: true })).toBeVisible();
  await expect(page.getByTestId("usage-value-io-points")).toContainText("0 / 1000"); // starter plan (seeded: 1000)
  await page.getByRole("button", { name: "Cancel subscription" }).click();
  await page.getByRole("button", { name: "Yes, cancel" }).click();
  await expect(page.getByText("Subscription cancelled")).toBeVisible();

  // ---- Deployment: no config recorded yet; live edition + health.
  await page.goto("/deployment");
  await expect(page.getByText("No deployment config recorded")).toBeVisible();
  await expect(page.getByText("gemini", { exact: true })).toBeVisible(); // default AI provider (lowercase, as the API returns it)
  await expect(page.getByText("Secrets", { exact: true })).toBeVisible();

  // ---- Edge Connectors: register with an allowlist, then health.
  await page.goto("/edge-connectors");
  await expect(page.getByText("Edge Connector foundations only")).toBeVisible();
  await expect(page.getByText("No connectors registered")).toBeVisible();
  await page.getByLabel("Connector name").fill("E2E Gateway");
  await page.getByLabel(/Allowlist/).fill("bacnet:read, trend:read");
  await page.getByRole("button", { name: "Register connector" }).click();
  await expect(page.getByText("Connector “E2E Gateway” registered")).toBeVisible();
  await expect(page.getByText("Registered — never connected")).toBeVisible();
  await page.getByRole("link", { name: "E2E Gateway" }).click();
  await expect(page).toHaveURL(/\/edge-connectors\/[^/]+$/);
  await expect(page.getByText("bacnet:read")).toBeVisible();
  await expect(page.getByText("No health reports yet")).toBeVisible();
  await expect(page.getByText("No commands queued")).toBeVisible();

  // Manual health report (the connector itself does not exist yet).
  await page.getByRole("button", { name: "Record health report" }).click();
  await expect(page.getByText("Health report recorded")).toBeVisible();
  await expect(page.getByText("Active", { exact: true })).toBeVisible();
  await expect(page.getByText("No health reports yet")).toHaveCount(0);

  // ---- Security: RLS statement + audit log filtered by action.
  await page.goto("/admin/security");
  await expect(page.getByText("FORCE ROW LEVEL SECURITY")).toBeVisible();
  await expect(page.getByText("Row-level security (RLS)")).toBeVisible();
  await page.getByLabel("Action").selectOption("create");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByText("edge_connector", { exact: true }).first()).toBeVisible();

  // Sign out.
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
});
