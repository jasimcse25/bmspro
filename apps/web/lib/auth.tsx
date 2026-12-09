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
import { getAccessToken } from "@/lib/tokens";

/**
 * Auth context (Phase 1).
 *
 * Current user comes from GET /api/v1/auth/me; the active organisation is
 * the token's org claim as reported by /me (switching calls
 * POST /api/v1/auth/switch-organisation, which issues fresh tokens scoped
 * to the new org). Tokens live in localStorage — see lib/tokens.ts for the
 * honest limitation (not httpOnly; httpOnly-cookie proxy is Phase 2 work).
 *
 * Protected routes are guarded client-side by `useRequireAuth()` (see
 * below). That is a UX guard, not a security boundary: the real boundary
 * is the backend, which returns 401 for every unauthenticated tenant
 * request. A client-side guard is the only option with localStorage tokens
 * (the server cannot see them), and pages may flash briefly before the
 * redirect while /me is loading — `isLoading` lets pages render a
 * "Checking sign-in…" state instead of demo data in that window.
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
  // Bumped on login/logout/switch so the /me query re-runs even though
  // the token itself lives outside React state (localStorage).
  const [sessionVersion, setSessionVersion] = React.useState(0);
  const [hasToken, setHasToken] = React.useState<boolean>(() => getAccessToken() !== null);

  const meQuery = useQuery({
    enabled: hasToken,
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
    isAuthenticated: hasToken && meQuery.isSuccess,
    isLoading: hasToken && (meQuery.isPending || meQuery.isFetching),
    login: async (email, password) => {
      await apiLogin(email, password);
      setHasToken(true);
      setSessionVersion((v) => v + 1);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
    logout: async () => {
      await apiLogout();
      setHasToken(false);
      setSessionVersion((v) => v + 1);
      queryClient.clear();
    },
    memberships: me?.memberships ?? [],
    organisations: me?.organisations ?? [],
    register: async (email, fullName, password, organisationName) => {
      await apiRegister(email, fullName, password, organisationName);
      setHasToken(true);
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
