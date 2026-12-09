"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import * as React from "react";

import {
  getMe,
  login as apiLogin,
  logout as apiLogout,
  register as apiRegister,
  switchOrganisation as apiSwitchOrganisation,
  type MeResponse,
  type MembershipSummary,
  type Organisation,
  type User,
} from "@/lib/api";

/**
 * Auth context (Phase 2).
 *
 * Current user comes from GET /api/v1/auth/me through the Next.js proxy
 * (`app/api/proxy/[...path]/route.ts`). Tokens live in httpOnly cookies
 * set by the proxy — the browser never sees them and nothing is kept in
 * localStorage (Phase 1's `lib/tokens.ts` is deleted). Because the
 * client cannot read httpOnly cookies, "is there a session?" is decided
 * by whether /me succeeds, not by a stored token: the /me query runs on
 * every page load (no `enabled` gate) and `isAuthenticated` is simply
 * `meQuery.isSuccess`. A 401 from /me means "not signed in" and the
 * protected-route guard redirects to /login.
 *
 * Protected routes are guarded client-side by `useRequireAuth()` (see
 * below). That is a UX guard, not a security boundary: the real boundary
 * is the backend, which returns 401 for every unauthenticated tenant
 * request. Pages may flash briefly before the redirect while /me is
 * loading — `isLoading` lets pages render a "Checking sign-in…" state
 * instead of data in that window.
 */

export type AuthState = {
  /** True once /me has resolved (success or failure). */
  isLoading: boolean;
  isAuthenticated: boolean;
  user: User | null;
  organisations: Organisation[];
  memberships: MembershipSummary[];
  activeOrganisation: Organisation | null;
  activeRole: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, fullName: string, password: string, organisationName?: string) => Promise<void>;
  logout: () => Promise<void>;
  switchOrganisation: (organisationId: string) => Promise<void>;
};

const AuthContext = React.createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  // Bumped on login/logout/switch so the /me query re-runs.
  const [sessionVersion, setSessionVersion] = React.useState(0);

  // Always enabled: with httpOnly cookies there is no client-side token
  // to check, so /me itself is the session probe. A 401 is the normal
  // "not signed in" outcome, not an error to retry.
  const meQuery = useQuery({
    queryFn: getMe,
    queryKey: ["me", sessionVersion],
    retry: false,
    staleTime: 60_000,
  });

  const me: MeResponse | undefined = meQuery.data;
  const activeOrganisation: Organisation | null =
    me?.organisations.find((o) => o.id === me.active_organisation_id) ??
    me?.organisations[0] ??
    null;
  const activeRole: string | null =
    me?.memberships.find((m) => m.organisation_id === activeOrganisation?.id)?.role ?? null;

  const value: AuthState = {
    activeOrganisation,
    activeRole,
    isAuthenticated: meQuery.isSuccess,
    isLoading: meQuery.isPending,
    login: async (email, password) => {
      await apiLogin(email, password);
      setSessionVersion((v) => v + 1);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
    logout: async () => {
      await apiLogout();
      setSessionVersion((v) => v + 1);
      queryClient.clear();
    },
    memberships: me?.memberships ?? [],
    organisations: me?.organisations ?? [],
    register: async (email, fullName, password, organisationName) => {
      await apiRegister(email, fullName, password, organisationName);
      setSessionVersion((v) => v + 1);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
    switchOrganisation: async (organisationId) => {
      await apiSwitchOrganisation(organisationId);
      setSessionVersion((v) => v + 1);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
      await queryClient.invalidateQueries({ queryKey: ["io-points"] });
    },
    user: me?.user ?? null,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = React.useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

/** Pure, testable rule for the client-side protected-route guard. */
export function shouldRedirectToLogin(isLoading: boolean, isAuthenticated: boolean): boolean {
  return !isLoading && !isAuthenticated;
}

/**
 * Redirect to /login when the user is not authenticated. Call at the top
 * of every protected page; while `isLoading` the page should render a
 * loading state and no data (real or demo).
 */
export function useRequireAuth(): AuthState {
  const auth = useAuth();
  const router = useRouter();
  React.useEffect(() => {
    if (shouldRedirectToLogin(auth.isLoading, auth.isAuthenticated)) {
      router.replace("/login");
    }
  }, [auth.isLoading, auth.isAuthenticated, router]);
  return auth;
}
