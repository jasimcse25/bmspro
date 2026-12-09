import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Live Phase 2 flow: register → dashboard counts → create project +
 * building + system + equipment + controller → upload a document →
 * IO CSV import + validation → dashboard counts show 1s → sign out.
 *
 * Skipped unless E2E_LIVE_API=1, because it needs a real backend running
 * at NEXT_PUBLIC_API_URL (default http://localhost:8000) with a fresh
 * database. The web app under test is the production build; the browser
 * talks to FastAPI only through the Next.js httpOnly-cookie proxy
 * (/api/proxy/...). Run it as:
 *
 *   cd apps/api && DATABASE_URL=sqlite:////tmp/bmspro-e2e.db \
 *     .venv/bin/alembic upgrade head && \
 *     DATABASE_URL=sqlite:////tmp/bmspro-e2e.db STORAGE_PATH=/tmp/bmspro-e2e-storage \
 *     .venv/bin/uvicorn app.main:app --port 8000
 *   cd apps/web && npm run build
 *   E2E_LIVE_API=1 npx playwright test e2e/phase2.spec.ts
 */
const live = process.env.E2E_LIVE_API === "1";
test.skip(!live, "needs a live backend (E2E_LIVE_API=1)");

test("phase 2: project + entities + document + IO import, dashboard counts", async ({ page }) => {
  const stamp = Date.now();
  const email = `e2e-p2-${stamp}@example.com`;
  const dir = mkdtempSync(join(tmpdir(), "bmspro-e2e-"));
  const docPath = join(dir, `e2e-doc-${stamp}.txt`);
  writeFileSync(docPath, "E2E Phase 2 test document.\n");

  // Register (new org) and land on the dashboard with all-zero counts.
  await page.goto("/login");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByLabel("Full name").fill("E2E Phase 2 Tester");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill("password1234");
  await page.getByLabel("Organisation name (optional)").fill(`E2E P2 Org ${stamp}`);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByText(`Overview of E2E P2 Org ${stamp}`)).toBeVisible();
  await expect(page.getByTestId("count-projects")).toHaveText("0");
  await expect(page.getByTestId("count-documents")).toHaveText("0");
  await expect(page.getByText("No projects yet in this organisation.")).toBeVisible();

  // Create a project.
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/projects$/);
  await page.getByLabel("Name").fill("E2E Phase 2 Project");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText("E2E Phase 2 Project")).toBeVisible();
  await page.getByRole("link", { name: "Open project →" }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);
  const projectId = page.url().split("/").pop() as string;

  // Building → system → equipment → controller, each wired to the real API.
  await page.getByLabel("Building name").fill("E2E Tower");
  await page.getByRole("button", { name: "Add building" }).click();
  await expect(page.getByText("E2E Tower").first()).toBeVisible();

  await page.getByLabel("System name").fill("E2E HVAC");
  await page.getByRole("button", { name: "Add system" }).click();
  await expect(page.getByText("E2E HVAC").first()).toBeVisible();

  await page.getByLabel("Equipment name").fill("E2E AHU-01");
  await page.getByLabel("Tag (optional)").fill("AHU-01");
  await page.getByLabel("System (required)").selectOption({ label: "E2E HVAC" });
  await page.getByRole("button", { name: "Add equipment" }).click();
  await expect(page.getByText("E2E AHU-01").first()).toBeVisible();

  await page.getByLabel("Controller name").fill("E2E DDC-01");
  await page.getByLabel("Building (at least one parent required)").selectOption({ label: "E2E Tower" });
  await page.getByRole("button", { name: "Add controller" }).click();
  await expect(page.getByText("E2E DDC-01").first()).toBeVisible();

  // Upload a document.
  await page.goto("/documents");
  await page.setInputFiles("#document-file", docPath);
  await page.getByRole("button", { name: "Upload document" }).click();
  await expect(page.getByText(/Uploaded “e2e-doc-.*\.txt”/)).toBeVisible();
  await expect(page.getByRole("link", { name: `e2e-doc-${stamp}.txt` })).toBeVisible();

  // IO CSV import (one valid row) + validation of a deliberately bad row.
  const header =
    "tag,project_id,project_code,controller_tag,controller_id,equipment_tag,equipment_id,system_tag,signal_type,engineering_unit,description,is_critical";
  const csvPath = join(dir, "io-import.csv");
  writeFileSync(
    csvPath,
    `${header}\n${["E2E-SAT-01", projectId, "", "", "", "", "", "", "AI", "°C", "Supply air temperature", "false"].join(",")}\n`,
  );
  const badCsvPath = join(dir, "io-bad.csv");
  writeFileSync(
    badCsvPath,
    `${header}\n${["BAD-01", projectId, "", "", "", "", "", "", "XX", "°C", "Bad signal", "false"].join(",")}\n`,
  );
  await page.goto("/io-list");
  await page.locator('input[type="file"]').first().setInputFiles(csvPath);
  await page.getByRole("button", { name: "Import CSV" }).click();
  await expect(page.getByText("Imported 1 · updated 0 · skipped 0 · failed 0.")).toBeVisible();
  await expect(page.getByRole("cell", { name: "E2E-SAT-01" }).first()).toBeVisible();

  await page.locator('input[type="file"]').nth(1).setInputFiles(badCsvPath);
  await page.getByRole("button", { name: "Validate CSV" }).click();
  await expect(page.getByText("1 rows checked · 1 with issues.")).toBeVisible();
  await expect(page.getByText("invalid signal_type 'XX'")).toBeVisible();

  // Dashboard counts now show 1 for every Phase 2 entity (fresh load —
  // the earlier all-zero summary is cached for 30s in the same session).
  await page.goto("/dashboard");
  await page.reload();
  await expect(page.getByTestId("count-projects")).toHaveText("1");
  await expect(page.getByTestId("count-documents")).toHaveText("1");
  await expect(page.getByTestId("count-io-points")).toHaveText("1");
  await expect(page.getByTestId("count-buildings")).toHaveText("1");
  await expect(page.getByTestId("count-systems")).toHaveText("1");
  await expect(page.getByTestId("count-equipment")).toHaveText("1");
  await expect(page.getByTestId("count-controllers")).toHaveText("1");
  await expect(page.getByText("E2E Phase 2 Project")).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
});
