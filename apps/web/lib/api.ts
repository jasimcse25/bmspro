import { z } from "zod";

/**
 * Typed API client for the BMS Engineering Pro AI backend.
 *
 * Base URL comes from NEXT_PUBLIC_API_URL (default http://localhost:8000).
 * No request is made at import time; every function is an explicit call.
 * Errors are honest: non-2xx responses and invalid payloads throw ApiError
 * with the status / validation detail, never silent fallback data.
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
}

export const HealthSchema = z.object({
  status: z.string(),
  service: z.string().optional(),
  version: z.string().optional(),
});
export type Health = z.infer<typeof HealthSchema>;

export const OrganisationSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string().optional(),
  created_at: z.string().optional(),
});
export type Organisation = z.infer<typeof OrganisationSchema>;

export const ProjectSchema = z.object({
  id: z.string(),
  organisation_id: z.string(),
  name: z.string(),
  description: z.string().optional().nullable(),
  status: z.string(),
  created_at: z.string().optional(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const IoPointSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  name: z.string(),
  point_type: z.enum(["AI", "DI", "AO", "DO"]),
  protocol: z.enum(["BACnet", "Modbus", "Other"]),
  address: z.string(),
  unit: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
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
  organisationId?: string;
  init?: RequestInit;
};

async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<T> {
  const url = buildApiUrl(path);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.organisationId) headers["X-Organisation-Id"] = options.organisationId;

  let response: Response;
  try {
    response = await fetch(url, { ...options.init, headers });
  } catch (cause) {
    throw new ApiError(
      `Could not reach the API at ${url}: ${cause instanceof Error ? cause.message : String(cause)}`,
      null,
      null,
    );
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new ApiError(`API request failed: ${response.status} ${response.statusText} for ${url}`, response.status, body || null);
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

export async function getHealth(): Promise<Health> {
  return requestJson("/api/v1/health", HealthSchema);
}

export async function getRootHealth(): Promise<Health> {
  return requestJson("/health", HealthSchema);
}

export async function getOrganisations(): Promise<Organisation[]> {
  return requestJson("/api/v1/organisations", z.array(OrganisationSchema));
}

export async function getProjects(organisationId: string): Promise<Project[]> {
  return requestJson("/api/v1/projects", z.array(ProjectSchema), { organisationId });
}

export async function getIoPoints(organisationId: string, projectId: string): Promise<IoPoint[]> {
  return requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}/io-points`, z.array(IoPointSchema), {
    organisationId,
  });
}

export async function getAiHealth(): Promise<AiHealth> {
  return requestJson("/api/v1/ai/health", AiHealthSchema);
}
