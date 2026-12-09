import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  buildApiUrl,
  buildProxyUrl,
  DashboardSummarySchema,
  DocumentSchema,
  getHealth,
  getProjects,
  HealthSchema,
  ImportSummarySchema,
  IoPointSchema,
  listParams,
  login,
  MeResponseSchema,
  pageSchema,
  ProjectSchema,
  SessionResponseSchema,
  ValidateResponseSchema,
} from "../api";

const user = {
  created_at: "2026-12-09T00:00:00Z",
  email: "a@example.com",
  full_name: "A",
  id: "u1",
  status: "active",
  updated_at: "2026-12-09T00:00:00Z",
};

const session = {
  active_organisation_id: "o1",
  expires_in: 900,
  organisations: [{ id: "o1", name: "Acme", slug: "acme" }],
  user,
};

function jsonResponse(body: unknown, status = 200) {
  return {
    headers: { get: () => null },
    json: async () => body,
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    text: async () => JSON.stringify(body),
  };
}

describe("buildApiUrl / buildProxyUrl", () => {
  it("joins base and path", () => {
    expect(buildApiUrl("/api/v1/health", "http://localhost:8000")).toBe(
      "http://localhost:8000/api/v1/health",
    );
  });

  it("adds a leading slash and strips trailing slashes from the base", () => {
    expect(buildApiUrl("api/v1/health", "http://localhost:8000/")).toBe(
      "http://localhost:8000/api/v1/health",
    );
  });

  it("uses NEXT_PUBLIC_API_URL default when no base is given", () => {
    expect(buildApiUrl("/health")).toBe("http://localhost:8000/health");
  });

  it("builds proxy URLs for browser requests", () => {
    expect(buildProxyUrl("/api/v1/projects")).toBe("/api/proxy/api/v1/projects");
    expect(buildProxyUrl("api/v1/auth/me")).toBe("/api/proxy/api/v1/auth/me");
  });

  it("listParams defaults to page 1, size 20 and clamps page_size to 100", () => {
    expect(listParams()).toBe("?page=1&page_size=20");
    expect(listParams(2, 500)).toBe("?page=2&page_size=100");
    expect(listParams(0, 0)).toBe("?page=1&page_size=1");
  });
});

describe("Zod schemas", () => {
  it("accepts a valid health payload", () => {
    expect(HealthSchema.parse({ status: "ok" }).status).toBe("ok");
  });

  it("rejects a health payload missing status", () => {
    expect(() => HealthSchema.parse({})).toThrow();
  });

  it("accepts a backend-shaped IO point (tag/signal/unit, no protocol/address)", () => {
    const valid = {
      engineering_unit: "°C",
      id: "1",
      name: "SAT-01",
      organisation_id: "o1",
      point_type: "AI",
      project_id: "p1",
      signal_type: "0-10V",
      tag: "SAT-01",
    };
    expect(IoPointSchema.parse(valid).point_type).toBe("AI");
    expect(IoPointSchema.parse(valid).tag).toBe("SAT-01");
  });

  it("accepts a valid project", () => {
    expect(
      ProjectSchema.parse({ id: "p1", name: "HVAC", organisation_id: "o1", status: "draft" }).name,
    ).toBe("HVAC");
  });

  it("parses the pagination envelope and rejects a bare array", () => {
    const envelope = {
      items: [{ id: "p1", name: "HVAC", organisation_id: "o1", status: "draft" }],
      page: 1,
      page_size: 20,
      total_items: 1,
      total_pages: 1,
    };
    const parsed = pageSchema(ProjectSchema).parse(envelope);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.total_items).toBe(1);
    expect(() => pageSchema(ProjectSchema).parse([{ id: "p1" }])).toThrow();
  });

  it("accepts a dashboard summary with counts and recent activity", () => {
    const summary = {
      buildings_count: 1,
      controllers_count: 2,
      documents_count: 3,
      equipment_count: 4,
      io_points_count: 5,
      projects_count: 6,
      recent_activity: [
        {
          action: "create",
          created_at: "2026-12-09T00:00:00Z",
          id: "a1",
          resource_id: "p1",
          resource_type: "project",
          user_id: "u1",
        },
      ],
      systems_count: 7,
    };
    expect(DashboardSummarySchema.parse(summary).projects_count).toBe(6);
  });

  it("accepts a document with its current revision", () => {
    const doc = {
      created_at: "2026-12-09T00:00:00Z",
      current_revision: {
        content_type: "application/pdf",
        created_at: "2026-12-09T00:00:00Z",
        document_id: "d1",
        filename: "spec.pdf",
        id: "r1",
        revision_number: 1,
        sha256: "abc",
        size_bytes: 1234,
        storage_path: "org/d1/1/spec.pdf",
      },
      current_revision_id: "r1",
      id: "d1",
      name: "spec.pdf",
      organisation_id: "o1",
      revision_count: 1,
      updated_at: "2026-12-09T00:00:00Z",
    };
    expect(DocumentSchema.parse(doc).revision_count).toBe(1);
  });

  it("accepts an IO import summary and a validate response", () => {
    const summary = {
      errors: [{ errors: ["invalid signal_type 'XX'"], row: 3, tag: "BAD" }],
      failed: 1,
      imported: 1,
      skipped: 0,
      updated: 0,
    };
    expect(ImportSummarySchema.parse(summary).failed).toBe(1);
    expect(
      ValidateResponseSchema.parse({ issues: summary.errors, rows_with_issues: 1, total_rows: 2 })
        .rows_with_issues,
    ).toBe(1);
  });

  it("accepts a session response (no tokens — the proxy strips them) and a /me response", () => {
    expect(SessionResponseSchema.parse(session).user.email).toBe("a@example.com");
    expect("access_token" in SessionResponseSchema.parse(session)).toBe(false);
    expect(
      MeResponseSchema.parse({
        active_organisation_id: "o1",
        memberships: [{ organisation_id: "o1", organisation_name: "Acme", role: "owner" }],
        organisations: [{ id: "o1", name: "Acme", slug: "acme" }],
        user,
      }).memberships[0]?.role,
    ).toBe("owner");
  });
});

describe("API client error handling", () => {
  it("throws ApiError on a non-2xx response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ headers: { get: () => null }, ok: false, status: 500, statusText: "Server Error", text: async () => "boom" }),
    );
    await expect(getHealth()).rejects.toBeInstanceOf(ApiError);
    await expect(getHealth()).rejects.toThrow("500");
    vi.unstubAllGlobals();
  });

  it("requests go through the proxy with same-origin credentials and no Authorization header", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ items: [], page: 1, page_size: 20, total_items: 0, total_pages: 0 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const page = await getProjects("org-1");
    expect(page.items).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/proxy/api/v1/projects?page=1&page_size=20");
    expect(init.credentials).toBe("same-origin");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers["X-Organisation-Id"]).toBe("org-1");
    vi.unstubAllGlobals();
  });

  it("retries once after a 401 via the proxy refresh endpoint", async () => {
    const envelope = { items: [], page: 1, page_size: 20, total_items: 0, total_pages: 0 };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "unauthenticated", message: "Not authenticated" } }, 401),
      )
      .mockResolvedValueOnce(jsonResponse(session))
      .mockResolvedValueOnce(jsonResponse(envelope));
    vi.stubGlobal("fetch", fetchMock);
    const page = await getProjects("org-1");
    expect(page.total_items).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/proxy/api/v1/auth/refresh");
    vi.unstubAllGlobals();
  });

  it("surfaces the rate-limit code and a friendly message with Retry-After", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      headers: { get: (name: string) => (name === "retry-after" ? "45" : null) },
      json: async () => ({}),
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      text: async () =>
        JSON.stringify({ error: { code: "rate_limited", message: "Too many requests. Please try again later." } }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await login("a@example.com", "password1234");
      expect.unreachable();
    } catch (cause) {
      expect(cause).toBeInstanceOf(ApiError);
      const err = cause as ApiError;
      expect(err.status).toBe(429);
      expect(err.code()).toBe("rate_limited");
      expect(err.retryAfter).toBe(45);
      expect(err.friendlyMessage()).toContain("Too many attempts");
      expect(err.friendlyMessage()).toContain("45 seconds");
    }
    vi.unstubAllGlobals();
  });

  it("parses duplicate_document details (existing document id + name)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      headers: { get: () => null },
      json: async () => ({}),
      ok: false,
      status: 409,
      statusText: "Conflict",
      text: async () =>
        JSON.stringify({
          error: {
            code: "duplicate_document",
            details: { existing_document_id: "d-99", existing_document_name: "spec.pdf" },
            message: "An identical file already exists in this organisation.",
          },
        }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const { uploadDocument } = await import("../api");
    await expect(
      uploadDocument({ file: new File(["x"], "spec.pdf", { type: "application/pdf" }) }),
    ).rejects.toMatchObject({ status: 409 });
    try {
      await uploadDocument({ file: new File(["x"], "spec.pdf", { type: "application/pdf" }) });
    } catch (cause) {
      const err = cause as ApiError;
      expect(err.code()).toBe("duplicate_document");
      expect(err.details()?.existing_document_id).toBe("d-99");
      expect(err.details()?.existing_document_name).toBe("spec.pdf");
    }
    vi.unstubAllGlobals();
  });
});

describe("login", () => {
  it("returns the session without any token material (tokens live in httpOnly cookies)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(session)));
    const data = await login("a@example.com", "password1234");
    expect(data.user.email).toBe("a@example.com");
    expect("access_token" in data).toBe(false);
    expect("refresh_token" in data).toBe(false);
    vi.unstubAllGlobals();
  });

  it("surfaces the backend detail on a 401 (identical for unknown email / wrong password)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        headers: { get: () => null },
        json: async () => ({}),
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        text: async () => JSON.stringify({ detail: "Invalid email or password." }),
      }),
    );
    await expect(login("a@example.com", "wrongpassword")).rejects.toMatchObject({ status: 401 });
    try {
      await login("a@example.com", "wrongpassword");
    } catch (cause) {
      expect(cause).toBeInstanceOf(ApiError);
      expect((cause as ApiError).detail()).toBe("Invalid email or password.");
    }
    vi.unstubAllGlobals();
  });
});
