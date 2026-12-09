import { z } from "zod";

/**
 * Typed API client for the BMS Engineering Pro AI backend (Phase 2).
 *
 * Every request goes through the Next.js proxy at `/api/proxy/...`
 * (`app/api/proxy/[...path]/route.ts`), which forwards to FastAPI and
 * attaches the access token from an httpOnly cookie as a Bearer header.
 * The browser never holds a token and never calls FastAPI directly:
 * no `Authorization` header is built here and nothing is read from
 * localStorage (Phase 1's `lib/tokens.ts` is deleted).
 *
 * `API_BASE_URL` / `buildApiUrl` still describe the *backend* origin
 * (used by the proxy and for display, e.g. the API-health card); they
 * are not request URLs from the browser.
 *
 * Errors are honest: non-2xx responses and invalid payloads throw
 * ApiError with the status / envelope code / detail, never silent
 * fallback data. A 429 (`rate_limited`) gets a friendly message via
 * `ApiError.friendlyMessage()` instead of a generic error.
 *
 * Refresh: on a 401 from an authenticated call, the client tries one
 * refresh-token rotation (POST /api/v1/auth/refresh through the proxy —
 * the refresh token comes from its httpOnly cookie) and retries the call
 * once. If refresh fails, the original 401 is re-thrown so the UI can
 * redirect to /login.
 *
 * Lists (Phase 2): ALL list endpoints return the pagination envelope
 * `{items, page, page_size, total_items, total_pages}` — see
 * `pageSchema` / `Page`. `?page=1&page_size=20`, max 100; invalid
 * values are a 400 from the backend.
 */

export const API_BASE_URL: string =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export const PROXY_PREFIX = "/api/proxy";

export function buildApiUrl(path: string, baseUrl: string = API_BASE_URL): string {
  const base = baseUrl.replace(/\/+$/, "");
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${base}${cleanPath}`;
}

/** Browser-side URL for a backend path: `/api/proxy` + the backend path. */
export function buildProxyUrl(path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${PROXY_PREFIX}${cleanPath}`;
}

export class ApiError extends Error {
  readonly status: number | null;
  readonly body: string | null;
  /** Seconds from the upstream Retry-After header, when present (429s). */
  readonly retryAfter: number | null;

  constructor(
    message: string,
    status: number | null = null,
    body: string | null = null,
    retryAfter: number | null = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.retryAfter = retryAfter;
  }

  /** Parsed backend error envelope, if the body is one. */
  envelope(): { code?: unknown; details?: unknown; message?: unknown } | null {
    if (!this.body) return null;
    try {
      const parsed: unknown = JSON.parse(this.body);
      if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
        const err = (parsed as { error: unknown }).error;
        if (typeof err === "object" && err !== null) return err as { code?: unknown; details?: unknown; message?: unknown };
      }
    } catch {
      return null;
    }
    return null;
  }

  /** Backend error `code` (e.g. `rate_limited`, `duplicate_document`). */
  code(): string | null {
    const code = this.envelope()?.code;
    return typeof code === "string" ? code : null;
  }

  /** Backend error `details` (e.g. `existing_document_id` on a 409). */
  details(): Record<string, unknown> | null {
    const details = this.envelope()?.details;
    return typeof details === "object" && details !== null
      ? (details as Record<string, unknown>)
      : null;
  }

  /** Human-readable `detail` / `message` from the backend error envelope, if present. */
  detail(): string | null {
    const env = this.envelope();
    if (env && typeof env.message === "string") return env.message;
    if (!this.body) return null;
    try {
      const parsed: unknown = JSON.parse(this.body);
      if (typeof parsed === "object" && parsed !== null && "detail" in parsed) {
        const detail = (parsed as { detail: unknown }).detail;
        return typeof detail === "string" ? detail : null;
      }
    } catch {
      return null;
    }
    return null;
  }

  /**
   * User-facing message. Rate limits get a friendly "too many attempts"
   * message (with the Retry-After wait when the backend sent one)
   * instead of the raw envelope text; everything else uses the backend
   * detail, falling back to the generic message.
   */
  friendlyMessage(): string {
    if (this.status === 429 || this.code() === "rate_limited") {
      if (this.retryAfter !== null && this.retryAfter > 0) {
        return `Too many attempts — please wait ${this.retryAfter} second${this.retryAfter === 1 ? "" : "s"} and try again.`;
      }
      return "Too many attempts — please wait a moment and try again.";
    }
    return this.detail() ?? this.message;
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

/**
 * Token response as FastAPI returns it. The browser never sees this
 * shape: the proxy strips `access_token` / `refresh_token` into
 * httpOnly cookies and returns `SessionResponseSchema` instead.
 */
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

/** What the proxy returns for login/register/switch/refresh: the token response minus the tokens. */
export const SessionResponseSchema = TokenResponseSchema.omit({
  access_token: true,
  refresh_token: true,
});
export type SessionResponse = z.infer<typeof SessionResponseSchema>;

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
 * `controller_id` / `equipment_id` / `system_id` were added to the
 * response in Phase 2. `point_type` is a plain string: the backend
 * accepts the DATABASE_SCHEMA §6.3 values (AI/AO/DI/DO/AV/BV/MV) plus
 * Phase 0 legacy values.
 */
export const IoPointSchema = z.object({
  controller_id: z.string().nullable().optional(),
  created_at: z.string().optional(),
  description: z.string().nullable().optional(),
  engineering_unit: z.string().nullable().optional(),
  equipment_id: z.string().nullable().optional(),
  id: z.string(),
  is_critical: z.boolean().optional(),
  name: z.string(),
  organisation_id: z.string().optional(),
  point_type: z.string(),
  project_id: z.string(),
  signal_type: z.string().nullable().optional(),
  system_id: z.string().nullable().optional(),
  tag: z.string().nullable().optional(),
  unit: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type IoPoint = z.infer<typeof IoPointSchema>;

export const AiHealthSchema = z.object({
  /** Default provider reported by the gateway (Phase 4: "gemini" per Md). */
  default_provider: z.string().nullable().optional(),
  /** Default model, when the gateway reports one (Phase 4: unset). */
  default_model: z.string().nullable().optional(),
  status: z.string(),
  providers: z
    .record(
      z.object({
        /** The gateway reports `{status: "configured" | "not_configured"}` (see
        AiOrchestrationService.get_health). `configured` is accepted as an
        alternate spelling for tolerance. Coordinator fix (Phase 6): the
        strict schema previously required `configured: boolean`, which the
        live endpoint never returns — `getAiHealth()` failed validation on
        the real response, so every page used the legacy reader instead. */
        status: z.string().optional(),
        configured: z.boolean().optional(),
        model: z.string().nullable().optional(),
      }),
    )
    .optional(),
});
export type AiHealth = z.infer<typeof AiHealthSchema>;

/**
 * Lenient shape for the legacy /ai/health endpoint. The gateway has
 * reported provider health both as `{configured: boolean}` and as
 * `{status: "configured" | "not_configured"}` across phases; accept
 * either so the AI page's "Not configured" fallback never breaks on a
 * shape change. `legacyProviderHealthy` resolves the two spellings.
 */
export const LegacyAiHealthSchema = z.object({
  /** Default provider reported by the gateway (Phase 4: "gemini" per Md). */
  default_provider: z.string().nullable().optional(),
  /** Default model, when the gateway reports one (Phase 4: unset). */
  default_model: z.string().nullable().optional(),
  providers: z
    .record(
      z.object({
        configured: z.boolean().optional(),
        model: z.string().nullable().optional(),
        status: z.string().optional(),
      }),
    )
    .optional(),
  status: z.string(),
});
export type LegacyAiHealth = z.infer<typeof LegacyAiHealthSchema>;

export function legacyProviderHealthy(
  info: { configured?: boolean; status?: string } | undefined,
): boolean {
  if (!info) return false;
  if (typeof info.configured === "boolean") return info.configured;
  return info.status === "configured";
}

// ------------------------------------------------------------ pagination
/** The Phase 2 list envelope (API_SPECIFICATION §3). */
export function pageSchema<T>(itemSchema: z.ZodType<T>) {
  return z.object({
    items: z.array(itemSchema),
    page: z.number(),
    page_size: z.number(),
    total_items: z.number(),
    total_pages: z.number(),
  });
}
export type Page<T> = {
  items: T[];
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
};

/** `?page=…&page_size=…` query string for list endpoints (max 100). */
export function listParams(page: number = 1, pageSize: number = 20): string {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  return `?${params.toString()}`;
}

// -------------------------------------------------------------- dashboard
export const AuditActivitySchema = z.object({
  action: z.string(),
  created_at: z.string(),
  id: z.string(),
  resource_id: z.string().nullable().optional(),
  resource_type: z.string(),
  user_id: z.string().nullable().optional(),
});
export type AuditActivity = z.infer<typeof AuditActivitySchema>;

export const DashboardSummarySchema = z.object({
  buildings_count: z.number(),
  controllers_count: z.number(),
  documents_count: z.number(),
  equipment_count: z.number(),
  io_points_count: z.number(),
  projects_count: z.number(),
  recent_activity: z.array(AuditActivitySchema),
  systems_count: z.number(),
});
export type DashboardSummary = z.infer<typeof DashboardSummarySchema>;

// --------------------------------------------------------------- entities
export const BuildingSchema = z.object({
  address: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
  created_at: z.string(),
  created_by: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  floor_area_m2: z.number().nullable().optional(),
  floors: z.number().nullable().optional(),
  id: z.string(),
  metadata: z.record(z.unknown()).optional(),
  name: z.string(),
  organisation_id: z.string(),
  project_id: z.string(),
  updated_at: z.string(),
});
export type Building = z.infer<typeof BuildingSchema>;

export const SystemSchema = z.object({
  building_id: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
  created_at: z.string(),
  created_by: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  id: z.string(),
  metadata: z.record(z.unknown()).optional(),
  name: z.string(),
  organisation_id: z.string(),
  project_id: z.string(),
  system_type: z.string(),
  updated_at: z.string(),
});
export type System = z.infer<typeof SystemSchema>;

export const EquipmentSchema = z.object({
  building_id: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
  created_at: z.string(),
  created_by: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  equipment_type: z.string(),
  id: z.string(),
  location: z.string().nullable().optional(),
  manufacturer: z.string().nullable().optional(),
  metadata: z.record(z.unknown()).optional(),
  model: z.string().nullable().optional(),
  name: z.string(),
  organisation_id: z.string(),
  project_id: z.string(),
  system_id: z.string().nullable().optional(),
  tag: z.string().nullable().optional(),
  updated_at: z.string(),
});
export type Equipment = z.infer<typeof EquipmentSchema>;

export const ControllerSchema = z.object({
  building_id: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
  controller_type: z.string(),
  created_at: z.string(),
  created_by: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  equipment_id: z.string().nullable().optional(),
  firmware_version: z.string().nullable().optional(),
  id: z.string(),
  metadata: z.record(z.unknown()).optional(),
  model: z.string().nullable().optional(),
  name: z.string(),
  network_address: z.string().nullable().optional(),
  organisation_id: z.string(),
  project_id: z.string(),
  system_id: z.string().nullable().optional(),
  updated_at: z.string(),
  vendor: z.string().nullable().optional(),
});
export type Controller = z.infer<typeof ControllerSchema>;

// -------------------------------------------------------------- documents
export const DocumentRevisionSchema = z.object({
  content_type: z.string().nullable().optional(),
  created_at: z.string(),
  document_id: z.string(),
  filename: z.string(),
  id: z.string(),
  revision_number: z.number(),
  sha256: z.string(),
  size_bytes: z.number(),
  storage_path: z.string(),
  uploaded_by: z.string().nullable().optional(),
});
export type DocumentRevision = z.infer<typeof DocumentRevisionSchema>;

export const DocumentSchema = z.object({
  created_at: z.string(),
  created_by: z.string().nullable().optional(),
  current_revision: DocumentRevisionSchema.nullable().optional(),
  current_revision_id: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  id: z.string(),
  name: z.string(),
  organisation_id: z.string(),
  project_id: z.string().nullable().optional(),
  revision_count: z.number(),
  updated_at: z.string(),
});
export type Document = z.infer<typeof DocumentSchema>;

export const DocumentDetailSchema = DocumentSchema.extend({
  revisions: z.array(DocumentRevisionSchema),
});
export type DocumentDetail = z.infer<typeof DocumentDetailSchema>;

// ------------------------------------------------------------ IO bulk ops
export const RowIssueSchema = z.object({
  errors: z.array(z.string()),
  row: z.number(),
  tag: z.string().nullable().optional(),
});
export type RowIssue = z.infer<typeof RowIssueSchema>;

export const ImportSummarySchema = z.object({
  errors: z.array(RowIssueSchema),
  failed: z.number(),
  imported: z.number(),
  skipped: z.number(),
  updated: z.number(),
});
export type ImportSummary = z.infer<typeof ImportSummarySchema>;

export const ValidateResponseSchema = z.object({
  issues: z.array(RowIssueSchema),
  rows_with_issues: z.number(),
  total_rows: z.number(),
});
export type ValidateResponse = z.infer<typeof ValidateResponseSchema>;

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

function buildHeaders(options: RequestOptions): Record<string, string> {
  // No Authorization header is built in the browser: the proxy attaches
  // the httpOnly-cookie token as Bearer server-side.
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.organisationId) headers["X-Organisation-Id"] = options.organisationId;
  return headers;
}

function parseRetryAfter(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

async function throwApiError(response: Response, url: string): Promise<never> {
  const body = await response.text().catch(() => "");
  throw new ApiError(
    `API request failed: ${response.status} ${response.statusText} for ${url}`,
    response.status,
    body || null,
    parseRetryAfter(response),
  );
}

async function refreshAccessToken(): Promise<boolean> {
  // The refresh token comes from its httpOnly cookie (read by the proxy);
  // the browser sends no token material with this call.
  const response = await doFetch(buildProxyUrl("/api/v1/auth/refresh"), {
    credentials: "same-origin",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) return false;
  const json: unknown = await response.json().catch(() => null);
  return SessionResponseSchema.safeParse(json).success;
}

async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<T> {
  const url = buildProxyUrl(path);
  const authenticated = options.authenticated !== false;
  const init: RequestInit = { ...options.init, credentials: "same-origin" };
  const headers = buildHeaders(options);
  if (init.headers) Object.assign(headers, init.headers as Record<string, string>);

  let response = await doFetch(url, { ...init, headers });
  if (response.status === 401 && authenticated) {
    // One rotation attempt, then retry once with the new cookie.
    if (await refreshAccessToken()) {
      response = await doFetch(url, { ...init, headers });
    }
  }

  if (!response.ok) {
    await throwApiError(response, url);
  }

  if (response.status === 204) {
    // No-content success (e.g. DELETE).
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

/** POST a FormData body (document upload, IO CSV import) and parse the JSON response. */
async function requestForm<T>(
  path: string,
  form: FormData,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<T> {
  const url = buildProxyUrl(path);
  const headers = buildHeaders(options);
  let response = await doFetch(url, {
    body: form,
    credentials: "same-origin",
    headers,
    method: "POST",
  });
  if (response.status === 401 && options.authenticated !== false) {
    if (await refreshAccessToken()) {
      response = await doFetch(url, {
        body: form,
        credentials: "same-origin",
        headers,
        method: "POST",
      });
    }
  }
  if (!response.ok) {
    await throwApiError(response, url);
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

/** POST/GET a binary response (IO export CSV) and return it as a Blob. */
async function requestBlob(
  path: string,
  options: RequestOptions = {},
): Promise<Blob> {
  const url = buildProxyUrl(path);
  const init: RequestInit = { ...options.init, credentials: "same-origin" };
  const headers = buildHeaders(options);
  if (init.headers) Object.assign(headers, init.headers as Record<string, string>);
  let response = await doFetch(url, { ...init, headers });
  if (response.status === 401 && options.authenticated !== false) {
    if (await refreshAccessToken()) {
      response = await doFetch(url, { ...init, headers });
    }
  }
  if (!response.ok) {
    await throwApiError(response, url);
  }
  return response.blob();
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

/** Lenient legacy health read for the AI page's provider fallback. */
export async function getLegacyAiHealth(): Promise<LegacyAiHealth> {
  return requestJson("/api/v1/ai/health", LegacyAiHealthSchema, { authenticated: false });
}

// -------------------------------------------------------------------- auth
export async function login(email: string, password: string): Promise<SessionResponse> {
  return requestJson("/api/v1/auth/login", SessionResponseSchema, {
    authenticated: false,
    init: { method: "POST", ...jsonBody({ email, password }) },
  });
}

export async function register(
  email: string,
  fullName: string,
  password: string,
  organisationName?: string,
): Promise<SessionResponse> {
  const body: Record<string, string> = { email, full_name: fullName, password };
  if (organisationName) body.organisation_name = organisationName;
  return requestJson("/api/v1/auth/register", SessionResponseSchema, {
    authenticated: false,
    init: { method: "POST", ...jsonBody(body) },
  });
}

export async function logout(): Promise<void> {
  try {
    // The proxy reads the refresh token from its cookie and clears both
    // cookies after forwarding the revocation to the backend.
    await requestJson("/api/v1/auth/logout", z.object({}).passthrough(), {
      init: { method: "POST" },
    });
  } catch {
    // Logout is best-effort: the server-side revocation may already have
    // happened or the token may be expired — the proxy clears the cookies
    // regardless so a stale session is never kept.
  }
}

export async function getMe(): Promise<MeResponse> {
  return requestJson("/api/v1/auth/me", MeResponseSchema);
}

export async function switchOrganisation(organisationId: string): Promise<SessionResponse> {
  return requestJson("/api/v1/auth/switch-organisation", SessionResponseSchema, {
    init: { method: "POST", ...jsonBody({ organisation_id: organisationId }) },
  });
}

// ------------------------------------------------------------ organisations
export async function getOrganisations(
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<Organisation>> {
  return requestJson(`/api/v1/organisations${listParams(page, pageSize)}`, pageSchema(OrganisationSchema));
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

export async function listMemberships(
  organisationId: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<Membership>> {
  return requestJson(
    `/api/v1/organisations/${encodeURIComponent(organisationId)}/memberships${listParams(page, pageSize)}`,
    pageSchema(MembershipSchema),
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

export async function listInvitations(
  organisationId: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<Invitation>> {
  return requestJson(
    `/api/v1/organisations/${encodeURIComponent(organisationId)}/invitations${listParams(page, pageSize)}`,
    pageSchema(InvitationSchema),
  );
}

// ----------------------------------------------------------------- projects
export async function getProjects(
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<Project>> {
  return requestJson(`/api/v1/projects${listParams(page, pageSize)}`, pageSchema(ProjectSchema), {
    organisationId,
  });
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

// --------------------------------------------------------------- dashboard
export async function getDashboardSummary(organisationId?: string): Promise<DashboardSummary> {
  return requestJson("/api/v1/dashboard/summary", DashboardSummarySchema, { organisationId });
}

// -------------------------------------------------------- buildings etc.
export type BuildingInput = {
  address?: string;
  code?: string;
  description?: string;
  floor_area_m2?: number;
  floors?: number;
  name: string;
};

export async function listBuildings(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<Building>> {
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/buildings${listParams(page, pageSize)}`,
    pageSchema(BuildingSchema),
    { organisationId },
  );
}

export async function createBuilding(
  projectId: string,
  input: BuildingInput,
  organisationId?: string,
): Promise<Building> {
  return requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}/buildings`, BuildingSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function updateBuilding(
  buildingId: string,
  patch: Partial<BuildingInput>,
  organisationId?: string,
): Promise<Building> {
  return requestJson(`/api/v1/buildings/${encodeURIComponent(buildingId)}`, BuildingSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteBuilding(buildingId: string, organisationId?: string): Promise<void> {
  await requestJson(`/api/v1/buildings/${encodeURIComponent(buildingId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

export type SystemInput = {
  building_id?: string | null;
  code?: string;
  description?: string;
  name: string;
  system_type?: string;
};

export async function listSystems(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<System>> {
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/systems${listParams(page, pageSize)}`,
    pageSchema(SystemSchema),
    { organisationId },
  );
}

export async function createSystem(
  projectId: string,
  input: SystemInput,
  organisationId?: string,
): Promise<System> {
  return requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}/systems`, SystemSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function updateSystem(
  systemId: string,
  patch: Partial<SystemInput>,
  organisationId?: string,
): Promise<System> {
  return requestJson(`/api/v1/systems/${encodeURIComponent(systemId)}`, SystemSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteSystem(systemId: string, organisationId?: string): Promise<void> {
  await requestJson(`/api/v1/systems/${encodeURIComponent(systemId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

export type EquipmentInput = {
  building_id?: string | null;
  code?: string;
  description?: string;
  equipment_type?: string;
  location?: string;
  manufacturer?: string;
  model?: string;
  name: string;
  system_id: string;
  tag?: string;
};

export async function listEquipment(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<Equipment>> {
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/equipment${listParams(page, pageSize)}`,
    pageSchema(EquipmentSchema),
    { organisationId },
  );
}

export async function createEquipment(
  projectId: string,
  input: EquipmentInput,
  organisationId?: string,
): Promise<Equipment> {
  return requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}/equipment`, EquipmentSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function updateEquipment(
  equipmentId: string,
  patch: Partial<EquipmentInput>,
  organisationId?: string,
): Promise<Equipment> {
  return requestJson(`/api/v1/equipment/${encodeURIComponent(equipmentId)}`, EquipmentSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteEquipment(equipmentId: string, organisationId?: string): Promise<void> {
  await requestJson(`/api/v1/equipment/${encodeURIComponent(equipmentId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

export type ControllerInput = {
  building_id?: string | null;
  code?: string;
  controller_type?: string;
  description?: string;
  equipment_id?: string | null;
  firmware_version?: string;
  model?: string;
  name: string;
  network_address?: string;
  system_id?: string | null;
  vendor?: string;
};

export async function listControllers(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<Controller>> {
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/controllers${listParams(page, pageSize)}`,
    pageSchema(ControllerSchema),
    { organisationId },
  );
}

export async function createController(
  projectId: string,
  input: ControllerInput,
  organisationId?: string,
): Promise<Controller> {
  return requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}/controllers`, ControllerSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function updateController(
  controllerId: string,
  patch: Partial<ControllerInput>,
  organisationId?: string,
): Promise<Controller> {
  return requestJson(`/api/v1/controllers/${encodeURIComponent(controllerId)}`, ControllerSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteController(controllerId: string, organisationId?: string): Promise<void> {
  await requestJson(`/api/v1/controllers/${encodeURIComponent(controllerId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

// --------------------------------------------------------------- documents
export async function listDocuments(
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { project_id?: string; search?: string } = {},
): Promise<Page<Document>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.project_id) params.set("project_id", filters.project_id);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`/api/v1/documents?${params.toString()}`, pageSchema(DocumentSchema), {
    organisationId,
  });
}

export async function getDocument(documentId: string, organisationId?: string): Promise<DocumentDetail> {
  return requestJson(`/api/v1/documents/${encodeURIComponent(documentId)}`, DocumentDetailSchema, {
    organisationId,
  });
}

export async function updateDocument(
  documentId: string,
  patch: { description?: string | null; name?: string; project_id?: string | null },
  organisationId?: string,
): Promise<Document> {
  return requestJson(`/api/v1/documents/${encodeURIComponent(documentId)}`, DocumentSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteDocument(documentId: string, organisationId?: string): Promise<void> {
  await requestJson(`/api/v1/documents/${encodeURIComponent(documentId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

export type DocumentUploadInput = {
  description?: string;
  file: File;
  name?: string;
  project_id?: string;
};

/**
 * Multipart upload. A 409 means the exact bytes already exist as a
 * different document in this organisation — the ApiError carries
 * `details.existing_document_id` / `existing_document_name` and the
 * caller surfaces "This file already exists as <name>".
 */
export async function uploadDocument(
  input: DocumentUploadInput,
  organisationId?: string,
): Promise<Document> {
  const form = new FormData();
  form.append("file", input.file);
  if (input.project_id) form.append("project_id", input.project_id);
  if (input.name) form.append("name", input.name);
  if (input.description) form.append("description", input.description);
  return requestForm("/api/v1/documents", form, DocumentSchema, { organisationId });
}

export async function uploadRevision(
  documentId: string,
  file: File,
  organisationId?: string,
): Promise<DocumentRevision> {
  const form = new FormData();
  form.append("file", file);
  return requestForm(
    `/api/v1/documents/${encodeURIComponent(documentId)}/revisions`,
    form,
    DocumentRevisionSchema,
    { organisationId },
  );
}

/** Plain anchor href — the browser sends the httpOnly cookies with it. */
export function getDocumentDownloadUrl(documentId: string): string {
  return buildProxyUrl(`/api/v1/documents/${encodeURIComponent(documentId)}/download`);
}

export function getRevisionDownloadUrl(documentId: string, revisionId: string): string {
  return buildProxyUrl(
    `/api/v1/documents/${encodeURIComponent(documentId)}/revisions/${encodeURIComponent(revisionId)}/download`,
  );
}

// --------------------------------------------------------------- IO points
export async function getIoPoints(
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  projectId?: string,
): Promise<Page<IoPoint>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (projectId) params.set("project_id", projectId);
  return requestJson(`/api/v1/io-points?${params.toString()}`, pageSchema(IoPointSchema), {
    organisationId,
  });
}

export async function getIoPointsForProject(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<IoPoint>> {
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/io-points${listParams(page, pageSize)}`,
    pageSchema(IoPointSchema),
    { organisationId },
  );
}

export async function createIoPoint(
  projectId: string,
  input: {
    description?: string;
    engineering_unit?: string;
    is_critical?: boolean;
    name: string;
    point_type?: string;
    signal_type?: string;
    tag?: string;
  },
  organisationId?: string,
): Promise<IoPoint> {
  return requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}/io-points`, IoPointSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

/** CSV template download — plain anchor href through the proxy. */
export function getIoTemplateUrl(): string {
  return buildProxyUrl("/api/v1/io-points/template");
}

/**
 * CSV import (multipart). XLSX is NOT implemented by the backend — the UI
 * must say so and only accept `.csv`. Returns per-row errors without
 * failing the whole file.
 */
export async function importIoPoints(file: File, organisationId?: string): Promise<ImportSummary> {
  const form = new FormData();
  form.append("file", file);
  return requestForm("/api/v1/io-points/import", form, ImportSummarySchema, { organisationId });
}

/** CSV export (POST, optional project filter) — returns the file as a Blob. */
export async function exportIoPoints(
  projectId?: string,
  organisationId?: string,
): Promise<Blob> {
  return requestBlob("/api/v1/io-points/export", {
    init: { method: "POST", ...jsonBody({ project_id: projectId ?? null }) },
    organisationId,
  });
}

/** JSON validation: returns per-row issues for the given rows. */
export async function validateIoPoints(
  rows: Record<string, unknown>[],
  projectId?: string,
  organisationId?: string,
): Promise<ValidateResponse> {
  return requestJson("/api/v1/io-points/validate", ValidateResponseSchema, {
    init: { method: "POST", ...jsonBody({ project_id: projectId ?? null, rows }) },
    organisationId,
  });
}

// ------------------------------------------------------------- AI gateway
// Phase 3 (API_SPECIFICATION.md §28, DATABASE_SCHEMA.md §12).
//
// Contract notes:
// - GET /ai/providers returns a bare array (not the page envelope).
// - POST /ai/sessions returns 202 {ai_session_id, status:"running"}.
// - GET /ai/sessions/{id}/usage returns usage rows (array or envelope —
//   both are accepted; see getAiSessionUsage).
// - Every AI result carries {ai_generated:true, unverified:true,
//   disclaimer:"AI-generated engineering assistance. Verify before use.
//   Do not deploy to live equipment."} — see lib/ai.ts AI_DISCLAIMER.
// - An unauthorised external send is 422 ai_authorisation_required and
//   NO provider call is made; the UI surfaces it as a consent prompt and
//   never auto-retries with authorisation the user did not give.
// - No provider is configured in the dev VM: providers report
//   "Not configured" honestly and no AI call is faked.

export const AiProviderSchema = z.object({
  healthy: z.boolean(),
  last_checked_at: z.string().nullable().optional(),
  latency_ms: z.number().nullable().optional(),
  model: z.string().nullable().optional(),
  provider: z.string(),
});
export type AiProvider = z.infer<typeof AiProviderSchema>;

/**
 * AI session. `result` is opaque structured output (shape depends on
 * task_type) — the UI renders it generically via lib/ai.ts
 * `resultToText` / `extractFindings`, never inventing fields.
 */
export const AiSessionSchema = z.object({
  ai_generated: z.boolean().optional(),
  authorised_to_send_externally: z.boolean().optional(),
  completed_at: z.string().nullable().optional(),
  created_at: z.string().optional(),
  disclaimer: z.string().nullable().optional(),
  document_id: z.string().nullable().optional(),
  error_message: z.string().nullable().optional(),
  /** "local" for deterministic local extraction, "provider" for a real provider call. */
  extraction_mode: z.string().nullable().optional(),
  fallback_used: z.boolean().optional(),
  id: z.string(),
  input_summary: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  organisation_id: z.string().optional(),
  output_summary: z.string().nullable().optional(),
  project_id: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  result: z.unknown().optional(),
  started_at: z.string().nullable().optional(),
  status: z.string(),
  task_type: z.string(),
  unverified: z.boolean().optional(),
  updated_at: z.string().optional(),
  user_id: z.string().optional(),
});
export type AiSession = z.infer<typeof AiSessionSchema>;

export const AiSessionCreateResponseSchema = z.object({
  ai_session_id: z.string(),
  status: z.string(),
});
export type AiSessionCreateResponse = z.infer<typeof AiSessionCreateResponseSchema>;

export const AiUsageRecordSchema = z.object({
  ai_session_id: z.string().optional(),
  completed_at: z.string().nullable().optional(),
  completion_tokens: z.number().nullable().optional(),
  cost_estimate: z.union([z.number(), z.string()]).nullable().optional(),
  created_at: z.string().optional(),
  currency: z.string().nullable().optional(),
  fallback_used: z.boolean().nullable().optional(),
  id: z.string().optional(),
  latency_ms: z.number().nullable().optional(),
  model: z.string(),
  prompt_tokens: z.number().nullable().optional(),
  provider: z.string(),
  status: z.string(),
  total_tokens: z.number().nullable().optional(),
});
export type AiUsageRecord = z.infer<typeof AiUsageRecordSchema>;

export async function listAiProviders(): Promise<AiProvider[]> {
  return requestJson("/api/v1/ai/providers", z.array(AiProviderSchema));
}

export async function getAiProviderHealth(provider: string): Promise<AiProvider> {
  return requestJson(`/api/v1/ai/providers/${encodeURIComponent(provider)}/health`, AiProviderSchema);
}

export async function listAiSessions(
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { project_id?: string; provider?: string; status?: string; task_type?: string } = {},
): Promise<Page<AiSession>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.project_id) params.set("project_id", filters.project_id);
  if (filters.task_type) params.set("task_type", filters.task_type);
  if (filters.status) params.set("status", filters.status);
  if (filters.provider) params.set("provider", filters.provider);
  return requestJson(`/api/v1/ai/sessions?${params.toString()}`, pageSchema(AiSessionSchema), {
    organisationId,
  });
}

export type AiSessionInput = {
  authorised_to_send_externally?: boolean;
  document_id?: string;
  input: string;
  model?: string;
  project_id?: string;
  provider?: string;
  task_type: string;
};

export async function createAiSession(
  input: AiSessionInput,
  organisationId?: string,
): Promise<AiSessionCreateResponse> {
  const body: Record<string, unknown> = { input: input.input, task_type: input.task_type };
  if (input.project_id) body.project_id = input.project_id;
  if (input.document_id) body.document_id = input.document_id;
  if (input.provider) body.provider = input.provider;
  if (input.model) body.model = input.model;
  if (input.authorised_to_send_externally !== undefined) {
    body.authorised_to_send_externally = input.authorised_to_send_externally;
  }
  return requestJson("/api/v1/ai/sessions", AiSessionCreateResponseSchema, {
    init: { method: "POST", ...jsonBody(body) },
    organisationId,
  });
}

export async function getAiSession(sessionId: string, organisationId?: string): Promise<AiSession> {
  return requestJson(`/api/v1/ai/sessions/${encodeURIComponent(sessionId)}`, AiSessionSchema, {
    organisationId,
  });
}

export async function cancelAiSession(sessionId: string, organisationId?: string): Promise<AiSession> {
  return requestJson(
    `/api/v1/ai/sessions/${encodeURIComponent(sessionId)}/cancel`,
    AiSessionSchema,
    { init: { method: "POST", ...jsonBody({}) }, organisationId },
  );
}

/**
 * Usage/cost for one session (owner/admin only — a 403 is expected for
 * other roles and the UI hides the usage section). Accepts both the
 * page envelope and a bare array; the contract shows a bare array.
 */
export async function getAiSessionUsage(
  sessionId: string,
  organisationId?: string,
): Promise<AiUsageRecord[]> {
  const parsed = await requestJson(
    `/api/v1/ai/sessions/${encodeURIComponent(sessionId)}/usage`,
    z.union([pageSchema(AiUsageRecordSchema), z.array(AiUsageRecordSchema)]),
    { organisationId },
  );
  return Array.isArray(parsed) ? parsed : parsed.items;
}

/** Convenience: analyse a document → 202 {ai_session_id}. The real
 * backend (AnalyseDocumentRequest, extra="forbid") accepts only
 * {document_id, project_id?, authorised_to_send_externally?} — there is
 * no `task` field. */
export async function analyseDocument(
  documentId: string,
  options: { authorised_to_send_externally?: boolean; project_id?: string } = {},
  organisationId?: string,
): Promise<AiSessionCreateResponse> {
  const body: Record<string, unknown> = { document_id: documentId };
  if (options.project_id) body.project_id = options.project_id;
  if (options.authorised_to_send_externally !== undefined) {
    body.authorised_to_send_externally = options.authorised_to_send_externally;
  }
  return requestJson("/api/v1/ai/analyse-document", AiSessionCreateResponseSchema, {
    init: { method: "POST", ...jsonBody(body) },
    organisationId,
  });
}

/**
 * Project-scoped extraction (API_SPECIFICATION §16):
 * POST /projects/{id}/requirements/extract → 202 {ai_session_id}.
 * Same extraction as /ai/analyse-document; the document must belong to
 * the project (or to no project).
 */
export async function extractRequirements(
  projectId: string,
  documentId: string,
  options: { authorised_to_send_externally?: boolean } = {},
  organisationId?: string,
): Promise<AiSessionCreateResponse> {
  const body: Record<string, unknown> = { document_id: documentId };
  if (options.authorised_to_send_externally !== undefined) {
    body.authorised_to_send_externally = options.authorised_to_send_externally;
  }
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/requirements/extract`,
    AiSessionCreateResponseSchema,
    { init: { method: "POST", ...jsonBody(body) }, organisationId },
  );
}

/** Convenience: review requirements (advisory findings only) → 202. */
export async function reviewRequirements(
  projectId: string,
  requirementIds?: string[],
  organisationId?: string,
): Promise<AiSessionCreateResponse> {
  const body: Record<string, unknown> = { project_id: projectId };
  if (requirementIds) body.requirement_ids = requirementIds;
  return requestJson("/api/v1/ai/review-requirements", AiSessionCreateResponseSchema, {
    init: { method: "POST", ...jsonBody(body) },
    organisationId,
  });
}

/** Convenience: explain an engineering issue → 202. */
export async function explainIssue(
  input: { description?: string; issue_id?: string; project_id: string },
  organisationId?: string,
): Promise<AiSessionCreateResponse> {
  return requestJson("/api/v1/ai/explain-issue", AiSessionCreateResponseSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

// ------------------------------------------------------------ requirements
// API_SPECIFICATION.md §16, DATABASE_SCHEMA.md §7.1.
// requirement_status: draft | in_review | approved | implemented |
// verified | rejected. `ai_extracted` requirements always need human
// review; verify records verified_by/verified_at.
export const RequirementSchema = z.object({
  ai_extracted: z.boolean().optional(),
  ai_session_id: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  /** Extraction confidence (0–1), only when the backend returns it. */
  confidence: z.number().nullable().optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  id: z.string(),
  organisation_id: z.string().optional(),
  priority: z.string().nullable().optional(),
  project_id: z.string(),
  reference: z.string(),
  source_document_id: z.string().nullable().optional(),
  status: z.string(),
  title: z.string(),
  updated_at: z.string().optional(),
  verified_at: z.string().nullable().optional(),
  verified_by: z.string().nullable().optional(),
});
export type Requirement = z.infer<typeof RequirementSchema>;

export type RequirementInput = {
  category?: string;
  description?: string;
  priority?: string;
  reference: string;
  source_document_id?: string;
  title: string;
};

/**
 * Item routes are FLAT (/requirements/{id}) — only the collection and
 * the extract endpoint are nested under the project (real backend,
 * app/api/v1/requirements.py). The task contract's nested item routes
 * do not exist; see the drift note in the final report.
 */
function requirementItemPath(requirementId: string): string {
  return `/api/v1/requirements/${encodeURIComponent(requirementId)}`;
}

function requirementCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/requirements`;
}

export async function listRequirements(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { ai_extracted?: boolean; category?: string; search?: string; status?: string } = {},
): Promise<Page<Requirement>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.status) params.set("status", filters.status);
  if (filters.category) params.set("category", filters.category);
  if (filters.ai_extracted !== undefined) params.set("ai_extracted", String(filters.ai_extracted));
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${requirementCollectionPath(projectId)}?${params.toString()}`, pageSchema(RequirementSchema), {
    organisationId,
  });
}

export async function createRequirement(
  projectId: string,
  input: RequirementInput,
  organisationId?: string,
): Promise<Requirement> {
  return requestJson(requirementCollectionPath(projectId), RequirementSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getRequirement(
  projectId: string,
  requirementId: string,
  organisationId?: string,
): Promise<Requirement> {
  return requestJson(requirementItemPath(requirementId), RequirementSchema, { organisationId });
}

export async function updateRequirement(
  projectId: string,
  requirementId: string,
  patch: Partial<RequirementInput> & { status?: string },
  organisationId?: string,
): Promise<Requirement> {
  return requestJson(requirementItemPath(requirementId), RequirementSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteRequirement(
  projectId: string,
  requirementId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(requirementItemPath(requirementId), z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

/** Mark verified — sets status=verified, verified_by/verified_at. */
export async function verifyRequirement(
  projectId: string,
  requirementId: string,
  note?: string,
  organisationId?: string,
): Promise<Requirement> {
  return requestJson(`${requirementItemPath(requirementId)}/verify`, RequirementSchema, {
    init: { method: "POST", ...jsonBody(note ? { note } : {}) },
    organisationId,
  });
}

/**
 * Mark rejected — dedicated endpoint (a bare PATCH of status to
 * "rejected" is a 400 on the real backend: "Use /verify or /reject").
 * Records verified_by/verified_at like verify.
 */
export async function rejectRequirement(
  projectId: string,
  requirementId: string,
  note?: string,
  organisationId?: string,
): Promise<Requirement> {
  return requestJson(`${requirementItemPath(requirementId)}/reject`, RequirementSchema, {
    init: { method: "POST", ...jsonBody(note ? { note } : {}) },
    organisationId,
  });
}

// ------------------------------------------------------- control sequences
// API_SPECIFICATION.md §17, DATABASE_SCHEMA.md §7.2. SDS / SOO.
// document_status: draft | in_review | approved | superseded | archived.
//
// DRIFT (real backend vs task contract): the task contract said
// /projects/{id}/sequences, but the backend implements the spec §17
// base /projects/{id}/control-sequences with FLAT item routes
// /control-sequences/{id} (app/api/v1/control_sequences.py). This
// client follows the real backend. There is also a dedicated draft
// endpoint POST .../control-sequences/draft (see draftControlSequence)
// — drafting is NOT a generic AI session in the real backend, and
// local drafting is not offered for control logic: with no provider
// configured the draft endpoint returns 422 provider_not_configured.
export const ControlSequenceSchema = z.object({
  ai_generated: z.boolean().optional(),
  ai_session_id: z.string().nullable().optional(),
  approved_at: z.string().nullable().optional(),
  approved_by: z.string().nullable().optional(),
  content: z.string(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  disclaimer: z.string().nullable().optional(),
  id: z.string(),
  organisation_id: z.string().optional(),
  project_id: z.string(),
  reference: z.string(),
  sequence_type: z.string(),
  source_document_id: z.string().nullable().optional(),
  status: z.string(),
  system_id: z.string().nullable().optional(),
  title: z.string(),
  unverified: z.boolean().optional(),
  updated_at: z.string().optional(),
  version: z.number(),
});
export type ControlSequence = z.infer<typeof ControlSequenceSchema>;

export type ControlSequenceInput = {
  content: string;
  reference: string;
  sequence_type: string;
  source_document_id?: string;
  system_id?: string;
  title: string;
};

function sequenceCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/control-sequences`;
}

function sequenceItemPath(sequenceId: string): string {
  return `/api/v1/control-sequences/${encodeURIComponent(sequenceId)}`;
}

/** Draft response: the §28 session fields plus the created sequence. */
export const ControlSequenceDraftResponseSchema = AiSessionCreateResponseSchema.extend({
  sequence: ControlSequenceSchema.optional(),
});
export type ControlSequenceDraftResponse = z.infer<typeof ControlSequenceDraftResponseSchema>;

export type ControlSequenceDraftInput = {
  authorised_to_send_externally?: boolean;
  context?: string;
  model?: string;
  provider?: string;
  reference: string;
  sequence_type: string;
  source_document_id?: string;
  system_id?: string;
  title: string;
};

/**
 * AI draft: creates the sequence directly (ai_generated=true, status
 * draft) and returns the session + the created sequence. No provider
 * configured → 422 provider_not_configured (local drafting is not
 * offered for control logic — the backend refuses rather than faking a
 * draft).
 */
export async function draftControlSequence(
  projectId: string,
  input: ControlSequenceDraftInput,
  organisationId?: string,
): Promise<ControlSequenceDraftResponse> {
  const body: Record<string, unknown> = {
    reference: input.reference,
    sequence_type: input.sequence_type,
    title: input.title,
  };
  if (input.system_id) body.system_id = input.system_id;
  if (input.source_document_id) body.source_document_id = input.source_document_id;
  if (input.context) body.context = input.context;
  if (input.provider) body.provider = input.provider;
  if (input.model) body.model = input.model;
  if (input.authorised_to_send_externally !== undefined) {
    body.authorised_to_send_externally = input.authorised_to_send_externally;
  }
  return requestJson(
    `${sequenceCollectionPath(projectId)}/draft`,
    ControlSequenceDraftResponseSchema,
    { init: { method: "POST", ...jsonBody(body) }, organisationId },
  );
}

export async function listControlSequences(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { search?: string; sequence_type?: string; status?: string; system_id?: string } = {},
): Promise<Page<ControlSequence>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.sequence_type) params.set("sequence_type", filters.sequence_type);
  if (filters.status) params.set("status", filters.status);
  if (filters.system_id) params.set("system_id", filters.system_id);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${sequenceCollectionPath(projectId)}?${params.toString()}`, pageSchema(ControlSequenceSchema), {
    organisationId,
  });
}

export async function createControlSequence(
  projectId: string,
  input: ControlSequenceInput,
  organisationId?: string,
): Promise<ControlSequence> {
  return requestJson(sequenceCollectionPath(projectId), ControlSequenceSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getControlSequence(
  projectId: string,
  sequenceId: string,
  organisationId?: string,
): Promise<ControlSequence> {
  return requestJson(sequenceItemPath(sequenceId), ControlSequenceSchema, { organisationId });
}

export async function updateControlSequence(
  projectId: string,
  sequenceId: string,
  patch: { content?: string; title?: string },
  organisationId?: string,
): Promise<ControlSequence> {
  return requestJson(sequenceItemPath(sequenceId), ControlSequenceSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteControlSequence(
  projectId: string,
  sequenceId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(sequenceItemPath(sequenceId), z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

/** Create the next version (copies content; old version is superseded on approval). */
export async function createSequenceVersion(
  projectId: string,
  sequenceId: string,
  organisationId?: string,
): Promise<ControlSequence> {
  return requestJson(`${sequenceItemPath(sequenceId)}/new-version`, ControlSequenceSchema, {
    init: { method: "POST", ...jsonBody({}) },
    organisationId,
  });
}

/** Approve — a human action; sets status=approved, approved_by/approved_at. */
export async function approveControlSequence(
  projectId: string,
  sequenceId: string,
  note?: string,
  organisationId?: string,
): Promise<ControlSequence> {
  return requestJson(`${sequenceItemPath(sequenceId)}/approve`, ControlSequenceSchema, {
    init: { method: "POST", ...jsonBody(note ? { note } : {}) },
    organisationId,
  });
}

// ---------------------------------------------------------------------- HLC
// API_SPECIFICATION.md §18, DATABASE_SCHEMA.md §7.3.
// HLC = Hot Loop Check (confirmed by Md 2026-12-09, Phase 4 revision of
// the Phase 3 "high-level check/logic record" wording): a loop check with
// the control loop energised/live, verifying the full loop sensor →
// controller logic → actuator/output, including interlocks/alarms.
// check_type: full_loop | input | output | interlock | alarm | other.
// outcome: pass | fail | partial | not_run (default not_run).
// issue_status: open | in_progress | resolved | verified | closed |
// rejected. `result` is the notes/outcome text.
export const HlcRecordSchema = z.object({
  check_type: z.string().nullable().optional(),
  control_sequence_id: z.string().nullable().optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  id: z.string(),
  io_point_ids: z.array(z.string()).optional(),
  organisation_id: z.string().optional(),
  outcome: z.string().optional(),
  performed_at: z.string().nullable().optional(),
  performed_by: z.string().nullable().optional(),
  project_id: z.string(),
  reference: z.string(),
  result: z.string().nullable().optional(),
  status: z.string(),
  title: z.string(),
  updated_at: z.string().optional(),
});
export type HlcRecord = z.infer<typeof HlcRecordSchema>;

export type HlcRecordInput = {
  check_type?: string;
  control_sequence_id?: string;
  description?: string;
  io_point_ids?: string[];
  outcome?: string;
  performed_at?: string;
  performed_by?: string;
  reference: string;
  title: string;
};

/**
 * Item routes are FLAT (/hlc/{id}) — only the collection is nested
 * under the project (real backend, app/api/v1/hlc.py).
 */
function hlcCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/hlc`;
}

function hlcItemPath(hlcId: string): string {
  return `/api/v1/hlc/${encodeURIComponent(hlcId)}`;
}

export async function listHlcRecords(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { check_type?: string; control_sequence_id?: string; search?: string; status?: string } = {},
): Promise<Page<HlcRecord>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.status) params.set("status", filters.status);
  if (filters.check_type) params.set("check_type", filters.check_type);
  if (filters.control_sequence_id) params.set("control_sequence_id", filters.control_sequence_id);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${hlcCollectionPath(projectId)}?${params.toString()}`, pageSchema(HlcRecordSchema), {
    organisationId,
  });
}

export async function createHlcRecord(
  projectId: string,
  input: HlcRecordInput,
  organisationId?: string,
): Promise<HlcRecord> {
  return requestJson(hlcCollectionPath(projectId), HlcRecordSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getHlcRecord(
  projectId: string,
  hlcId: string,
  organisationId?: string,
): Promise<HlcRecord> {
  return requestJson(hlcItemPath(hlcId), HlcRecordSchema, { organisationId });
}

export async function updateHlcRecord(
  projectId: string,
  hlcId: string,
  patch: { check_type?: string; control_sequence_id?: string | null; description?: string; io_point_ids?: string[]; outcome?: string; performed_at?: string | null; performed_by?: string | null; result?: string | null; status?: string; title?: string },
  organisationId?: string,
): Promise<HlcRecord> {
  return requestJson(hlcItemPath(hlcId), HlcRecordSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteHlcRecord(
  projectId: string,
  hlcId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(hlcItemPath(hlcId), z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

// ------------------------------------------------- test cases / executions
// API_SPECIFICATION.md §19, DATABASE_SCHEMA.md §8 (Phase 4).
// FAT / SFAT (Site Factory Acceptance Test) / SAT, discriminated by
// test_type. Executions are immutable history — there is no PATCH for
// an execution; a failed run is re-run as a new execution. Sign-off is
// a separate action: witness and approver roles, one sign-off per role
// (a second sign-off with the same role is 409; signing off a
// non-passed execution is 422).
//
// Contract routes are nested under the project, as in the task brief:
//   /api/v1/projects/{id}/test-cases[/{test_case_id}]
//   /api/v1/projects/{id}/test-cases/{test_case_id}/executions[/{execution_id}]
//   POST .../executions/{execution_id}/sign-off {role: "witness"|"approver"}
// Executions list with cursor pagination (not the page envelope).
export const TEST_TYPES = ["fat", "sfat", "sat"] as const;
export const TEST_CASE_STATUSES = ["draft", "ready", "deprecated"] as const;
/**
 * Execution statuses (real backend, app/models/testing.py): the task
 * brief said pass/fail, but the backend uses passed/failed (plus
 * not_run/in_progress). Step results are still pass/fail/skip/blocked.
 */
export const TEST_EXECUTION_STATUSES = ["not_run", "in_progress", "passed", "failed", "blocked", "skipped"] as const;
export const STEP_RESULTS = ["pass", "fail", "skip", "blocked"] as const;

/** One ordered step of a test case (DATABASE_SCHEMA §8.1). */
export const TestStepSchema = z
  .object({
    action: z.string().nullable().optional(),
    expected: z.string().nullable().optional(),
    step: z.union([z.number(), z.string()]).optional(),
  })
  .passthrough();
export type TestStep = z.infer<typeof TestStepSchema>;

/** One per-step result recorded on an execution (backend returns `notes: null` when unset). */
export const StepResultSchema = z
  .object({
    notes: z.string().nullable().optional(),
    result: z.string(),
    step: z.union([z.number(), z.string()]),
  })
  .passthrough();
export type StepResult = z.infer<typeof StepResultSchema>;

export const TestExecutionSchema = z.object({
  approved_at: z.string().nullable().optional(),
  approved_by: z.string().nullable().optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  evidence_storage_key: z.string().nullable().optional(),
  executed_at: z.string().nullable().optional(),
  executed_by: z.string().nullable().optional(),
  id: z.string(),
  result_notes: z.string().nullable().optional(),
  status: z.string(),
  step_results: z.array(StepResultSchema).optional(),
  test_case_id: z.string(),
  witnessed_at: z.string().nullable().optional(),
  witnessed_by: z.string().nullable().optional(),
});
export type TestExecution = z.infer<typeof TestExecutionSchema>;

/** Summary of the most recent execution, carried on a test case GET. */
export const LatestExecutionSchema = z
  .object({
    executed_at: z.string().nullable().optional(),
    executed_by: z.string().nullable().optional(),
    id: z.string().optional(),
    status: z.string().optional(),
  })
  .passthrough();
export type LatestExecution = z.infer<typeof LatestExecutionSchema>;

export const TestCaseSchema = z.object({
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  expected_result: z.string().nullable().optional(),
  id: z.string(),
  io_point_ids: z.array(z.string()).optional(),
  latest_execution: LatestExecutionSchema.nullable().optional(),
  organisation_id: z.string().optional(),
  preconditions: z.string().nullable().optional(),
  project_id: z.string(),
  reference: z.string(),
  requirement_ids: z.array(z.string()).optional(),
  status: z.string(),
  steps: z.array(TestStepSchema).optional(),
  test_type: z.string(),
  title: z.string(),
  updated_at: z.string().optional(),
});
export type TestCase = z.infer<typeof TestCaseSchema>;

export type TestCaseInput = {
  description?: string;
  expected_result?: string;
  io_point_ids?: string[];
  preconditions?: string;
  reference: string;
  requirement_ids?: string[];
  steps: TestStep[];
  test_type: string;
  title: string;
};

/** Cursor page (executions list): `{items, next_cursor}` — no total. */
export function cursorPageSchema<T>(itemSchema: z.ZodType<T>) {
  return z.object({
    items: z.array(itemSchema),
    next_cursor: z.string().nullable().optional(),
  });
}
export type CursorPage<T> = {
  items: T[];
  next_cursor?: string | null;
};

function testCaseCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/test-cases`;
}

function testCaseItemPath(projectId: string, testCaseId: string): string {
  return `${testCaseCollectionPath(projectId)}/${encodeURIComponent(testCaseId)}`;
}

function executionCollectionPath(projectId: string, testCaseId: string): string {
  return `${testCaseItemPath(projectId, testCaseId)}/executions`;
}

export async function listTestCases(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { search?: string; status?: string; test_type?: string } = {},
): Promise<Page<TestCase>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.test_type) params.set("test_type", filters.test_type);
  if (filters.status) params.set("status", filters.status);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${testCaseCollectionPath(projectId)}?${params.toString()}`, pageSchema(TestCaseSchema), {
    organisationId,
  });
}

export async function createTestCase(
  projectId: string,
  input: TestCaseInput,
  organisationId?: string,
): Promise<TestCase> {
  return requestJson(testCaseCollectionPath(projectId), TestCaseSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getTestCase(
  projectId: string,
  testCaseId: string,
  organisationId?: string,
): Promise<TestCase> {
  return requestJson(testCaseItemPath(projectId, testCaseId), TestCaseSchema, { organisationId });
}

export async function updateTestCase(
  projectId: string,
  testCaseId: string,
  // Real backend (app/schemas/testing.py TestCaseUpdate, extra=forbid):
  // PATCH accepts title/description/preconditions/steps/
  // expected_result/status/requirement_ids/io_point_ids only — NOT
  // test_type or reference. Create accepts no `status` (always draft).
  patch: Partial<TestCaseInput> & { status?: string },
  organisationId?: string,
): Promise<TestCase> {
  return requestJson(testCaseItemPath(projectId, testCaseId), TestCaseSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteTestCase(
  projectId: string,
  testCaseId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(testCaseItemPath(projectId, testCaseId), z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

export async function listTestExecutions(
  projectId: string,
  testCaseId: string,
  organisationId?: string,
  cursor?: string,
  status?: string,
): Promise<CursorPage<TestExecution>> {
  const params = new URLSearchParams();
  if (cursor) params.set("cursor", cursor);
  if (status) params.set("status", status);
  const qs = params.toString();
  return requestJson(
    `${executionCollectionPath(projectId, testCaseId)}${qs ? `?${qs}` : ""}`,
    cursorPageSchema(TestExecutionSchema),
    { organisationId },
  );
}

export type TestExecutionInput = {
  executed_at?: string;
  result_notes?: string;
  status: string;
  step_results?: StepResult[];
};

export async function createTestExecution(
  projectId: string,
  testCaseId: string,
  input: TestExecutionInput,
  organisationId?: string,
): Promise<TestExecution> {
  return requestJson(executionCollectionPath(projectId, testCaseId), TestExecutionSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getTestExecution(
  projectId: string,
  testCaseId: string,
  executionId: string,
  organisationId?: string,
): Promise<TestExecution> {
  return requestJson(
    `${executionCollectionPath(projectId, testCaseId)}/${encodeURIComponent(executionId)}`,
    TestExecutionSchema,
    { organisationId },
  );
}

/** Sign off an execution as witness or approver (second same-role → 409; non-passed → 422). */
export async function signOffTestExecution(
  projectId: string,
  testCaseId: string,
  executionId: string,
  role: "witness" | "approver",
  organisationId?: string,
): Promise<TestExecution> {
  return requestJson(
    `${executionCollectionPath(projectId, testCaseId)}/${encodeURIComponent(executionId)}/sign-off`,
    TestExecutionSchema,
    { init: { method: "POST", ...jsonBody({ role }) }, organisationId },
  );
}

// --------------------------------------------------------------------- HVAC
// API_SPECIFICATION.md §20, DATABASE_SCHEMA.md §9.1 (Phase 4).
// HVAC profiles are engineering data (schedules, setpoints, operating
// modes) — not a live control path. The template library is built-in
// templates the backend serves; applying one creates real
// system/equipment/IO-point/profile/control-sequence rows, which the UI
// labels template-derived drafts until a human reviews them.
export const HVAC_PROFILE_TYPES = ["schedule", "setpoint", "operating_mode", "other"] as const;

export const HvacProfileSchema = z.object({
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  equipment_id: z.string().nullable().optional(),
  id: z.string(),
  name: z.string(),
  organisation_id: z.string().optional(),
  profile_type: z.string(),
  project_id: z.string(),
  settings: z.record(z.unknown()).optional(),
  system_id: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type HvacProfile = z.infer<typeof HvacProfileSchema>;

export type HvacProfileInput = {
  equipment_id?: string;
  name: string;
  profile_type: string;
  settings?: Record<string, unknown>;
  system_id?: string;
};

export const HvacTemplateSchema = z.object({
  description: z.string().nullable().optional(),
  equipment: z.array(z.unknown()).optional(),
  io_points: z.array(z.unknown()).optional(),
  key: z.string(),
  name: z.string(),
  sequence_outline: z.string().nullable().optional(),
  system_type: z.string().nullable().optional(),
});
export type HvacTemplate = z.infer<typeof HvacTemplateSchema>;

export const HvacTemplateApplyResultSchema = z.object({
  control_sequence_id: z.string().nullable().optional(),
  equipment_ids: z.array(z.string()).optional(),
  io_point_ids: z.array(z.string()).optional(),
  profile_ids: z.array(z.string()).optional(),
  system_id: z.string().nullable().optional(),
});
export type HvacTemplateApplyResult = z.infer<typeof HvacTemplateApplyResultSchema>;

function hvacProfileCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/hvac-profiles`;
}

function hvacTemplateCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/hvac-templates`;
}

export async function listHvacProfiles(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { equipment_id?: string; profile_type?: string; system_id?: string } = {},
): Promise<Page<HvacProfile>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.system_id) params.set("system_id", filters.system_id);
  if (filters.equipment_id) params.set("equipment_id", filters.equipment_id);
  if (filters.profile_type) params.set("profile_type", filters.profile_type);
  return requestJson(`${hvacProfileCollectionPath(projectId)}?${params.toString()}`, pageSchema(HvacProfileSchema), {
    organisationId,
  });
}

export async function createHvacProfile(
  projectId: string,
  input: HvacProfileInput,
  organisationId?: string,
): Promise<HvacProfile> {
  return requestJson(hvacProfileCollectionPath(projectId), HvacProfileSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getHvacProfile(
  projectId: string,
  profileId: string,
  organisationId?: string,
): Promise<HvacProfile> {
  // Item routes are FLAT (/hvac-profiles/{id}) — only the collection
  // and the template routes are nested under the project (real backend,
  // app/api/v1/hvac.py). The task contract's nested item routes do not
  // exist; see the drift note in the final report.
  return requestJson(`/api/v1/hvac-profiles/${encodeURIComponent(profileId)}`, HvacProfileSchema, {
    organisationId,
  });
}

export async function updateHvacProfile(
  projectId: string,
  profileId: string,
  patch: Partial<HvacProfileInput>,
  organisationId?: string,
): Promise<HvacProfile> {
  return requestJson(`/api/v1/hvac-profiles/${encodeURIComponent(profileId)}`, HvacProfileSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteHvacProfile(
  projectId: string,
  profileId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(`/api/v1/hvac-profiles/${encodeURIComponent(profileId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

export async function listHvacTemplates(
  projectId: string,
  organisationId?: string,
): Promise<HvacTemplate[]> {
  return requestJson(hvacTemplateCollectionPath(projectId), z.array(HvacTemplateSchema), {
    organisationId,
  });
}

export type HvacTemplateApplyInput = {
  building_id?: string;
  name_prefix?: string;
  system_name?: string;
};

export async function applyHvacTemplate(
  projectId: string,
  key: string,
  input: HvacTemplateApplyInput,
  organisationId?: string,
): Promise<HvacTemplateApplyResult> {
  return requestJson(
    `${hvacTemplateCollectionPath(projectId)}/${encodeURIComponent(key)}/apply`,
    HvacTemplateApplyResultSchema,
    { init: { method: "POST", ...jsonBody(input) }, organisationId },
  );
}

// ------------------------------------------------- BACnet / Modbus (offline)
// API_SPECIFICATION.md §21, DATABASE_SCHEMA.md §9.2–9.3 (Phase 4).
// OFFLINE TOOLS ONLY — no endpoint here opens a live network connection
// to a device; mappings are imported/exported/validated as files.
export const BACNET_OBJECT_TYPES = [
  "analog-input",
  "analog-output",
  "analog-value",
  "binary-input",
  "binary-output",
  "binary-value",
  "multi-state-input",
  "multi-state-output",
  "other",
] as const;
export const MODBUS_REGISTER_TYPES = [
  "coil",
  "discrete_input",
  "holding_register",
  "input_register",
] as const;
export const MODBUS_DATA_TYPES = [
  "uint16",
  "int16",
  "uint32",
  "int32",
  "float32",
  "bool",
] as const;

export const BacnetMappingSchema = z.object({
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  device_instance: z.number().nullable().optional(),
  id: z.string(),
  io_point_id: z.string().nullable().optional(),
  object_instance: z.number().nullable().optional(),
  object_name: z.string().nullable().optional(),
  object_type: z.string().nullable().optional(),
  organisation_id: z.string().optional(),
  project_id: z.string(),
  source_file_storage_key: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type BacnetMapping = z.infer<typeof BacnetMappingSchema>;

export const ModbusMappingSchema = z.object({
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  data_type: z.string().nullable().optional(),
  device_address: z.number().nullable().optional(),
  id: z.string(),
  io_point_id: z.string().nullable().optional(),
  organisation_id: z.string().optional(),
  project_id: z.string(),
  register_address: z.number().nullable().optional(),
  register_type: z.string().nullable().optional(),
  source_file_storage_key: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type ModbusMapping = z.infer<typeof ModbusMappingSchema>;

export type ProtocolKind = "bacnet" | "modbus";

export type BacnetMappingInput = {
  device_instance?: number;
  io_point_id?: string;
  object_instance?: number;
  object_name?: string;
  object_type?: string;
};

export type ModbusMappingInput = {
  data_type?: string;
  device_address?: number;
  io_point_id?: string;
  register_address?: number;
  register_type?: string;
};

/** One per-row import error — the backend may return a string or an object. */
export const ProtocolImportErrorSchema = z.union([
  z.string(),
  z
    .object({
      errors: z.array(z.string()).optional(),
      message: z.string().optional(),
      row: z.number().optional(),
      tag: z.string().optional(),
    })
    .passthrough(),
]);
export type ProtocolImportError = z.infer<typeof ProtocolImportErrorSchema>;

export const ProtocolImportSummarySchema = z.object({
  created: z.number(),
  errors: z.array(ProtocolImportErrorSchema),
  skipped: z.number(),
});
export type ProtocolImportSummary = z.infer<typeof ProtocolImportSummarySchema>;

function protocolCollectionPath(kind: ProtocolKind, projectId: string): string {
  const segment = kind === "bacnet" ? "bacnet-mappings" : "modbus-mappings";
  return `/api/v1/projects/${encodeURIComponent(projectId)}/${segment}`;
}

export async function listBacnetMappings(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { io_point_id?: string; object_type?: string; search?: string } = {},
): Promise<Page<BacnetMapping>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.io_point_id) params.set("io_point_id", filters.io_point_id);
  if (filters.object_type) params.set("object_type", filters.object_type);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${protocolCollectionPath("bacnet", projectId)}?${params.toString()}`, pageSchema(BacnetMappingSchema), {
    organisationId,
  });
}

export async function listModbusMappings(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { io_point_id?: string; register_type?: string; search?: string } = {},
): Promise<Page<ModbusMapping>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.io_point_id) params.set("io_point_id", filters.io_point_id);
  if (filters.register_type) params.set("register_type", filters.register_type);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${protocolCollectionPath("modbus", projectId)}?${params.toString()}`, pageSchema(ModbusMappingSchema), {
    organisationId,
  });
}

export async function createBacnetMapping(
  projectId: string,
  input: BacnetMappingInput,
  organisationId?: string,
): Promise<BacnetMapping> {
  return requestJson(protocolCollectionPath("bacnet", projectId), BacnetMappingSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function createModbusMapping(
  projectId: string,
  input: ModbusMappingInput,
  organisationId?: string,
): Promise<ModbusMapping> {
  return requestJson(protocolCollectionPath("modbus", projectId), ModbusMappingSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getBacnetMapping(
  projectId: string,
  mappingId: string,
  organisationId?: string,
): Promise<BacnetMapping> {
  // Item routes are FLAT (/bacnet-mappings/{id}) — only the collection,
  // import, export and validate routes are nested under the project
  // (real backend, app/api/v1/protocols.py). The task contract's nested
  // item routes do not exist; see the drift note in the final report.
  return requestJson(`/api/v1/bacnet-mappings/${encodeURIComponent(mappingId)}`, BacnetMappingSchema, {
    organisationId,
  });
}

export async function getModbusMapping(
  projectId: string,
  mappingId: string,
  organisationId?: string,
): Promise<ModbusMapping> {
  return requestJson(`/api/v1/modbus-mappings/${encodeURIComponent(mappingId)}`, ModbusMappingSchema, {
    organisationId,
  });
}

export async function updateBacnetMapping(
  projectId: string,
  mappingId: string,
  patch: Partial<BacnetMappingInput>,
  organisationId?: string,
): Promise<BacnetMapping> {
  return requestJson(`/api/v1/bacnet-mappings/${encodeURIComponent(mappingId)}`, BacnetMappingSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function updateModbusMapping(
  projectId: string,
  mappingId: string,
  patch: Partial<ModbusMappingInput>,
  organisationId?: string,
): Promise<ModbusMapping> {
  return requestJson(`/api/v1/modbus-mappings/${encodeURIComponent(mappingId)}`, ModbusMappingSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteBacnetMapping(
  projectId: string,
  mappingId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(`/api/v1/bacnet-mappings/${encodeURIComponent(mappingId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

export async function deleteModbusMapping(
  projectId: string,
  mappingId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(`/api/v1/modbus-mappings/${encodeURIComponent(mappingId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

/** CSV import (multipart) — returns created/skipped plus per-row errors. */
export async function importProtocolMappings(
  kind: ProtocolKind,
  projectId: string,
  file: File,
  organisationId?: string,
): Promise<ProtocolImportSummary> {
  const form = new FormData();
  form.append("file", file);
  return requestForm(
    `${protocolCollectionPath(kind, projectId)}/import`,
    form,
    ProtocolImportSummarySchema,
    { organisationId },
  );
}

/** CSV export — plain anchor href through the proxy (cookies carry auth). */
export function getProtocolExportUrl(kind: ProtocolKind, projectId: string): string {
  return buildProxyUrl(`${protocolCollectionPath(kind, projectId)}/export`);
}

/** JSON validation: post parsed CSV rows, get per-row issues back. */
export async function validateProtocolMappings(
  kind: ProtocolKind,
  projectId: string,
  rows: Record<string, unknown>[],
  organisationId?: string,
): Promise<ValidateResponse> {
  return requestJson(`${protocolCollectionPath(kind, projectId)}/validate`, ValidateResponseSchema, {
    init: { method: "POST", ...jsonBody({ rows }) },
    organisationId,
  });
}

// ------------------------------------------------------------------ reports
// API_SPECIFICATION.md §30 (Phase 4). Reports generate asynchronously
// (Celery in production; the client polls GET /{id} until the status
// leaves pending/processing, then downloads the file).
export const REPORT_TYPES = ["project_summary", "io_list", "test_summary"] as const;
export const REPORT_STATUSES = ["pending", "processing", "completed", "failed"] as const;

export const ReportSchema = z.object({
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  generated_at: z.string().nullable().optional(),
  generated_by: z.string().nullable().optional(),
  id: z.string(),
  name: z.string(),
  organisation_id: z.string().optional(),
  parameters: z.record(z.unknown()).optional(),
  project_id: z.string().nullable().optional(),
  report_type: z.string(),
  status: z.string(),
  storage_key: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type Report = z.infer<typeof ReportSchema>;

export type ReportInput = {
  name: string;
  parameters?: Record<string, unknown>;
  report_type: string;
};

function reportCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/reports`;
}

export async function listReports(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { report_type?: string; status?: string } = {},
): Promise<Page<Report>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.report_type) params.set("report_type", filters.report_type);
  if (filters.status) params.set("status", filters.status);
  return requestJson(`${reportCollectionPath(projectId)}?${params.toString()}`, pageSchema(ReportSchema), {
    organisationId,
  });
}

/** Request a report — 202 with the report in `pending` status. */
export async function createReport(
  projectId: string,
  input: ReportInput,
  organisationId?: string,
): Promise<Report> {
  return requestJson(reportCollectionPath(projectId), ReportSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getReport(
  projectId: string,
  reportId: string,
  organisationId?: string,
): Promise<Report> {
  return requestJson(`${reportCollectionPath(projectId)}/${encodeURIComponent(reportId)}`, ReportSchema, {
    organisationId,
  });
}

/** Download the generated file (once status=completed) — anchor href through the proxy. */
export function getReportDownloadUrl(projectId: string, reportId: string): string {
  return buildProxyUrl(`${reportCollectionPath(projectId)}/${encodeURIComponent(reportId)}/download`);
}

export async function deleteReport(
  projectId: string,
  reportId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(`${reportCollectionPath(projectId)}/${encodeURIComponent(reportId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

// ------------------------------------------------------------------ audit
// (Removed in Phase 5: the alarms page used to read history via the
// audit list, but the backend has a real alarm-history endpoint —
// see listAlarmHistory below — so no audit client is needed.)

// ------------------------------------------------- Phase 5: Siemens / Desigo
// API_SPECIFICATION.md §22, DATABASE_SCHEMA.md §9.4–9.5 (Phase 5).
// OFFLINE workspaces only: these endpoints organise project data for
// Siemens/Desigo work. No native Siemens ABT Site or Desigo CC
// integration is claimed or built, and no endpoint here contacts a
// device. Import/export/validate follow the Phase 4 protocols pattern
// (POST {collection}/import multipart, GET {collection}/export,
// POST {collection}/validate JSON {rows}).
//
// Route shape (verified against app/api/v1/siemens.py): collections
// are nested under the project, but ITEM routes are FLAT
// (/siemens-items/{id}, /desigo-items/{id}) like the Phase 2
// entities. Import returns {created, skipped, errors} — NOT the IO
// import's {imported, updated, failed} shape.
export type WorkspaceKind = "siemens" | "desigo";

export const WorkspaceItemSchema = z.object({
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  equipment_id: z.string().nullable().optional(),
  id: z.string(),
  io_point_id: z.string().nullable().optional(),
  item_type: z.string().nullable().optional(),
  organisation_id: z.string().optional(),
  payload: z.record(z.unknown()).optional(),
  project_id: z.string(),
  reference: z.string(),
  source: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type WorkspaceItem = z.infer<typeof WorkspaceItemSchema>;

export type WorkspaceItemInput = {
  equipment_id?: string;
  io_point_id?: string;
  item_type?: string;
  payload?: Record<string, unknown>;
  reference: string;
  source?: string;
  title?: string;
};

/**
 * The workspace import resolves IO points / equipment by TAG
 * (io_point_tag / equipment_tag), not by id — the CSV columns are
 * reference,title,item_type,io_point_tag,equipment_tag,source.
 */
export type WorkspaceImportRow = {
  equipment_tag?: string;
  io_point_tag?: string;
  item_type?: string;
  reference: string;
  source?: string;
  title?: string;
};

function workspaceCollectionPath(kind: WorkspaceKind, projectId: string): string {
  const segment = kind === "siemens" ? "siemens-items" : "desigo-items";
  return `/api/v1/projects/${encodeURIComponent(projectId)}/${segment}`;
}

/** Item routes are flat (see the section header). */
function workspaceItemPath(kind: WorkspaceKind, itemId: string): string {
  const segment = kind === "siemens" ? "siemens-items" : "desigo-items";
  return `/api/v1/${segment}/${encodeURIComponent(itemId)}`;
}

export async function listWorkspaceItems(
  kind: WorkspaceKind,
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { equipment_id?: string; io_point_id?: string; item_type?: string; search?: string } = {},
): Promise<Page<WorkspaceItem>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.item_type) params.set("item_type", filters.item_type);
  if (filters.io_point_id) params.set("io_point_id", filters.io_point_id);
  if (filters.equipment_id) params.set("equipment_id", filters.equipment_id);
  if (filters.search) params.set("search", filters.search);
  return requestJson(
    `${workspaceCollectionPath(kind, projectId)}?${params.toString()}`,
    pageSchema(WorkspaceItemSchema),
    { organisationId },
  );
}

export async function createWorkspaceItem(
  kind: WorkspaceKind,
  projectId: string,
  input: WorkspaceItemInput,
  organisationId?: string,
): Promise<WorkspaceItem> {
  return requestJson(workspaceCollectionPath(kind, projectId), WorkspaceItemSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getWorkspaceItem(
  kind: WorkspaceKind,
  itemId: string,
  organisationId?: string,
): Promise<WorkspaceItem> {
  return requestJson(workspaceItemPath(kind, itemId), WorkspaceItemSchema, { organisationId });
}

export async function updateWorkspaceItem(
  kind: WorkspaceKind,
  itemId: string,
  patch: Partial<WorkspaceItemInput>,
  organisationId?: string,
): Promise<WorkspaceItem> {
  return requestJson(workspaceItemPath(kind, itemId), WorkspaceItemSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteWorkspaceItem(
  kind: WorkspaceKind,
  itemId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(workspaceItemPath(kind, itemId), z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

/**
 * Workspace import summary (app/schemas/siemens.py ImportSummary):
 * {created, skipped, errors: [{row, tag?, errors}]}. There is no
 * `imported` / `updated` / `failed` count in the response (failed is
 * errors.length; audit details carry it server-side).
 */
export const WorkspaceImportSummarySchema = z.object({
  created: z.number(),
  errors: z.array(RowIssueSchema),
  skipped: z.number(),
});
export type WorkspaceImportSummary = z.infer<typeof WorkspaceImportSummarySchema>;

/** CSV import (multipart `file`) — per-row errors, no whole-file failure (like IO import). */
export async function importWorkspaceItems(
  kind: WorkspaceKind,
  projectId: string,
  file: File,
  organisationId?: string,
): Promise<WorkspaceImportSummary> {
  const form = new FormData();
  form.append("file", file);
  return requestForm(
    `${workspaceCollectionPath(kind, projectId)}/import`,
    form,
    WorkspaceImportSummarySchema,
    { organisationId },
  );
}

/** CSV export — plain anchor href through the proxy (cookies carry auth). */
export function getWorkspaceExportUrl(kind: WorkspaceKind, projectId: string): string {
  return buildProxyUrl(`${workspaceCollectionPath(kind, projectId)}/export`);
}

/** JSON validation: post parsed CSV rows, get per-row issues back. */
export async function validateWorkspaceItems(
  kind: WorkspaceKind,
  projectId: string,
  rows: Record<string, unknown>[],
  organisationId?: string,
): Promise<ValidateResponse> {
  return requestJson(`${workspaceCollectionPath(kind, projectId)}/validate`, ValidateResponseSchema, {
    init: { method: "POST", ...jsonBody({ rows }) },
    organisationId,
  });
}

// -------------------------------------------------------- Phase 5: graphics
// API_SPECIFICATION.md §23, DATABASE_SCHEMA.md §10.1 (Phase 5).
// A graphic is a stored definition (elements with positions and IO
// point bindings). The UI lists those mappings — it does NOT render a
// live graphic, and says so on the page.
export const GRAPHIC_TYPES = ["floor_plan", "system_schematic", "dashboard", "other"] as const;
export const GRAPHIC_STATUSES = ["draft", "in_review", "approved", "superseded", "archived"] as const;

export const GraphicElementSchema = z.object({
  element_id: z.string(),
  io_point_id: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
  x: z.number().nullable().optional(),
  y: z.number().nullable().optional(),
});
export type GraphicElement = z.infer<typeof GraphicElementSchema>;

export const GraphicDefinitionSchema = z.object({
  elements: z.array(GraphicElementSchema).optional(),
});
export type GraphicDefinition = z.infer<typeof GraphicDefinitionSchema>;

export const GraphicSchema = z.object({
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  definition: z.record(z.unknown()),
  graphic_type: z.string(),
  id: z.string(),
  name: z.string(),
  organisation_id: z.string().optional(),
  project_id: z.string(),
  status: z.string(),
  system_id: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type Graphic = z.infer<typeof GraphicSchema>;

export type GraphicInput = {
  definition: Record<string, unknown>;
  graphic_type: string;
  name: string;
  status?: string;
  system_id?: string;
};

function graphicCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/graphics`;
}

/** Item routes are flat (/graphics/{id}), like the Phase 2 entities (app/api/v1/graphics.py). */
function graphicItemPath(graphicId: string): string {
  return `/api/v1/graphics/${encodeURIComponent(graphicId)}`;
}

export async function listGraphics(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { graphic_type?: string; search?: string; status?: string; system_id?: string } = {},
): Promise<Page<Graphic>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.graphic_type) params.set("graphic_type", filters.graphic_type);
  if (filters.system_id) params.set("system_id", filters.system_id);
  if (filters.status) params.set("status", filters.status);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${graphicCollectionPath(projectId)}?${params.toString()}`, pageSchema(GraphicSchema), {
    organisationId,
  });
}

export async function createGraphic(
  projectId: string,
  input: GraphicInput,
  organisationId?: string,
): Promise<Graphic> {
  return requestJson(graphicCollectionPath(projectId), GraphicSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getGraphic(graphicId: string, organisationId?: string): Promise<Graphic> {
  return requestJson(graphicItemPath(graphicId), GraphicSchema, { organisationId });
}

export async function updateGraphic(
  graphicId: string,
  patch: Partial<GraphicInput>,
  organisationId?: string,
): Promise<Graphic> {
  return requestJson(graphicItemPath(graphicId), GraphicSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteGraphic(graphicId: string, organisationId?: string): Promise<void> {
  await requestJson(graphicItemPath(graphicId), z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

// ---------------------------------------------------------- Phase 5: alarms
// API_SPECIFICATION.md §24, DATABASE_SCHEMA.md §10.2 (Phase 5).
// Alarm definitions with a state machine: acknowledge only from
// `active`, resolve from `active`/`acknowledged` (illegal → 409
// conflict). History is GET .../alarms/{id}/history (audit events
// raised/acknowledged/resolved with from/to states + actor).
export const ALARM_SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export const ALARM_STATES = ["active", "acknowledged", "resolved", "suppressed"] as const;

export const AlarmSchema = z.object({
  acknowledged_at: z.string().nullable().optional(),
  acknowledged_by: z.string().nullable().optional(),
  condition: z.string().nullable().optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  equipment_id: z.string().nullable().optional(),
  id: z.string(),
  io_point_id: z.string().nullable().optional(),
  name: z.string(),
  organisation_id: z.string().optional(),
  project_id: z.string(),
  resolved_at: z.string().nullable().optional(),
  severity: z.string(),
  state: z.string(),
  threshold_value: z.union([z.number(), z.string()]).nullable().optional(),
  updated_at: z.string().optional(),
});
export type Alarm = z.infer<typeof AlarmSchema>;

export type AlarmInput = {
  condition?: string;
  equipment_id?: string;
  io_point_id?: string;
  name: string;
  severity?: string;
  threshold_value?: number;
};

function alarmCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/alarms`;
}

export async function listAlarms(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: {
    equipment_id?: string;
    io_point_id?: string;
    search?: string;
    severity?: string;
    state?: string;
  } = {},
): Promise<Page<Alarm>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.state) params.set("state", filters.state);
  if (filters.severity) params.set("severity", filters.severity);
  if (filters.io_point_id) params.set("io_point_id", filters.io_point_id);
  if (filters.equipment_id) params.set("equipment_id", filters.equipment_id);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${alarmCollectionPath(projectId)}?${params.toString()}`, pageSchema(AlarmSchema), {
    organisationId,
  });
}

export async function createAlarm(
  projectId: string,
  input: AlarmInput,
  organisationId?: string,
): Promise<Alarm> {
  return requestJson(alarmCollectionPath(projectId), AlarmSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getAlarm(
  projectId: string,
  alarmId: string,
  organisationId?: string,
): Promise<Alarm> {
  return requestJson(`${alarmCollectionPath(projectId)}/${encodeURIComponent(alarmId)}`, AlarmSchema, {
    organisationId,
  });
}

export async function updateAlarm(
  projectId: string,
  alarmId: string,
  // Definition fields only. `state` is NOT settable here — the backend
  // rejects a `state` key (extra='forbid'); use acknowledge/resolve.
  patch: Partial<AlarmInput>,
  organisationId?: string,
): Promise<Alarm> {
  return requestJson(`${alarmCollectionPath(projectId)}/${encodeURIComponent(alarmId)}`, AlarmSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteAlarm(
  projectId: string,
  alarmId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(`${alarmCollectionPath(projectId)}/${encodeURIComponent(alarmId)}`, z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

/** Acknowledge: state → acknowledged. Only legal from `active` (else 409 conflict). */
export async function acknowledgeAlarm(
  projectId: string,
  alarmId: string,
  organisationId?: string,
): Promise<Alarm> {
  return requestJson(
    `${alarmCollectionPath(projectId)}/${encodeURIComponent(alarmId)}/acknowledge`,
    AlarmSchema,
    { init: { method: "POST", ...jsonBody({}) }, organisationId },
  );
}

/** Resolve: state → resolved. Only legal from `active`/`acknowledged` (else 409). */
export async function resolveAlarm(
  projectId: string,
  alarmId: string,
  organisationId?: string,
): Promise<Alarm> {
  return requestJson(
    `${alarmCollectionPath(projectId)}/${encodeURIComponent(alarmId)}/resolve`,
    AlarmSchema,
    { init: { method: "POST", ...jsonBody({}) }, organisationId },
  );
}

/**
 * Alarm state history (app/api/v1/alarms.py): the audit trail for the
 * alarm, filtered to raised/acknowledged/resolved events, as a page
 * envelope. Entries carry the from/to states, the actor and the time.
 */
export const AlarmHistoryEntrySchema = z.object({
  actor_id: z.string().nullable().optional(),
  created_at: z.string(),
  event: z.string(),
  from_state: z.string().nullable().optional(),
  to_state: z.string().nullable().optional(),
});
export type AlarmHistoryEntry = z.infer<typeof AlarmHistoryEntrySchema>;

export async function listAlarmHistory(
  projectId: string,
  alarmId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<AlarmHistoryEntry>> {
  return requestJson(
    `${alarmCollectionPath(projectId)}/${encodeURIComponent(alarmId)}/history${listParams(page, pageSize)}`,
    pageSchema(AlarmHistoryEntrySchema),
    { organisationId },
  );
}

// ---------------------------------------------------------- Phase 5: trends
// API_SPECIFICATION.md §25, DATABASE_SCHEMA.md §10.3–10.4 (Phase 5).
// Trend definitions + sampled series (cursor pagination) + ingest
// (bulk JSON or CSV multipart) + analysis (min/max/mean, gaps,
// anomaly flags) stored on the trend as `analysis_result`.
export const TrendSampleSchema = z.object({
  quality: z.string().nullable().optional(),
  sampled_at: z.string(),
  value: z.number().nullable(),
});
export type TrendSample = z.infer<typeof TrendSampleSchema>;

/** Analysis summary as stored in `trends.analysis_result` (lenient: fields are optional). */
export const TrendAnalysisResultSchema = z
  .object({
    anomalies: z.array(z.unknown()).optional(),
    bad_quality_count: z.number().nullable().optional(),
    count: z.number().nullable().optional(),
    gaps: z.array(z.unknown()).optional(),
    max: z.number().nullable().optional(),
    mean: z.number().nullable().optional(),
    min: z.number().nullable().optional(),
    stddev: z.number().nullable().optional(),
  })
  .passthrough();
export type TrendAnalysisResult = z.infer<typeof TrendAnalysisResultSchema>;

export const TrendSchema = z.object({
  analysis_result: TrendAnalysisResultSchema.nullable().optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  id: z.string(),
  interval_seconds: z.number().nullable().optional(),
  io_point_id: z.string().nullable().optional(),
  name: z.string(),
  organisation_id: z.string().optional(),
  project_id: z.string(),
  unit: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type Trend = z.infer<typeof TrendSchema>;

export type TrendInput = {
  interval_seconds?: number;
  io_point_id?: string;
  name: string;
  unit?: string;
};

/** Series ingest result (lenient — the spec fixes 201/202, not the body shape). */
export const TrendIngestResultSchema = z
  .object({
    count: z.number().nullable().optional(),
    created: z.number().nullable().optional(),
    errors: z.array(z.unknown()).optional(),
    failed: z.number().nullable().optional(),
    ingested: z.number().nullable().optional(),
    skipped: z.number().nullable().optional(),
  })
  .passthrough();
export type TrendIngestResult = z.infer<typeof TrendIngestResultSchema>;

/** Analyse response: the analysis itself (app/schemas/graphics.py TrendAnalysis), not wrapped. */
export const TrendAnalyseResponseSchema = TrendAnalysisResultSchema;
export type TrendAnalyseResponse = z.infer<typeof TrendAnalyseResponseSchema>;

function trendCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/trends`;
}

function trendItemPath(projectId: string, trendId: string): string {
  return `${trendCollectionPath(projectId)}/${encodeURIComponent(trendId)}`;
}

export async function listTrends(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { io_point_id?: string; search?: string } = {},
): Promise<Page<Trend>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.io_point_id) params.set("io_point_id", filters.io_point_id);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${trendCollectionPath(projectId)}?${params.toString()}`, pageSchema(TrendSchema), {
    organisationId,
  });
}

export async function createTrend(
  projectId: string,
  input: TrendInput,
  organisationId?: string,
): Promise<Trend> {
  return requestJson(trendCollectionPath(projectId), TrendSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getTrend(
  projectId: string,
  trendId: string,
  organisationId?: string,
): Promise<Trend> {
  return requestJson(trendItemPath(projectId, trendId), TrendSchema, { organisationId });
}

export async function updateTrend(
  projectId: string,
  trendId: string,
  patch: Partial<TrendInput>,
  organisationId?: string,
): Promise<Trend> {
  return requestJson(trendItemPath(projectId, trendId), TrendSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteTrend(
  projectId: string,
  trendId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(trendItemPath(projectId, trendId), z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

/** Series list — cursor pagination (`?cursor=&limit=&from=&to=`). */
export async function listTrendSeries(
  projectId: string,
  trendId: string,
  organisationId?: string,
  options: { cursor?: string; from?: string; limit?: number; to?: string } = {},
): Promise<CursorPage<TrendSample>> {
  const params = new URLSearchParams();
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.from) params.set("from", options.from);
  if (options.to) params.set("to", options.to);
  if (options.limit) params.set("limit", String(options.limit));
  const qs = params.toString();
  return requestJson(
    `${trendItemPath(projectId, trendId)}/series${qs ? `?${qs}` : ""}`,
    cursorPageSchema(TrendSampleSchema),
    { organisationId },
  );
}

/** Ingest samples as bulk JSON `{samples: [...]}`. */
export async function ingestTrendSamplesJson(
  projectId: string,
  trendId: string,
  samples: { quality?: string; sampled_at: string; value: number | null }[],
  organisationId?: string,
): Promise<TrendIngestResult> {
  return requestJson(`${trendItemPath(projectId, trendId)}/series`, TrendIngestResultSchema, {
    init: { method: "POST", ...jsonBody({ samples }) },
    organisationId,
  });
}

/** Ingest samples as a CSV file upload (multipart `file`). */
export async function ingestTrendSamplesCsv(
  projectId: string,
  trendId: string,
  file: File,
  organisationId?: string,
): Promise<TrendIngestResult> {
  const form = new FormData();
  form.append("file", file);
  return requestForm(
    `${trendItemPath(projectId, trendId)}/series`,
    form,
    TrendIngestResultSchema,
    { organisationId },
  );
}

/** Run analysis (min/max/mean, gaps, anomaly flags); updates `analysis_result`. */
export async function analyseTrend(
  projectId: string,
  trendId: string,
  organisationId?: string,
): Promise<TrendAnalyseResponse> {
  return requestJson(`${trendItemPath(projectId, trendId)}/analyse`, TrendAnalyseResponseSchema, {
    init: { method: "POST", ...jsonBody({}) },
    organisationId,
  });
}

// ----------------------------------------------------------- Phase 5: QA/QC
// API_SPECIFICATION.md §26, DATABASE_SCHEMA.md §11.1 (Phase 5).
// Issues with the lifecycle open → in_progress → resolved → verified
// → closed (plus rejected from open/in_progress, and reopen moves
// resolved → in_progress, verified → resolved — see
// app/models/qa_qc.py QA_QC_TRANSITIONS). Comments are
// POST/GET .../qa-qc-issues/{id}/comments with a `text` body.
// "Explain with AI" calls POST /ai/explain-issue with the real
// issue_id (see explainIssue above); with no provider configured it
// returns 422 provider_not_configured, and without AI consent it
// returns 422 ai_authorisation_required — both surfaced honestly.
export const QA_SEVERITIES = ["critical", "major", "minor", "observation"] as const;
export const QA_STATUSES = ["open", "in_progress", "resolved", "verified", "closed", "rejected"] as const;

export const QaIssueSchema = z.object({
  assigned_to: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  due_at: z.string().nullable().optional(),
  id: z.string(),
  organisation_id: z.string().optional(),
  project_id: z.string(),
  reference: z.string(),
  related_equipment_id: z.string().nullable().optional(),
  related_io_point_id: z.string().nullable().optional(),
  related_test_case_id: z.string().nullable().optional(),
  resolved_at: z.string().nullable().optional(),
  severity: z.string(),
  status: z.string(),
  title: z.string(),
  updated_at: z.string().optional(),
  verified_at: z.string().nullable().optional(),
});
export type QaIssue = z.infer<typeof QaIssueSchema>;

export type QaIssueInput = {
  assigned_to?: string;
  category?: string;
  description?: string;
  due_at?: string;
  reference: string;
  related_equipment_id?: string;
  related_io_point_id?: string;
  related_test_case_id?: string;
  severity?: string;
  title: string;
};

export const QaCommentSchema = z.object({
  author_id: z.string().nullable().optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  id: z.string(),
  issue_id: z.string().optional(),
  text: z.string(),
  updated_at: z.string().optional(),
});
export type QaComment = z.infer<typeof QaCommentSchema>;

function qaIssueCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/qa-qc-issues`;
}

function qaIssueItemPath(projectId: string, issueId: string): string {
  return `${qaIssueCollectionPath(projectId)}/${encodeURIComponent(issueId)}`;
}

export async function listQaIssues(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: {
    assigned_to?: string;
    category?: string;
    search?: string;
    severity?: string;
    status?: string;
  } = {},
): Promise<Page<QaIssue>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.status) params.set("status", filters.status);
  if (filters.severity) params.set("severity", filters.severity);
  if (filters.category) params.set("category", filters.category);
  if (filters.assigned_to) params.set("assigned_to", filters.assigned_to);
  if (filters.search) params.set("search", filters.search);
  return requestJson(`${qaIssueCollectionPath(projectId)}?${params.toString()}`, pageSchema(QaIssueSchema), {
    organisationId,
  });
}

export async function createQaIssue(
  projectId: string,
  input: QaIssueInput,
  organisationId?: string,
): Promise<QaIssue> {
  return requestJson(qaIssueCollectionPath(projectId), QaIssueSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getQaIssue(
  projectId: string,
  issueId: string,
  organisationId?: string,
): Promise<QaIssue> {
  return requestJson(qaIssueItemPath(projectId, issueId), QaIssueSchema, { organisationId });
}

export async function updateQaIssue(
  projectId: string,
  issueId: string,
  patch: Partial<QaIssueInput> & { status?: string },
  organisationId?: string,
): Promise<QaIssue> {
  return requestJson(qaIssueItemPath(projectId, issueId), QaIssueSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteQaIssue(
  projectId: string,
  issueId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(qaIssueItemPath(projectId, issueId), z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

export async function listQaComments(
  projectId: string,
  issueId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<QaComment>> {
  return requestJson(
    `${qaIssueItemPath(projectId, issueId)}/comments${listParams(page, pageSize)}`,
    pageSchema(QaCommentSchema),
    { organisationId },
  );
}

export async function createQaComment(
  projectId: string,
  issueId: string,
  text: string,
  organisationId?: string,
): Promise<QaComment> {
  return requestJson(`${qaIssueItemPath(projectId, issueId)}/comments`, QaCommentSchema, {
    init: { method: "POST", ...jsonBody({ text }) },
    organisationId,
  });
}

// -------------------------------------------------------- Phase 5: handover
// API_SPECIFICATION.md §27, DATABASE_SCHEMA.md §11.2 (Phase 5).
// Packages with a checklist ({item, done, done_by, done_at}) and
// linked documents. Readiness is computed by the backend on every
// package GET and returned inline as `readiness: {ready, missing}`.
// Sign-off (owner/admin) requires status `ready` (else 422) and is
// once-only (second → 409). The manifest is a real backend download:
// GET .../manifest (JSON) and GET .../manifest.csv.
export const HANDOVER_STATUSES = ["draft", "in_review", "ready", "signed_off", "rejected"] as const;

export const HandoverChecklistItemSchema = z.object({
  done: z.boolean(),
  done_at: z.string().nullable().optional(),
  done_by: z.string().nullable().optional(),
  item: z.string(),
});
export type HandoverChecklistItem = z.infer<typeof HandoverChecklistItemSchema>;

export const HandoverPackageSchema = z.object({
  checklist: z.array(HandoverChecklistItemSchema).optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  document_ids: z.array(z.string()).optional(),
  id: z.string(),
  name: z.string(),
  notes: z.string().nullable().optional(),
  organisation_id: z.string().optional(),
  project_id: z.string(),
  /**
   * Backend-computed readiness, included on every package GET/list
   * (app/api/v1/handover.py _to_read): ready is true only when
   * `missing` is empty (no linked documents / unverified QA issues /
   * test cases without a passed execution / HLC outcome not pass).
   */
  readiness: z
    .object({ missing: z.array(z.string()).optional(), ready: z.boolean() })
    .nullable()
    .optional(),
  signed_off_at: z.string().nullable().optional(),
  signed_off_by: z.string().nullable().optional(),
  status: z.string(),
  updated_at: z.string().optional(),
});
export type HandoverPackage = z.infer<typeof HandoverPackageSchema>;

export type HandoverPackageInput = {
  checklist?: HandoverChecklistItem[];
  document_ids?: string[];
  name: string;
  notes?: string;
};

export const HandoverReadinessSchema = z.object({
  missing: z.array(z.string()).optional(),
  ready: z.boolean(),
});
export type HandoverReadiness = z.infer<typeof HandoverReadinessSchema>;

function handoverCollectionPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/handover-packages`;
}

function handoverItemPath(projectId: string, packageId: string): string {
  return `${handoverCollectionPath(projectId)}/${encodeURIComponent(packageId)}`;
}

export async function listHandoverPackages(
  projectId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
  filters: { search?: string; status?: string } = {},
): Promise<Page<HandoverPackage>> {
  const params = new URLSearchParams({
    page: String(Math.max(1, Math.floor(page))),
    page_size: String(Math.min(100, Math.max(1, Math.floor(pageSize)))),
  });
  if (filters.status) params.set("status", filters.status);
  if (filters.search) params.set("search", filters.search);
  return requestJson(
    `${handoverCollectionPath(projectId)}?${params.toString()}`,
    pageSchema(HandoverPackageSchema),
    { organisationId },
  );
}

export async function createHandoverPackage(
  projectId: string,
  input: HandoverPackageInput,
  organisationId?: string,
): Promise<HandoverPackage> {
  return requestJson(handoverCollectionPath(projectId), HandoverPackageSchema, {
    init: { method: "POST", ...jsonBody(input) },
    organisationId,
  });
}

export async function getHandoverPackage(
  projectId: string,
  packageId: string,
  organisationId?: string,
): Promise<HandoverPackage> {
  return requestJson(handoverItemPath(projectId, packageId), HandoverPackageSchema, {
    organisationId,
  });
}

export async function updateHandoverPackage(
  projectId: string,
  packageId: string,
  // `status` moves the package through draft/in_review/ready/rejected;
  // 'signed_off' is rejected here by the backend — use sign-off.
  patch: Partial<HandoverPackageInput> & { status?: string },
  organisationId?: string,
): Promise<HandoverPackage> {
  return requestJson(handoverItemPath(projectId, packageId), HandoverPackageSchema, {
    init: { method: "PATCH", ...jsonBody(patch) },
    organisationId,
  });
}

export async function deleteHandoverPackage(
  projectId: string,
  packageId: string,
  organisationId?: string,
): Promise<void> {
  await requestJson(handoverItemPath(projectId, packageId), z.void(), {
    init: { method: "DELETE" },
    organisationId,
  });
}

/** Manifest (JSON) — plain anchor href through the proxy (cookies carry auth). */
export function getHandoverManifestUrl(projectId: string, packageId: string): string {
  return buildProxyUrl(`${handoverItemPath(projectId, packageId)}/manifest`);
}

/** Manifest (CSV) — plain anchor href through the proxy (cookies carry auth). */
export function getHandoverManifestCsvUrl(projectId: string, packageId: string): string {
  return buildProxyUrl(`${handoverItemPath(projectId, packageId)}/manifest.csv`);
}

/** Sign off: status → signed_off. Only from status `ready` (else 422); a second sign-off → 409. */
export async function signOffHandoverPackage(
  projectId: string,
  packageId: string,
  note: string | undefined,
  organisationId?: string,
): Promise<HandoverPackage> {
  return requestJson(`${handoverItemPath(projectId, packageId)}/sign-off`, HandoverPackageSchema, {
    init: { method: "POST", ...jsonBody(note ? { note } : {}) },
    organisationId,
  });
}

// ------------------------------------------------- Phase 6: billing, edge, deployment, security, audit
// API_SPECIFICATION.md §29 (billing) and §31 (audit); DATABASE_SCHEMA.md
// §13.1 (subscription_records) and §14 (audit_records);
// FINAL_ARCHITECTURE.md §13 (Edge Connector — foundations only);
// DEPLOYMENT_ARCHITECTURE.md §4/§7 (deployment config, backup/retention).
//
// Shapes below are the REAL Phase 6 backend contracts, read from
// apps/api/app/api/v1/billing.py, deployment.py and
// apps/api/app/schemas/{billing,deployment}.py (2026-12-09) — not the
// Phase 0 spec text, which differs in several places:
// - Plans are flat DB rows: {id, key, name, description, seats,
//   max_projects, max_io_points, ai_calls_per_month, is_active} —
//   there is no `limits` object. Limits (trial 3 seats/5 projects/
//   500 IO/100 AI calls; starter 5/5/1000/500; professional 25/25/
//   10000/5000; enterprise 100/100/100000/50000) are seeded by
//   migration 0008. NOTE: the seeded trial row (5 projects / 500 IO)
//   differs from the in-code PLAN_LIMITS fallback in
//   app/models/billing.py (2 projects / 200 IO) — the UI shows the
//   seeded catalogue the API returns.
// - Subscriptions carry `plan_key` (not `plan`) and `billing_provider`
//   ("stub" — the only provider; no live billing provider exists).
//   Create/change-plan bodies carry `plan_key` (not `plan`).
// - GET /billing/subscriptions LAZILY CREATES a 14-day trial when the
//   organisation has none — it does not 404. GET /billing/usage
//   returns the quotas directly (ai_calls_quota, projects_limit,
//   seats_limit, io_points_limit).
// - Deployment config lives at /deployment-configs/current (404 = no
//   config recorded yet, not "API missing") and stores REFERENCES BY
//   NAME ONLY — the API rejects anything that looks like a secret, a
//   URL or a connection string.
// - Edge connectors live at /edge-connectors (page envelope). Create
//   body is {name, outbound_only, read_only, allowlist} — no
//   description field. Health is a POST (report), not a GET history:
//   history is read from the audit log (action=update,
//   resource_type=edge_connector, details.event="health_report").
// - There is NO /security/status endpoint in the backend: the
//   security page shows the documented RLS statement instead (see
//   lib/phase6.ts RLS_DOCUMENTED_STATEMENT).
//
// Honesty rules for this section:
// - No endpoint here accepts or returns card data or payment tokens
//   (API §29). There is no billing provider connected, so the billing
//   page says so plainly — "test mode, no payment is taken".
// - A 404 from a route that does not exist in this deployment means
//   the API is not deployed yet — the pages catch it (see
//   lib/phase6.ts isNotFoundError) and show an honest "not available
//   yet" state instead of inventing data. Clients do NOT fall back to
//   demo data. (A 404 from /deployment-configs/current or a scoped
//   item route means "no such record", not "API missing" — the pages
//   distinguish the two.)
// - Deployment config and security status are read-only displays. No
//   secret is ever rendered: lib/phase6.ts deploymentDisplayValue
//   masks secret-like keys even if an API ever returned them.

export const PlanSchema = z.object({
  ai_calls_per_month: z.number(),
  description: z.string().nullable().optional(),
  id: z.string(),
  is_active: z.boolean().optional(),
  key: z.string(),
  /** Tolerated only: the real API returns flat limit fields, not a limits object. */
  limits: z.record(z.unknown()).optional(),
  max_io_points: z.number(),
  max_projects: z.number(),
  name: z.string(),
  seats: z.number(),
});
export type Plan = z.infer<typeof PlanSchema>;

export const SubscriptionSchema = z.object({
  billing_provider: z.string().optional(),
  cancelled_at: z.string().nullable().optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  current_period_end: z.string().nullable().optional(),
  current_period_start: z.string().nullable().optional(),
  external_customer_id: z.string().nullable().optional(),
  external_subscription_id: z.string().nullable().optional(),
  id: z.string(),
  organisation_id: z.string(),
  plan_key: z.string(),
  seats: z.number().nullable().optional(),
  status: z.string(),
  subscription_metadata: z.record(z.unknown()).optional(),
  trial_ends_at: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});
export type Subscription = z.infer<typeof SubscriptionSchema>;

export const BillingUsageSchema = z.object({
  ai_calls: z.number(),
  ai_calls_quota: z.number(),
  ai_calls_remaining: z.number(),
  ai_tokens: z.number(),
  cost_estimate: z.number().nullable().optional(),
  currency: z.string().optional(),
  io_points_limit: z.number(),
  io_points_used: z.number(),
  plan_key: z.string(),
  projects_limit: z.number(),
  projects_used: z.number(),
  seats_limit: z.number(),
  seats_used: z.number(),
  status: z.string(),
});
export type BillingUsage = z.infer<typeof BillingUsageSchema>;

/** Zod schema for a list that may be a bare array or a page envelope. */
export function listResponseSchema<T>(itemSchema: z.ZodType<T>): z.ZodType<T[]> {
  return z
    .union([z.array(itemSchema), pageSchema(itemSchema)])
    .transform((v) => (Array.isArray(v) ? v : v.items)) as z.ZodType<T[]>;
}

/** List available plans (any member). 404 = the billing API is not deployed yet. */
export async function listPlans(organisationId?: string): Promise<Plan[]> {
  return requestJson("/api/v1/billing/plans", listResponseSchema(PlanSchema), { organisationId });
}

/** Active subscription for the active organisation (owner/billing_admin/admin).
 *  NOTE: the backend lazily creates a 14-day trial when none exists, so this
 *  does not 404 for a valid organisation — a 404 here means the route is
 *  not deployed yet. */
export async function getSubscription(organisationId?: string): Promise<Subscription> {
  return requestJson("/api/v1/billing/subscriptions", SubscriptionSchema, { organisationId });
}

/** Start a subscription on a plan (owner/billing_admin). Body: {plan_key}. 201.
 *  When a live subscription already exists this changes its plan instead. */
export async function createSubscription(planKey: string, organisationId?: string): Promise<Subscription> {
  return requestJson("/api/v1/billing/subscriptions", SubscriptionSchema, {
    init: { method: "POST", ...jsonBody({ plan_key: planKey }) },
    organisationId,
  });
}

/** Change plan: POST /subscriptions/{id}/change-plan {plan_key}. 409 if already on that plan. */
export async function changePlanSubscription(
  subscriptionId: string,
  planKey: string,
  organisationId?: string,
): Promise<Subscription> {
  return requestJson(`/api/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/change-plan`, SubscriptionSchema, {
    init: { method: "POST", ...jsonBody({ plan_key: planKey }) },
    organisationId,
  });
}

/** Cancel: POST /subscriptions/{id}/cancel. 409 if already cancelled. */
export async function cancelSubscription(subscriptionId: string, organisationId?: string): Promise<Subscription> {
  return requestJson(`/api/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, SubscriptionSchema, {
    init: { method: "POST", ...jsonBody({}) },
    organisationId,
  });
}

/** Usage summary for the current period, quotas included (owner/billing_admin/admin). */
export async function getBillingUsage(organisationId?: string): Promise<BillingUsage> {
  return requestJson("/api/v1/billing/usage", BillingUsageSchema, { organisationId });
}

// ------------------------------------------------- Phase 6: edge connectors (foundations only)
// FINAL_ARCHITECTURE.md §13 + IMPLEMENTATION_ROADMAP.md §8: the Edge
// Connector is foundations only in Phase 6 — no live device connection,
// no connector release. These endpoints register connector identities
// and record health reports for the future connector; if the backend
// has not deployed them yet the page shows the foundations note and no
// registration form. Nothing here contacts a device.
//
// Real contract (apps/api/app/api/v1/deployment.py,
// apps/api/app/schemas/deployment.py): create body is
// {name, outbound_only, read_only, allowlist} — no description field.
// Health is a POST that records last_seen_at + last_health (there is
// no GET health-history endpoint); history is read from the audit log
// (action=update, resource_type=edge_connector,
// details.event="health_report"). Commands are stored as `pending` and
// never executed; read-only connectors refuse every command (403).

export const EdgeConnectorSchema = z.object({
  allowlist: z.array(z.string()).optional(),
  created_at: z.string().optional(),
  created_by: z.string().nullable().optional(),
  id: z.string(),
  last_health: z.record(z.unknown()).nullable().optional(),
  last_seen_at: z.string().nullable().optional(),
  name: z.string(),
  organisation_id: z.string(),
  outbound_only: z.boolean(),
  read_only: z.boolean(),
  status: z.string(),
  updated_at: z.string().optional(),
});
export type EdgeConnector = z.infer<typeof EdgeConnectorSchema>;

export const EdgeConnectorCommandSchema = z.object({
  command: z.string(),
  connector_id: z.string(),
  created_at: z.string(),
  created_by: z.string().nullable().optional(),
  id: z.string(),
  organisation_id: z.string(),
  payload: z.record(z.unknown()).optional(),
  status: z.string(),
  updated_at: z.string(),
});
export type EdgeConnectorCommand = z.infer<typeof EdgeConnectorCommandSchema>;

export type EdgeConnectorInput = {
  name: string;
  outbound_only?: boolean;
  read_only?: boolean;
  allowlist?: string[];
};

/** List connectors (page envelope; owner/admin/engineer may register, any member may read). */
export async function listEdgeConnectors(
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<EdgeConnector>> {
  return requestJson(`/api/v1/edge-connectors${listParams(page, pageSize)}`, pageSchema(EdgeConnectorSchema), {
    organisationId,
  });
}

export async function registerEdgeConnector(
  input: EdgeConnectorInput,
  organisationId?: string,
): Promise<EdgeConnector> {
  return requestJson("/api/v1/edge-connectors", EdgeConnectorSchema, {
    init: {
      method: "POST",
      ...jsonBody({
        allowlist: input.allowlist ?? [],
        name: input.name,
        outbound_only: input.outbound_only ?? true,
        read_only: input.read_only ?? true,
      }),
    },
    organisationId,
  });
}

export async function getEdgeConnector(connectorId: string, organisationId?: string): Promise<EdgeConnector> {
  return requestJson(`/api/v1/edge-connectors/${encodeURIComponent(connectorId)}`, EdgeConnectorSchema, {
    organisationId,
  });
}

/**
 * Report health for a connector (owner/admin/engineer). In Phase 6 the
 * connector itself does not exist, so this records a health report made
 * by an authenticated user; a future connector would call the same
 * endpoint. Sets last_seen_at + last_health and audits the report.
 */
export async function reportEdgeConnectorHealth(
  connectorId: string,
  status: "active" | "offline",
  organisationId?: string,
): Promise<EdgeConnector> {
  return requestJson(`/api/v1/edge-connectors/${encodeURIComponent(connectorId)}/health`, EdgeConnectorSchema, {
    init: { method: "POST", ...jsonBody({ details: {}, status }) },
    organisationId,
  });
}

/** Queued commands for a connector (page envelope). Stored as `pending` — nothing executes them. */
export async function listEdgeConnectorCommands(
  connectorId: string,
  organisationId?: string,
  page: number = 1,
  pageSize: number = 20,
): Promise<Page<EdgeConnectorCommand>> {
  return requestJson(
    `/api/v1/edge-connectors/${encodeURIComponent(connectorId)}/commands${listParams(page, pageSize)}`,
    pageSchema(EdgeConnectorCommandSchema),
    { organisationId },
  );
}

// ------------------------------------------------- Phase 6: deployment config (read-only display)
// DEPLOYMENT_ARCHITECTURE.md §4 (env vars) and §7 (backup/retention).
// Real contract (apps/api/app/api/v1/deployment.py): the current config
// is GET /deployment-configs/current — 404 means NO CONFIG RECORDED
// YET for this organisation, not "API missing". Values are REFERENCES
// BY NAME ONLY (database_ref, storage_bucket_ref, redis_ref,
// ai_credentials_ref) — the API rejects anything that looks like a
// secret, a URL or a connection string, so these names are safe to
// display. The page is read-only (create/update are owner/admin
// operator actions outside this UI); it also shows the live values the
// API does expose (organisation edition/retention, API health, AI
// health) when no config is recorded.

export const DeploymentConfigSchema = z.object({
  ai_credentials_ref: z.string().nullable().optional(),
  backup_retention_days: z.number().nullable().optional(),
  backup_schedule_cron: z.string().nullable().optional(),
  created_at: z.string(),
  created_by: z.string().nullable().optional(),
  database_ref: z.string().nullable().optional(),
  edition: z.string(),
  id: z.string(),
  notes: z.string().nullable().optional(),
  organisation_id: z.string(),
  redis_ref: z.string().nullable().optional(),
  storage_bucket_ref: z.string().nullable().optional(),
  updated_at: z.string(),
});
export type DeploymentConfig = z.infer<typeof DeploymentConfigSchema>;

/** Current deployment config for the active organisation (any member). 404 = none recorded yet. */
export async function getDeploymentConfig(organisationId?: string): Promise<DeploymentConfig> {
  return requestJson("/api/v1/deployment-configs/current", DeploymentConfigSchema, { organisationId });
}

// ------------------------------------------------- Phase 6: security status (read-only display)
// TENANT_SECURITY_DESIGN.md §4/§13. NO security-status endpoint exists
// in the Phase 6 backend — the security page therefore shows the
// documented statement from lib/phase6.ts (RLS_DOCUMENTED_STATEMENT)
// instead of calling an endpoint that does not exist. This client is
// kept for the day the backend adds one; it is not used by any page
// today (a 404 would mean "not deployed", not "insecure").

export const SecurityStatusSchema = z
  .object({
    force_rls: z.boolean().nullable().optional(),
    policies_count: z.number().nullable().optional(),
    rls_enabled: z.boolean().nullable().optional(),
    tables_with_rls: z.number().nullable().optional(),
  })
  .catchall(z.unknown());
export type SecurityStatus = z.infer<typeof SecurityStatusSchema>;

export async function getSecurityStatus(organisationId?: string): Promise<SecurityStatus> {
  return requestJson("/api/v1/security/status", SecurityStatusSchema, { organisationId });
}

// ------------------------------------------------- Phase 6: audit log (API_SPECIFICATION.md §31)
// Read-only; owner/admin only; page envelope; filters action /
// resource_type / resource_id / user_id. Sort is created_at DESC only.

export const AuditRecordSchema = z.object({
  action: z.string(),
  actor_type: z.string(),
  created_at: z.string(),
  details: z.record(z.unknown()).optional(),
  id: z.string(),
  ip_address: z.string().nullable().optional(),
  organisation_id: z.string().nullable().optional(),
  resource_id: z.string().nullable().optional(),
  resource_type: z.string(),
  user_agent: z.string().nullable().optional(),
  user_id: z.string().nullable().optional(),
});
export type AuditRecord = z.infer<typeof AuditRecordSchema>;

export type AuditListParams = {
  action?: string;
  page?: number;
  pageSize?: number;
  resource_id?: string;
  resource_type?: string;
  user_id?: string;
};

export async function listAudit(params: AuditListParams, organisationId?: string): Promise<Page<AuditRecord>> {
  const query = new URLSearchParams();
  query.set("page", String(params.page ?? 1));
  query.set("page_size", String(params.pageSize ?? 20));
  if (params.action) query.set("action", params.action);
  if (params.resource_type) query.set("resource_type", params.resource_type);
  if (params.resource_id) query.set("resource_id", params.resource_id);
  if (params.user_id) query.set("user_id", params.user_id);
  return requestJson(`/api/v1/audit?${query.toString()}`, pageSchema(AuditRecordSchema), {
    organisationId,
  });
}

export async function getAudit(auditId: string, organisationId?: string): Promise<AuditRecord> {
  return requestJson(`/api/v1/audit/${encodeURIComponent(auditId)}`, AuditRecordSchema, { organisationId });
}
