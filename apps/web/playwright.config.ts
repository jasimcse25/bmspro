import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright smoke tests (Phase 1).
 *
 * `e2e/smoke.spec.ts` runs with no backend: it covers the public login page
 * and the unauthenticated redirect of protected routes.
 * `e2e/auth.spec.ts` is the live login → dashboard flow; it is skipped
 * unless E2E_LIVE_API=1 and a backend is running at NEXT_PUBLIC_API_URL
 * (see the spec header). The web server under test is the production build
 * (`npm run build` first, then `npm start` on :3000).
 */
export default defineConfig({
  expect: { timeout: 10_000 },
  fullyParallel: true,
  reporter: "list",
  retries: 0,
  testDir: "./e2e",
  timeout: 30_000,
  use: { baseURL: "http://127.0.0.1:3000", trace: "on-first-retry" },
  webServer: {
    command: "npm start",
    port: 3000,
    reuseExistingServer: true,
    timeout: 60_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
