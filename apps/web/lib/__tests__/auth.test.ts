import { describe, expect, it } from "vitest";
import { shouldRedirectToLogin } from "../auth";

/**
 * Protected-route guard rule (lib/auth.tsx): redirect to /login only once
 * the auth check has finished and the user is not authenticated. While
 * /me is still loading, no redirect and no data must be shown.
 */
describe("shouldRedirectToLogin", () => {
  it("does not redirect while the auth check is loading", () => {
    expect(shouldRedirectToLogin(true, false)).toBe(false);
    expect(shouldRedirectToLogin(true, true)).toBe(false);
  });

  it("redirects when loading is done and the user is not authenticated", () => {
    expect(shouldRedirectToLogin(false, false)).toBe(true);
  });

  it("does not redirect for an authenticated user", () => {
    expect(shouldRedirectToLogin(false, true)).toBe(false);
  });
});
