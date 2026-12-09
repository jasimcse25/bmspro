import { expect, test } from "@playwright/test";

/**
 * Smoke tests that need no backend: the login page renders, and protected
 * routes redirect unauthenticated visitors to /login (client-side guard in
 * lib/auth.tsx — the real boundary is the backend's 401, covered by the
 * API test suite).
 */
test("login page renders the real sign-in form", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByText("Sign in", { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel("Work email")).toBeVisible();
  await expect(page.getByLabel("Password")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Register" })).toBeVisible();
  await expect(page.getByText("Demo UI — authentication not implemented yet")).toHaveCount(0);
});

test("unauthenticated /dashboard redirects to /login", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText("Sign in", { exact: true }).first()).toBeVisible();
});

test("unauthenticated /documents, /io-list and project detail redirect to /login", async ({ page }) => {
  await page.goto("/documents");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/io-list");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id");
  await expect(page).toHaveURL(/\/login$/);
});

test("unauthenticated /settings and /projects redirect to /login", async ({ page }) => {
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/login$/);
});

test("unauthenticated /ai and project AI sub-pages redirect to /login", async ({ page }) => {
  await page.goto("/ai");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/ai/sessions/some-session-id");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/requirements");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/sequences");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/hlc");
  await expect(page).toHaveURL(/\/login$/);
});

test("unauthenticated Phase 4 project pages redirect to /login", async ({ page }) => {
  await page.goto("/projects/some-project-id/tests");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/hvac");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/protocols");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/reports");
  await expect(page).toHaveURL(/\/login$/);
});

test("unauthenticated Phase 5 project pages redirect to /login", async ({ page }) => {
  await page.goto("/projects/some-project-id/siemens");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/desigo");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/graphics");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/alarms");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/trends");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/qa-qc");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/projects/some-project-id/handover");
  await expect(page).toHaveURL(/\/login$/);
});

test("unauthenticated Phase 6 pages redirect to /login", async ({ page }) => {
  await page.goto("/billing");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/deployment");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/edge-connectors");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/edge-connectors/some-connector-id");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/admin/security");
  await expect(page).toHaveURL(/\/login$/);
});

test("login with the API down shows an honest error, not a fake success", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Work email").fill("nobody@example.com");
  await page.getByLabel("Password").fill("password1234");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator('p[role="alert"]')).toContainText("Could not reach the API");
  await expect(page).toHaveURL(/\/login$/);
});

test("landing page no longer claims auth is unimplemented", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Real JWT authentication is live in Phase 1")).toBeVisible();
});
