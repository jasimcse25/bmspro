import { z } from "zod";

import { clearTokens, getAccessToken, getRefreshToken, setTokens } from "./tokens";

/**
 * Typed API client for the BMS Engineering Pro AI backend (Phase 1).
 *
 * Base URL comes from NEXT_PUBLIC_API_URL (default http://localhost:8000).
 * No request is made at import time; every function is an explicit call.
 * Errors are honest: non-2xx responses and invalid payloads throw ApiError
 * with the status / validation detail, never silent fallback data.
 *
 * Auth: every protected call sends `Authorization: Bearer <access_token>`
 * (stored in localStorage — see lib/tokens.ts for the honest limitation).
 * `X-Organisation-Id` is sent ONLY as an organisation *selection* within an
 * already-authenticated session (API_SPECIFICATION §2.3); it is never
 * authentication. The interim header-as-auth was removed in Phase 1.
 *
 * Refresh: on a 401 from an authenticated call, the client tries one
 * refresh-token rotation (POST /api/v1/auth/refresh) and retries the call
 * once. If refresh fails, tokens are cleared and the original 401 is
 * re-thrown so the UI can redirect to /login.
 *
 * NOTE (Phase 1 deviation from API_SPECIFICATION §3): list endpoints return
 * a bare JSON array in Phase 1, not the `{items, page, page_size, ...}`
 * envelope. The envelope is deferred; see IMPLEMENTATION_STATUS.md.
 */

export const API_BASE_URL: string =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export function buildApiUrl(path: string, baseUrl: string = API_BASE_URL): string {
  const base = baseUrl.replace(/\/+$/, "");
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${base}${cleanPath}`;
}

export class ApiError extends Error {
  readonly status: number | null;
  readonly body: string | null;

  constructor(message: string, status: number | null = null, body: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }

  /** Human-readable `detail` from the backend error envelope, if present. */
  detail(): string | null {
    if (!this.body) return null;
    try {
      const parsed: unknown = JSON.parse(this.body);
      if (typeof parsed === "object" && parsed !== null && "detail" in parsed) {
        const detail = (parsed as { detail: unknown }).detail;
        return typeof detail === "string" ? detail : null;
      }
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "error" in parsed &&
        typeof (parsed as { error: unknown }).error === "object"
      ) {
        const err = (parsed as { error: { message?: unknown } }).error;
        return typeof err.message === "string" ? err.message : null;
      }
    } catch {
      return null;
    }
    return null;
  }
}

export const HealthSchema = z.object({
  status: z.string(),
  service: z.string().optional(),
  version: z.string().optional(),
});
export type Health = z.infer<typeof HealthSchema>;

export const OrganisationSchema = z.object({
  ai_consent_external_providers: z.boolean().optional(),
  created_at: z.string().optional(),
  data_retention_days: z.number().nullable().optional(),
  edition: z.string().optional(),
  entitlements: z.record(z.unknown()).optional(),
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  updated_at: z.string().optional(),
});
export type Organisation = z.infer<typeof OrganisationSchema>;

export const UserSchema = z.object({
  created_at: z.string(),
  email: z.string(),
  full_name: z.string(),
  id: z.string(),
  last_login_at: z.string().nullable().optional(),
  status: z.string(),
  updated_at: z.string(),
});
export type User = z.infer<typeof UserSchema>;

export const MembershipSummarySchema = z.object({
  organisation_id: z.string(),
  organisation_name: z.string().nullable().optional(),
  role: z.string(),
});
export type MembershipSummary = z.infer<typeof MembershipSummarySchema>;

export const MembershipSchema = z.object({
  accepted_at: z.string().nullable().optional(),
  created_at: z.string(),
  id: z.string(),
  invited_at: z.string().nullable().optional(),
  organisation_id: z.string(),
  role: z.string(),
  updated_at: z.string(),
  user: z
    .object({ email: z.string(), full_name: z.string(), id: z.string() })
    .nullable()
    .optional(),
  user_id: z.string(),
});
export type Membership = z.infer<typeof MembershipSchema>;

export const InvitationSchema = z.object({
  accepted_at: z.string().nullable().optional(),
  created_at: z.string(),
  email: z.string(),
  email_sent: z.boolean().optional(),
  id: z.string(),
  organisation_id: z.string(),
  role: z.string(),
  status: z.string(),
});
export type Invitation = z.infer<typeof InvitationSchema>;

export const TokenResponseSchema = z.object({
  access_token: z.string(),
  active_organisation_id: z.string().nullable().optional(),
  expires_in: z.number(),
  organisations: z.array(OrganisationSchema),
  refresh_token: z.string(),
  token_type: z.string().optional(),
  user: UserSchema,
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

export const MeResponseSchema = z.object({
  active_organisation_id: z.string().nullable().optional(),
  memberships: z.array(MembershipSummarySchema),
  organisations: z.array(OrganisationSchema),
  user: UserSchema,
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const ProjectSchema = z.object({
  client_name: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  id: z.string(),
  name: z.string(),
  organisation_id: z.string(),
  site_address: z.string().nullable().optional(),
  started_at: z.string().nullable().optional(),
  status: z.string(),
  target_completion_at: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type Project = z.infer<typeof ProjectSchema>;

/**
 * IO point as returned by the backend (app/schemas/io_point.py).
 * Phase 0's frontend schema wrongly required `protocol`/`address`; the
 * backend has no such fields — it has `tag`, `signal_type` and
 * `engineering_unit` (mirrored as `unit`). `point_type` is a plain string
 * here because the backend accepts the DATABASE_SCHEMA §6.3 values
 * (AI/AO/DI/DO/AV/BV/MV) plus Phase 0 legacy values.
 */
export const IoPointSchema = z.object({
  created_at: z.string().optional(),
  description: z.string().nullable().optional(),
  engineering_unit: z.string().nullable().optional(),
  id: z.string(),
  is_critical: z.boolean().optional(),
  name: z.string(),
  organisation_id: z.string().optional(),
  point_type: z.string(),
  project_id: z.string(),
  signal_type: z.string().nullable().optional(),
  tag: z.string().nullable().optional(),
  unit: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type IoPoint = z.infer<typeof IoPointSchema>;

export const AiHealthSchema = z.object({
  status: z.string(),
  providers: z
    .record(z.object({ configured: z.boolean(), model: z.string().nullable().optional() }))
    .optional(),
});
export type AiHealth = z.infer<typeof AiHealthSchema>;

type RequestOptions = {
  /** Organisation selection header (validated membership selection only). */
  organisationId?: string;
  init?: RequestInit;
  /** Set false for /auth/* calls so a 401 never triggers a refresh loop. */
  authenticated?: boolean;
};

async function doFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (cause) {
    throw new ApiError(
      `Could not reach the API at ${url}: ${cause instanceof Error ? cause.message : String(cause)}`,
      null,
      null,
    );
  }
}

function buildHeaders(options: RequestOptions, accessToken: string | null): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (options.organisationId) headers["X-Organisation-Id"] = options.organisationId;
  return headers;
}

async function refreshAccessToken(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;
  const response = await doFetch(buildApiUrl("/api/v1/auth/refresh"), {
    body: JSON.stringify({ refresh_token: refreshToken }),
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    clearTokens();
    return false;
  }
  const json: unknown = await response.json().catch(() => null);
  const parsed = TokenResponseSchema.safeParse(json);
  if (!parsed.success) {
    clearTokens();
    return false;
  }
  setTokens(parsed.data.access_token, parsed.data.refresh_token);
  return true;
}

async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<T> {
  const url = buildApiUrl(path);
  const authenticated = options.authenticated !== false;
  const init: RequestInit = { ...options.init };
  if (init.body !== undefined && !init.headers) {
    // JSON bodies set their Content-Type by the caller helpers below.
  }
  const headers = buildHeaders(options, authenticated ? getAccessToken() : null);
  if (init.headers) Object.assign(headers, init.headers as Record<string, string>);

  let response = await doFetch(url, { ...init, headers });
  if (response.status === 401 && authenticated && getRefreshToken()) {
    // One rotation attempt, then retry once with the new access token.
    if (await refreshAccessToken()) {
      const retryHeaders = buildHeaders(options, getAccessToken());
      if (init.headers) Object.assign(retryHeaders, init.headers as Record<string, string>);
      response = await doFetch(url, { ...init, headers: retryHeaders });
    }
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new ApiError(
      `API request failed: ${response.status} ${response.statusText} for ${url}`,
      response.status,
      body || null,
    );
  }

  if (response.status === 204) {
    // No-content success (e.g. DELETE, logout with no body in some paths).
    return undefined as T;
  }
  const json: unknown = await response.json().catch(() => {
    throw new ApiError(`API returned invalid JSON for ${url}`, response.status, null);
  });

  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new ApiError(
      `API response did not match the expected schema for ${url}: ${parsed.error.message}`,
      response.status,
      null,
    );
  }
  return parsed.data;
}

function jsonBody(body: unknown): RequestInit {
  return { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } };
}

// ------------------------------------------------------------------ health
export async function getHealth(): Promise<Health> {
  return requestJson("/api/v1/health", HealthSchema, { authenticated: false });
}

export async function getRootHealth(): Promise<Health> {
  return requestJson("/health", HealthSchema, { authenticated: false });
}

export async function getAiHealth(): Promise<AiHealth> {
  return requestJson("/api/v1/ai/health", AiHealthSchema, { authenticated: false });
}

// -------------------------------------------------------------------- auth
export async function login(email: string, password: string): Promise<TokenResponse> {
  const data = await requestJson("/api/v1/auth/login", TokenResponseSchema, {
    authenticated: false,
    init: { method: "POST", ...jsonBody({ email, password }) },
  });
  setTokens(data.access_token, data.refresh_token);
  return data;
}

export async function register(
  email: string,
  fullName: string,
  password: string,
  organisationName?: string,
): Promise<TokenResponse> {
  const body: Record<string, string> = { email, full_name: fullName, password };
  if (organisationName) body.organisation_name = organisationName;
  const data = await requestJson("/api/v1/auth/register", TokenResponseSchema, {
    authenticated: false,
    init: { method: "POST", ...jsonBody(body) },
  });
  setTokens(data.access_token, data.refresh_token);
  return data;
}

export async function logout(): Promise<void> {
  const refreshToken = getRefreshToken();
  try {
    await requestJson("/api/v1/auth/logout", z.object({}).passthrough(), {
      init: { method: "POST", ...jsonBody({ refresh_token: refreshToken ?? null }) },
    });
  } catch {
    // Logout is best-effort: the server-side revocation may already have
    // happened or the token may be expired — local tokens are cleared
    // regardless so a stale token is never kept.
  } finally {
    clearTokens();
  }
}

export async function getMe(): Promise<MeResponse> {
  return requestJson("/api/v1/auth/me", MeResponseSchema);
}

export async function switchOrganisation(organisationId: string): Promise<TokenResponse> {
  const data = await requestJson("/api/v1/auth/switch-organisation", TokenResponseSchema, {
    init: { method: "POST", ...jsonBody({ organisation_id: organisationId }) },
  });
  setTokens(data.access_token, data.refresh_token);
  return data;
}

// ------------------------------------------------------------ organisations
export async function getOrganisations(): Promise<Organisation[]> {
  return requestJson("/api/v1/organisations", z.array(OrganisationSchema));
}

export async function createOrganisation(name: string): Promise<Organisation> {
  return requestJson("/api/v1/organisations", OrganisationSchema, {
    init: { method: "POST", ...jsonBody({ name }) },
  });
}

export async function getOrganisation(organisationId: string): Promise<Organisation> {
  return requestJson(`/api/v1/organisations/${encodeURIComponent(organisationId)}`, OrganisationSchema);
}

export async function updateOrganisation(
  organisationId: string,
  patch: { ai_consent_external_providers?: boolean; data_retention_days?: number | null; name?: string },
): Promise<Organisation> {
  return requestJson(`/api/v1/organisations/${encodeURIComponent(organisationId)}`, OrganisationSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
  });
}

export async function listMemberships(organisationId: string): Promise<Membership[]> {
  return requestJson(
    `/api/v1/organisations/${encodeURIComponent(organisationId)}/memberships`,
    z.array(MembershipSchema),
  );
}

export async function inviteMember(
  organisationId: string,
  email: string,
  role: string,
): Promise<Membership> {
  return requestJson(
    `/api/v1/organisations/${encodeURIComponent(organisationId)}/memberships`,
    MembershipSchema,
    { init: { method: "POST", ...jsonBody({ email, role }) } },
  );
}

export async function changeMemberRole(
  organisationId: string,
  membershipId: string,
  role: string,
): Promise<Membership> {
  return requestJson(
    `/api/v1/organisations/${encodeURIComponent(organisationId)}/memberships/${encodeURIComponent(membershipId)}`,
    MembershipSchema,
    { init: { method: "PATCH", ...jsonBody({ role }) } },
  );
}

export async function removeMember(organisationId: string, membershipId: string): Promise<void> {
  await requestJson(
    `/api/v1/organisations/${encodeURIComponent(organisationId)}/memberships/${encodeURIComponent(membershipId)}`,
    z.void(),
    { init: { method: "DELETE" } },
  );
}

export async function listInvitations(organisationId: string): Promise<Invitation[]> {
  return requestJson(
    `/api/v1/organisations/${encodeURIComponent(organisationId)}/invitations`,
    z.array(InvitationSchema),
  );
}

// ----------------------------------------------------------------- projects
export async function getProjects(organisationId?: string): Promise<Project[]> {
  return requestJson("/api/v1/projects", z.array(ProjectSchema), { organisationId });
}

export async function createProject(
  input: { code?: string; description?: string; name: string; status?: string },
  organisationId?: string,
): Promise<Project> {
  return requestJson("/api/v1/projects", ProjectSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getProject(projectId: string, organisationId?: string): Promise<Project> {
  return requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}`, ProjectSchema, {
    organisationId,
  });
}

// --------------------------------------------------------------- IO points
export async function getIoPoints(organisationId?: string, projectId?: string): Promise<IoPoint[]> {
  if (projectId) {
    return requestJson(
      `/api/v1/projects/${encodeURIComponent(projectId)}/io-points`,
      z.array(IoPointSchema),
      { organisationId },
    );
  }
  return requestJson("/api/v1/io-points", z.array(IoPointSchema), { organisationId });
}

export async function getIoPointsForProject(
  projectId: string,
  organisationId?: string,
): Promise<IoPoint[]> {
  return getIoPoints(organisationId, projectId);
}
