import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Live Phase 5 flow: register → create project → Siemens CSV import
 * (one valid + one invalid row, per-row error table) → graphic with a
 * mapped IO point → alarm create → acknowledge → trend create →
 * ingest samples → analyse → QA/QC issue lifecycle (comment, status
 * transitions, AI explain refused honestly with 422
 * provider_not_configured) → upload a document → handover package
 * (checklist + linked document) → readiness → sign-off → sign out.
 *
 * Skipped unless E2E_LIVE_API=1, because it needs a real Phase 5
 * backend running at NEXT_PUBLIC_API_URL (default http://localhost:8000)
 * with a fresh database (alembic upgrade head, migration 0007+). The web
 * app under test is the production build; the browser talks to FastAPI
 * only through the Next.js httpOnly-cookie proxy (/api/proxy/...). Run:
 *
 *   cd apps/api && DATABASE_URL=sqlite:////tmp/bmspro-e2e-p5.db \
 *     .venv/bin/alembic upgrade head && \
 *     DATABASE_URL=sqlite:////tmp/bmspro-e2e-p5.db STORAGE_PATH=/tmp/bmspro-e2e-p5-storage \
 *     .venv/bin/uvicorn app.main:app --port 8000
 *   cd apps/web && npm run build
 *   E2E_LIVE_API=1 npx playwright test e2e/phase5.spec.ts
 *
 * One setup step uses an in-page `fetch` (same browser session/cookies,
 * same proxy) to create the IO point the graphic/alarm/trend bind to:
 * the UI has no single-IO-point create form, and the graphic definition
 * needs the point's real id. (Playwright's `page.request` APIRequestContext
 * does NOT send the `Secure` httpOnly cookie over plain http://127.0.0.1,
 * so it 401s here; in-page fetch does send it, like every other UI call.)
 * Everything else is driven through the UI.
 */
const live = process.env.E2E_LIVE_API === "1";
test.skip(!live, "needs a live Phase 5 backend (E2E_LIVE_API=1)");

test("phase 5: Siemens import, graphic, alarm, trend, QA/QC, handover", async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const email = `e2e-p5-${stamp}@example.com`;
  const dir = mkdtempSync(join(tmpdir(), "bmspro-e2e-"));
  const siemensCsvPath = join(dir, `e2e-p5-siemens-${stamp}.csv`);
  writeFileSync(
    siemensCsvPath,
    [
      // Workspace CSV columns: reference,title,item_type,io_point_tag,equipment_tag,source.
      "reference,title,item_type,io_point_tag,equipment_tag,source",
      "SIEM-001,AHU-01 supply air datapoint,datapoint,E2E-SAT-01,,manual",
      // Invalid row: empty reference (reference is required).
      ",Missing reference row,datapoint,,,manual",
      "",
    ].join("\n"),
  );
  const docPath = join(dir, `e2e-p5-doc-${stamp}.txt`);
  writeFileSync(docPath, "E2E Phase 5 handover document.\nAs-built notes.\n");

  // Register (new org) and land on the dashboard.
  await page.goto("/login");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByLabel("Full name").fill("E2E Phase 5 Tester");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill("password1234");
  await page.getByLabel("Organisation name (optional)").fill(`E2E P5 Org ${stamp}`);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  // Create a project.
  await page.goto("/projects");
  await page.getByLabel("Name").fill("E2E Phase 5 Project");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText("E2E Phase 5 Project")).toBeVisible();
  await page.getByRole("link", { name: "Open project →" }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);
  const projectId = page.url().split("/").pop() as string;

  // Project detail now links all seven Phase 5 sections.
  for (const label of ["Open Siemens →", "Open Desigo →", "Open graphics →", "Open alarms →", "Open trends →", "Open QA / QC →", "Open handover →"]) {
    await expect(page.getByRole("link", { name: label })).toBeVisible();
  }

  // Create the IO point the graphic/alarm/trend will bind to (real API
  // through the proxy, in-page fetch so the httpOnly cookie is sent —
  // see the header note).
  const ioRes = await page.evaluate(async (pid) => {
    const res = await fetch(`/api/proxy/api/v1/projects/${pid}/io-points`, {
      body: JSON.stringify({
        engineering_unit: "°C",
        name: "E2E Supply Air Temp",
        point_type: "AI",
        signal_type: "AI",
        tag: "E2E-SAT-01",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    return { body: await res.text(), ok: res.ok, status: res.status };
  }, projectId);
  expect(ioRes.ok, `IO point create failed (${ioRes.status}): ${ioRes.body}`).toBeTruthy();
  const ioPoint = JSON.parse(ioRes.body) as { id: string };
  expect(typeof ioPoint.id).toBe("string");

  // Siemens: the offline-only note is shown, then CSV import with one
  // valid and one invalid row.
  await page.goto(`/projects/${projectId}/siemens`);
  await expect(
    page.getByText("Offline workspace only — no live Siemens ABT Site connection."),
  ).toBeVisible();
  await page.setInputFiles("#ws-import-file", siemensCsvPath);
  await expect(page.getByText(/Created 1 · skipped 0 · 1 row error/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText("SIEM-001", { exact: false }).first()).toBeVisible();

  // Desigo: same offline-only note (Desigo CC wording), no items yet.
  await page.goto(`/projects/${projectId}/desigo`);
  await expect(page.getByText("Offline workspace only — no live Desigo CC connection.")).toBeVisible();
  await expect(page.getByText("No Desigo CC items yet in this project.")).toBeVisible();

  // Graphics: create a graphic whose definition maps one element to
  // the real IO point, then check the detail viewer lists the mapping.
  await page.goto(`/projects/${projectId}/graphics`);
  await expect(page.getByText("Viewer lists the stored mappings; no live graphic rendering.")).toBeVisible();
  await page.getByLabel("Name *").fill("E2E AHU-01 schematic");
  await page.locator("#gfx-type").selectOption("system_schematic");
  await page.locator("#gfx-definition").fill(
    JSON.stringify({
      elements: [
        { element_id: "sat-1", io_point_id: ioPoint.id, label: "Supply air temp", x: 120, y: 80 },
      ],
    }),
  );
  await page.getByRole("button", { name: "Add graphic" }).click();
  await expect(page.getByText("E2E AHU-01 schematic")).toBeVisible();
  await page.getByRole("button", { name: "Detail & mappings" }).click();
  await expect(page.getByText("sat-1")).toBeVisible();
  await expect(page.getByText("E2E Supply Air Temp (E2E-SAT-01)")).toBeVisible();

  // Alarms: create, then acknowledge (active → acknowledged).
  await page.goto(`/projects/${projectId}/alarms`);
  await page.getByLabel("Name *").fill("E2E high supply air temp");
  await page.locator("#alarm-severity").selectOption("high");
  await page.locator("#alarm-io-point").selectOption({ label: "E2E Supply Air Temp (E2E-SAT-01)" });
  await page.getByLabel("Condition (optional)").fill("value > threshold");
  await page.getByLabel("Threshold value (optional)").fill("28.5");
  await page.getByRole("button", { name: "Add alarm" }).click();
  await expect(page.getByText("E2E high supply air temp")).toBeVisible();
  const alarmRow = page.locator("div.rounded-md.border", { hasText: "E2E high supply air temp" }).first();
  await expect(alarmRow.getByText("active", { exact: true })).toBeVisible();
  await alarmRow.getByRole("button", { name: "Acknowledge" }).click();
  await expect(alarmRow.getByText("acknowledged", { exact: true })).toBeVisible({ timeout: 10_000 });
  // Detail shows the history (created + acknowledged timestamps).
  await alarmRow.getByRole("button", { name: "Detail & history" }).click();
  await expect(page.getByText("History")).toBeVisible();
  await expect(page.getByText(/acknowledged —/)).toBeVisible();

  // Trends: create, ingest 3 JSON samples, run analysis.
  await page.goto(`/projects/${projectId}/trends`);
  await page.getByLabel("Name *").fill("E2E supply air temp trend");
  await page.locator("#trend-io-point").selectOption({ label: "E2E Supply Air Temp (E2E-SAT-01)" });
  await page.locator("#trend-interval").fill("300");
  await page.locator("#trend-unit").fill("°C");
  await page.getByRole("button", { name: "Add trend" }).click();
  await expect(page.getByText("E2E supply air temp trend")).toBeVisible();
  await page.getByRole("button", { name: "Detail & series" }).click();
  await page.locator("#trend-samples-json").fill(
    JSON.stringify([
      { quality: "good", sampled_at: "2026-12-09T09:00:00Z", value: 21.5 },
      { quality: "good", sampled_at: "2026-12-09T09:05:00Z", value: 21.7 },
      { quality: "good", sampled_at: "2026-12-09T09:10:00Z", value: 22.1 },
    ]),
  );
  await page.getByRole("button", { name: "Ingest JSON samples" }).click();
  await expect(page.getByText(/Ingested 3 samples/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("2026-12-09T09:00:00Z")).toBeVisible();
  await expect(page.locator('svg[aria-label^="Trend chart: 3 samples"]')).toBeVisible();
  await page.getByRole("button", { name: "Run analysis" }).click();
  await expect(page.getByText(/Count: 3 · Min: 21.5 · Max: 22.1/)).toBeVisible({ timeout: 30_000 });

  // QA/QC: create an issue, comment, move it open → in_progress →
  // resolved → verified (handover readiness needs every issue
  // verified/closed), then Explain with AI — the backend must refuse
  // or fail honestly: with no org AI consent the privacy gate returns
  // 422 ai_authorisation_required (zero provider calls); a provider
  // failure mid-call returns a failed session whose error is shown.
  await page.goto(`/projects/${projectId}/qa-qc`);
  await page.getByLabel("Reference *").fill("QC-001");
  await page.getByLabel("Title *").fill("E2E wrong sensor wiring");
  await page.locator("#qa-severity").selectOption("major");
  await page.locator("#qa-category").selectOption("wiring");
  await page.locator("#qa-io-point").selectOption({ label: "E2E Supply Air Temp (E2E-SAT-01)" });
  await page.getByRole("button", { name: "Add issue" }).click();
  await expect(page.getByText("QC-001 — E2E wrong sensor wiring")).toBeVisible();
  await page.getByRole("button", { name: "Detail & comments" }).click();
  await page.getByLabel("Add a comment").fill("Rewired and re-tested.");
  await page.getByRole("button", { name: "Post comment" }).click();
  await expect(page.getByText("Rewired and re-tested.")).toBeVisible({ timeout: 10_000 });
  const issueDetail = page.locator('[aria-label="Issue detail"]');
  await issueDetail.getByRole("button", { name: "Mark in progress" }).click();
  await expect(issueDetail.getByRole("button", { name: "Mark resolved" })).toBeVisible({ timeout: 10_000 });
  await issueDetail.getByRole("button", { name: "Mark resolved" }).click();
  await expect(issueDetail.getByRole("button", { name: "Mark verified" })).toBeVisible({ timeout: 10_000 });
  await issueDetail.getByRole("button", { name: "Mark verified" }).click();
  await expect(issueDetail.getByRole("button", { name: "Mark closed" })).toBeVisible({ timeout: 10_000 });
  await issueDetail.getByRole("button", { name: "Explain with AI" }).click();
  await expect(
    page.getByText(/ai_authorisation_required|requires authorisation|provider_not_configured|not configured|AI explanation failed/i),
  ).toBeVisible({ timeout: 30_000 });

  // Upload a document for the handover package to link.
  await page.goto("/documents");
  await page.getByLabel("Project (optional)").selectOption({ label: "E2E Phase 5 Project" });
  await page.setInputFiles("#document-file", docPath);
  await page.getByRole("button", { name: "Upload document" }).click();
  await expect(page.getByText(/Uploaded “e2e-p5-doc-.*\.txt”/)).toBeVisible();

  // Handover: package with all checklist items done + the linked
  // document → readiness → sign-off.
  await page.goto(`/projects/${projectId}/handover`);
  await page.getByLabel("Name *").fill("E2E handover pack 1");
  await page.getByRole("textbox", { name: "Checklist item 1" }).fill("As-built drawings");
  await page.locator('input[aria-label="Checklist item 1 done"]').check();
  await page.getByRole("button", { name: "+ Add checklist item" }).click();
  await page.getByRole("textbox", { name: "Checklist item 2" }).fill("O&M manuals");
  await page.locator('input[aria-label="Checklist item 2 done"]').check();
  await page.getByLabel(`e2e-p5-doc-${stamp}.txt`).check();
  await page.getByRole("button", { name: "Add package" }).click();
  await expect(page.getByText("E2E handover pack 1")).toBeVisible();
  await page.getByRole("button", { name: "Detail & readiness" }).click();
  await expect(page.getByText("Ready for sign-off.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("As-built drawings")).toBeVisible();
  await expect(page.getByText("O&M manuals")).toBeVisible();
  // Sign-off needs status `ready` — mark ready first, then sign off.
  await page.getByRole("button", { name: "Mark ready" }).click();
  await expect(page.getByRole("button", { name: "Sign off" })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("button", { name: "Sign off" }).click();
  // The detail heading shows "{name} — {status}"; the status filter's
  // hidden <option value="signed_off"> also matches plain text search,
  // so assert on the heading instead.
  await expect(page.getByText("E2E handover pack 1 — signed_off")).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
});
