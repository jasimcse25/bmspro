import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Live Phase 3 flow: register → create project → upload a document →
 * AI page shows no providers configured (the endpoint lists configured
 * providers only) → extract requirements from the document via the
 * local path (no AI provider) → requirements appear as drafts →
 * verify one → AI drafting of an SDS/SOO sequence is refused honestly
 * (422 provider_not_configured — local drafting is not offered for
 * control logic), so create the sequence manually, see it labelled
 * DRAFT and approve it → create an HLC record linked to that
 * sequence → sign out.
 *
 * Skipped unless E2E_LIVE_API=1, because it needs a real Phase 3
 * backend running at NEXT_PUBLIC_API_URL (default http://localhost:8000)
 * with a fresh database (alembic upgrade head, migration 0004). The web
 * app under test is the production build; the browser talks to FastAPI
 * only through the Next.js httpOnly-cookie proxy (/api/proxy/...). Run:
 *
 *   cd apps/api && DATABASE_URL=sqlite:////tmp/bmspro-e2e-p3.db \
 *     .venv/bin/alembic upgrade head && \
 *     DATABASE_URL=sqlite:////tmp/bmspro-e2e-p3.db STORAGE_PATH=/tmp/bmspro-e2e-p3-storage \
 *     GOOGLE_API_KEY= .venv/bin/uvicorn app.main:app --port 8000
 *   cd apps/web && npm run build
 *   E2E_LIVE_API=1 npx playwright test e2e/phase3.spec.ts
 *
 * Start the API with GOOGLE_API_KEY= (empty): this spec asserts the
 * no-provider-configured state ("No AI providers are configured" and
 * the AI draft refused 422 provider_not_configured). A real key in
 * apps/api/.env makes the /ai page show Gemini configured, and the
 * draft step would attempt a real provider call instead of refusing.
 * (Coordinator note, Phase 5, 2026-12-09.)
 *
 * AI sessions poll, so this spec allows 120s per test.
 */
const live = process.env.E2E_LIVE_API === "1";
test.skip(!live, "needs a live Phase 3 backend (E2E_LIVE_API=1)");

test("phase 3: AI gateway, requirements, SDS/SOO draft, HLC", async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const email = `e2e-p3-${stamp}@example.com`;
  const dir = mkdtempSync(join(tmpdir(), "bmspro-e2e-"));
  const docPath = join(dir, `e2e-p3-doc-${stamp}.txt`);
  writeFileSync(
    docPath,
    [
      // Bulleted lines: the gateway's local extractor (no AI provider)
      // parses headings + numbered/bulleted items into draft requirements.
      // Multi-item on purpose: the backend's _create_requirement_rows
      // assigns distinct references per item (REQ-001…); a regression
      // here would 500 on the UNIQUE(project_id, reference) constraint.
      "E2E Phase 3 test specification.",
      "- The AHU shall maintain supply air temperature at 21 degrees C.",
      "- The AHU shall shut down on frost protection trip.",
      "- Supply air temperature sensor accuracy shall be ±0.5 degrees C.",
      "",
    ].join("\n"),
  );

  // Register (new org) and land on the dashboard.
  await page.goto("/login");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByLabel("Full name").fill("E2E Phase 3 Tester");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill("password1234");
  await page.getByLabel("Organisation name (optional)").fill(`E2E P3 Org ${stamp}`);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  // Create a project.
  await page.goto("/projects");
  await page.getByLabel("Name").fill("E2E Phase 3 Project");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText("E2E Phase 3 Project")).toBeVisible();
  await page.getByRole("link", { name: "Open project →" }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+$/);
  const projectId = page.url().split("/").pop() as string;

  // Upload the document the requirements will be extracted from,
  // attached to the project (extraction stores requirements there).
  await page.goto("/documents");
  await page.getByLabel("Project (optional)").selectOption({ label: "E2E Phase 3 Project" });
  await page.setInputFiles("#document-file", docPath);
  await page.getByRole("button", { name: "Upload document" }).click();
  await expect(page.getByText(/Uploaded “e2e-p3-doc-.*\.txt”/)).toBeVisible();

  // AI page: no provider is configured, and the page says so honestly.
  // The providers endpoint lists configured providers only, so the list
  // is empty here — there is no "Not configured" card to show.
  await page.goto("/ai");
  await expect(page.getByText("No AI providers are configured")).toBeVisible();
  await expect(page.getByText("No provider is configured, so external AI tasks cannot run yet.")).toBeVisible();
  await expect(page.getByText("Start an AI session")).toBeVisible();

  // Requirements: extract from the document via the local path.
  await page.goto(`/projects/${projectId}/requirements`);
  await expect(page.getByText("Requirements", { exact: true }).first()).toBeVisible();
  await page.locator("#extract-document").selectOption({ label: `e2e-p3-doc-${stamp}.txt` });
  await page.getByRole("button", { name: "Extract from document" }).click();
  const extractStatus = page.getByRole("status").filter({ hasText: "Extraction session" });
  await expect(extractStatus).toContainText("completed", { timeout: 60_000 });
  // The extraction mode is labelled honestly: local extraction is never
  // presented as AI output, and local-extracted requirements carry
  // ai_extracted=false (they are still drafts needing human review).
  await expect(extractStatus).toContainText("local extraction, no AI provider", { timeout: 10_000 });
  await expect(page.getByText("Extraction complete — 3 draft requirement(s) created by local extraction")).toBeVisible({ timeout: 10_000 });

  // A requirement appears (draft — unverified) and can be verified by a human.
  const verifyButton = page.getByRole("button", { name: "Verify", exact: true }).first();
  await expect(verifyButton).toBeVisible({ timeout: 10_000 });
  await verifyButton.click();
  // The row now carries a "verified · <timestamp>" badge.
  await expect(page.getByText(/verified ·/).first()).toBeVisible({ timeout: 10_000 });

  // SDS/SOO: AI drafting is NOT offered locally for control logic —
  // with no provider configured the gateway refuses honestly (422
  // provider_not_configured) instead of faking a draft. Verify that
  // refusal, then create the draft manually and see it labelled DRAFT.
  await page.goto(`/projects/${projectId}/sequences`);
  await page.locator("#draft-reference").fill("SEQ-AHU-01");
  await page.locator("#draft-title").fill("E2E AHU sequence");
  await page.locator("#draft-prompt").fill(
    "AHU start/stop and supply air temperature control at 21 degrees C with frost protection.",
  );
  await page.getByRole("button", { name: "Generate AI draft" }).click();
  // Phase 4: Gemini is the configured default provider (Md), so the
  // gateway routes to it and refuses with its name — still 422, still
  // no provider call, still no faked draft.
  await expect(page.locator('p[role="alert"]')).toContainText("provider 'gemini' is not configured");

  await page.locator("#seq-content").fill(
    "Start the AHU on schedule. Maintain supply air temperature at 21 degrees C. Stop the AHU on frost protection.",
  );
  await page.getByRole("button", { name: "Add sequence" }).click();
  await expect(page.getByText("SEQ-AHU-01", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("DRAFT", { exact: true }).first()).toBeVisible();
  // Open the draft and approve it as a human action.
  await page.getByRole("button", { name: /SEQ-AHU-01/ }).click();
  await expect(page.getByText("DRAFT — unverified.").first()).toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("approved", { exact: true }).first()).toBeVisible({ timeout: 10_000 });

  // HLC: create a Hot Loop Check linked to the draft sequence, then set
  // an outcome and notes. (Phase 4: HLC = Hot Loop Check, confirmed by
  // Md — the "awaiting confirmation" note is gone.)
  await page.goto(`/projects/${projectId}/hlc`);
  await expect(page.getByRole("heading", { name: "Hot Loop Check (HLC)" })).toBeVisible();
  await expect(page.getByText("control loop energised/live")).toBeVisible();
  await page.getByLabel("Reference").fill("HLC-001");
  await page.getByLabel("Title").fill("E2E AHU interlock check");
  await page.getByLabel("Control sequence (optional)").selectOption({ label: "SEQ-AHU-01 — E2E AHU sequence (v1)" });
  await page.getByRole("button", { name: "Add Hot Loop Check" }).click();
  await expect(page.getByText("HLC-001", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("Outcome: not run")).toBeVisible();
  await page.getByRole("button", { name: "Edit / update status, outcome & notes" }).first().click();
  await page.locator("#hlc-status").selectOption("resolved");
  await page.locator("#hlc-outcome").selectOption("pass");
  await page.locator("#hlc-result").fill("Pass — interlock holds on frost trip.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Notes: Pass — interlock holds on frost trip.")).toBeVisible();
  await expect(page.getByText("Outcome: pass")).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
});
