/**
 * Token storage (Phase 1).
 *
 * HONEST LIMITATION — read before "fixing" this silently: tokens are kept
 * in localStorage, NOT in an httpOnly cookie. TENANT_SECURITY_DESIGN.md §5.2
 * says "No token material in localStorage" and prefers HttpOnly cookies;
 * Phase 1 ships localStorage anyway because the frontend talks directly to
 * the FastAPI backend (no Next.js API proxy exists yet) and a cookie-based
 * session would need a server-side proxy for every API call. The
 * compensating controls are: short-lived access tokens (15 min), rotating
 * single-use refresh tokens stored hashed server-side, and revocation on
 * logout. Moving to an httpOnly-cookie proxy (Next.js route handlers
 * forwarding to the API) is recorded as Phase 2 hardening in
 * IMPLEMENTATION_STATUS.md — do not claim this storage is httpOnly.
 *
 * Keys are namespaced (`bmspro.*`) so they cannot collide with other apps
 * on the same origin. No token is ever logged.
 */

export const ACCESS_TOKEN_KEY = "bmspro.access_token";
export const REFRESH_TOKEN_KEY = "bmspro.refresh_token";

function storage(): Storage | null {
  // In the browser globalThis IS window, so globalThis.localStorage is the
  // real store. In Node (SSR / Vitest) it is undefined and we return null
  // instead of throwing; tests stub globalThis.localStorage explicitly.
  try {
    const store = (globalThis as { localStorage?: Storage }).localStorage;
    return store ?? null;
  } catch {
    return null;
  }
}

export function getAccessToken(): string | null {
  return storage()?.getItem(ACCESS_TOKEN_KEY) ?? null;
}

export function getRefreshToken(): string | null {
  return storage()?.getItem(REFRESH_TOKEN_KEY) ?? null;
}

export function setTokens(accessToken: string, refreshToken: string): void {
  const store = storage();
  if (!store) return;
  store.setItem(ACCESS_TOKEN_KEY, accessToken);
  store.setItem(REFRESH_TOKEN_KEY, refreshToken);
}

export function clearTokens(): void {
  const store = storage();
  if (!store) return;
  store.removeItem(ACCESS_TOKEN_KEY);
  store.removeItem(REFRESH_TOKEN_KEY);
}

export function hasTokens(): boolean {
  return getAccessToken() !== null;
}
