import { expect, test } from "@playwright/test";

/**
 * Live auth flow: register → dashboard → sign out → redirect.
 *
 * Skipped unless E2E_LIVE_API=1, because it needs a real backend running
 * at NEXT_PUBLIC_API_URL (default http://localhost:8000) with a fresh
 * database — otherwise the register step would hit an existing account
 * (409) or an unreachable API. Run it as:
 *
 *   cd apps/api && DATABASE_URL=sqlite:////tmp/bmspro-e2e.db \
 *     .venv/bin/alembic upgrade head && \
 *     DATABASE_URL=sqlite:////tmp/bmspro-e2e.db \
 *     .venv/bin/uvicorn app.main:app --port 8000
 *   cd apps/web && npm run build
 *   E2E_LIVE_API=1 npx playwright test e2e/auth.spec.ts
 */
const live = process.env.E2E_LIVE_API === "1";
test.skip(!live, "needs a live backend (E2E_LIVE_API=1)");

test("register → dashboard shows the new organisation, then sign out", async ({ page }) => {
  const stamp = Date.now();
  const email = `e2e-${stamp}@example.com`;
  await page.goto("/login");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByLabel("Full name").fill("E2E Tester");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill("password1234");
  await page.getByLabel("Organisation name (optional)").fill(`E2E Org ${stamp}`);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page.getByText(`Overview of E2E Org ${stamp}`)).toBeVisible();
  await expect(page.getByText("No projects yet in this organisation.")).toBeVisible();
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/projects$/);
  await page.getByLabel("Name").fill("E2E Project");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText("E2E Project")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
});
