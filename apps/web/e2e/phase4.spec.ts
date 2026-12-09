import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Live Phase 4 flow: register → create project → apply the AHU HVAC
 * template (created items are labelled template-derived drafts) →
 * create a FAT test case with ordered steps → record an execution with
 * per-step results → sign off as witness and approver → BACnet CSV
 * import with one valid and one invalid row (per-row error table) →
 * create a Hot Loop Check (HLC) with an outcome → request a test
 * summary report → sign out.
 *
 * Skipped unless E2E_LIVE_API=1, because it needs a real Phase 4
 * backend running at NEXT_PUBLIC_API_URL (default http://localhost:8000)
 * with a fresh database (alembic upgrade head, migration 0005+). The web
 * app under test is the production build; the browser talks to FastAPI
 * only through the Next.js httpOnly-cookie proxy (/api/proxy/...). Run:
 *
 *   cd apps/api && DATABASE_URL=sqlite:////tmp/bmspro-e2e-p4.db \
 *     .venv/bin/alembic upgrade head && \
 *     DATABASE_URL=sqlite:////tmp/bmspro-e2e-p4.db STORAGE_PATH=/tmp/bmspro-e2e-p4-storage \
 *     GOOGLE_API_KEY= .venv/bin/uvicorn app.main:app --port 8000
 *   cd apps/web && npm run build
 *   E2E_LIVE_API=1 npx playwright test e2e/phase4.spec.ts
 *
 * Start the API with GOOGLE_API_KEY= (empty): this spec asserts the
 * /ai page shows the default provider "not configured". A real key in
 * apps/api/.env makes the page honestly show Gemini configured, and
 * the assertion fails. (Coordinator note, Phase 5, 2026-12-09.)
 *
 * Report generation is async (Celery in production); the spec asserts
 * the request lands as pending/processing/completed, not the download.
 */
const live = process.env.E2E_LIVE_API === "1";
test.skip(!live, "needs a live Phase 4 backend (E2E_LIVE_API=1)");

test("phase 4: HVAC template, FAT test + execution + sign-off, BACnet import, HLC, report", async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const email = `e2e-p4-${stamp}@example.com`;
  const dir = mkdtempSync(join(tmpdir(), "bmspro-e2e-"));
  const bacnetCsvPath = join(dir, `e2e-p4-bacnet-${stamp}.csv`);
  writeFileSync(
    bacnetCsvPath,
    [
      // Backend CSV columns (app/core/protocol_validation.py): io_point_id
      // first; an empty io_point_id leaves the mapping unlinked.
      "io_point_id,device_instance,object_type,object_instance,object_name",
      ",1,analog-input,1,AHU-01 Supply Air Temp",
      // Invalid row: "temperature" is not a BACnet object type.
      ",2,temperature,1,Bad Object",
      "",
    ].join("\n"),
  );
  // A second file for the validate step: the import above creates the
  // device-1 mapping, and validate flags duplicates against existing
  // rows — so the validate file uses a fresh device_instance for its
  // valid row (3) plus the same invalid row.
  const bacnetValidateCsvPath = join(dir, `e2e-p4-bacnet-validate-${stamp}.csv`);
  writeFileSync(
    bacnetValidateCsvPath,
    [
      "io_point_id,device_instance,object_type,object_instance,object_name",
      ",3,analog-input,2,AHU-01 Return Air Temp",
      ",2,temperature,1,Bad Object",
      "",
    ].join("\n"),
  );

  // Register (new org) and land on the dashboard.
  await page.goto("/login");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByLabel("Full name").fill("E2E Phase 4 Tester");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill("password1234");
  await page.getByLabel("Organisation name (optional)").fill(`E2E P4 Org ${stamp}`);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  // Create a project.
  await page.goto("/projects");
  await page.getByLabel("Name").fill("E2E Phase 4 Project");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText("E2E Phase 4 Project")).toBeVisible();
  await page.getByRole("link", { name: "Open project →" }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);
  const projectId = page.url().split("/").pop() as string;

  // AI page: the default provider is Gemini (confirmed by Md), reported
  // by the gateway health response — but with no key it is honestly
  // "not configured", and the default model is unset.
  await page.goto("/ai");
  await expect(page.getByTestId("ai-default-provider")).toContainText("Default provider: Gemini");
  await expect(page.getByTestId("ai-default-provider")).toContainText("not configured");
  await expect(page.getByTestId("ai-default-provider")).toContainText("Default model: not set");

  // HVAC: apply the AHU template (explicit confirmation step), and the
  // created items are labelled template-derived drafts until reviewed.
  await page.goto(`/projects/${projectId}/hvac`);
  await expect(page.getByText("Template library")).toBeVisible();
  await expect(page.getByText("Air Handling Unit (AHU)")).toBeVisible();
  await page.getByRole("button", { name: "Apply template…" }).first().click();
  await page.getByLabel("Name prefix (optional)").fill("E2E-AHU");
  await page.getByLabel("System name (optional)").fill("E2E AHU-01");
  await page.getByRole("button", { name: "Confirm — apply template" }).click();
  await expect(page.getByText(/template-derived drafts/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/System:/)).toBeVisible();

  // Tests: create a FAT test case with two ordered steps.
  await page.goto(`/projects/${projectId}/tests`);
  await expect(page.getByRole("heading", { name: "Test cases — FAT / SFAT / SAT" })).toBeVisible();
  await page.getByLabel("Reference").fill("FAT-001");
  await page.getByLabel("Title").fill("E2E AHU FAT");
  await page.getByLabel("Test type", { exact: true }).selectOption("fat");
  await page.getByLabel("Step 1 action").fill("Start the AHU");
  await page.getByLabel("Step 1 expected").fill("AHU runs");
  await page.getByRole("button", { name: "+ Add step" }).click();
  await page.getByLabel("Step 2 action").fill("Verify supply air temperature");
  await page.getByLabel("Step 2 expected").fill("21 °C ±0.5");
  await page.getByRole("button", { name: "Add test case" }).click();
  await expect(page.getByText("FAT-001", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("never executed")).toBeVisible();

  // Open the case detail and record an execution with per-step results.
  await page.getByRole("button", { name: "Detail & executions" }).click();
  await expect(page.getByText("Record an execution")).toBeVisible();
  await page.getByLabel("Result for step 1").selectOption("pass");
  await page.getByLabel("Result for step 2").selectOption("pass");
  await page.getByLabel("Result notes (optional)").fill("All steps passed.");
  await page.getByRole("button", { name: "Record execution" }).click();
  await expect(page.getByText(/witnessed: —/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Step 1: pass")).toBeVisible();
  await expect(page.getByText("Step 2: pass")).toBeVisible();

  // Sign off as witness, then as approver (one sign-off per role).
  await page.getByRole("button", { name: "Sign as witness" }).click();
  await expect(page.getByRole("button", { name: "Witnessed ✓" })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Sign as approver" }).click();
  await expect(page.getByRole("button", { name: "Approved ✓" })).toBeVisible({ timeout: 10_000 });

  // Protocols: offline tools only — no live connection is claimed.
  await page.goto(`/projects/${projectId}/protocols`);
  await expect(page.getByText("Offline tools only — no live BACnet/Modbus connection.")).toBeVisible();
  await expect(page.getByText("AHU-01 Supply Air Temp")).toHaveCount(0);
  await page.setInputFiles("#proto-import-file", bacnetCsvPath);
  await expect(page.getByText(/Imported 1 · skipped 0 · 1 row error/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("AHU-01 Supply Air Temp")).toBeVisible();
  // Validate a different file: 2 rows checked, 1 with issues.
  await page.setInputFiles("#proto-validate-file", bacnetValidateCsvPath);
  await expect(page.getByText(/2 rows checked · 1 with issues/)).toBeVisible({ timeout: 30_000 });

  // HLC: Hot Loop Check with an outcome and tester; notes are set via
  // edit (the create endpoint takes no `result` — backend HlcCreate).
  await page.goto(`/projects/${projectId}/hlc`);
  await expect(page.getByRole("heading", { name: "Hot Loop Check (HLC)" })).toBeVisible();
  await page.getByLabel("Reference").fill("HLC-001");
  await page.getByLabel("Title").fill("E2E AHU hot loop check");
  await page.locator("#hlc-outcome").selectOption("pass");
  // Performed by is a member select (the backend validates it as a
  // user id): index 0 is "— none —", index 1 is the spec's own user.
  await page.locator("#hlc-performed-by").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Add Hot Loop Check" }).click();
  await expect(page.getByText("HLC-001", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("Outcome: pass")).toBeVisible();
  await expect(page.getByText(/performed by E2E Phase 4 Tester/)).toBeVisible();
  await page.getByRole("button", { name: "Edit / update status, outcome & notes" }).first().click();
  await page.getByLabel("Notes (optional)").fill("Loop verified live.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Notes: Loop verified live.")).toBeVisible();

  // Reports: request a test summary report; generation is async, so
  // assert the request lands (pending/processing/completed), not the file.
  await page.goto(`/projects/${projectId}/reports`);
  await page.getByLabel("Name").fill("E2E test summary");
  await page.getByLabel("Report type", { exact: true }).selectOption("test_summary");
  await page.getByRole("button", { name: "Request report" }).click();
  await expect(page.getByText("E2E test summary")).toBeVisible({ timeout: 30_000 });
  // Scope to the report's own row: the status filter <select> on the
  // page also contains "pending"/"processing"/"completed" options.
  const reportRow = page.locator("div.rounded-md.border", { hasText: "E2E test summary" }).first();
  await expect(reportRow.getByText(/pending|processing|completed/)).toBeVisible({ timeout: 30_000 });
  // This backend generates in-process (no Celery worker in the VM), so
  // the report completes inside the request and a Download link appears.
  await expect(reportRow.getByText("Download")).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
});
