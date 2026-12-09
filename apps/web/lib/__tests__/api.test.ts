import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  buildApiUrl,
  getHealth,
  getOrganisations,
  getProjects,
  HealthSchema,
  IoPointSchema,
  login,
  MeResponseSchema,
  ProjectSchema,
  TokenResponseSchema,
} from "../api";
import { clearTokens, getAccessToken, setTokens } from "../tokens";

describe("buildApiUrl", () => {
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

  it("accepts a token response and a /me response", () => {
    const user = {
      created_at: "2026-12-09T00:00:00Z",
      email: "a@example.com",
      full_name: "A",
      id: "u1",
      status: "active",
      updated_at: "2026-12-09T00:00:00Z",
    };
    const token = {
      access_token: "acc",
      active_organisation_id: "o1",
      expires_in: 900,
      organisations: [{ id: "o1", name: "Acme", slug: "acme" }],
      refresh_token: "ref",
      user,
    };
    expect(TokenResponseSchema.parse(token).access_token).toBe("acc");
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
      vi.fn().mockResolvedValue({ ok: false, status: 500, statusText: "Server Error", text: async () => "boom" }),
    );
    await expect(getHealth()).rejects.toBeInstanceOf(ApiError);
    await expect(getHealth()).rejects.toThrow("500");
    vi.unstubAllGlobals();
  });

  it("sends no Authorization header when no token is stored", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => [],
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => "[]",
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => undefined,
    });
    await getOrganisations();
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers["X-Organisation-Id"]).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("sends the Bearer token and the organisation-selection header when set", async () => {
    const store = new Map<string, string>([
      ["bmspro.access_token", "tok-123"],
      ["bmspro.refresh_token", "ref-123"],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => {
        store.delete(k);
      },
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    });
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => [],
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => "[]",
    });
    vi.stubGlobal("fetch", fetchMock);
    await getProjects("org-1");
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok-123");
    expect(headers["X-Organisation-Id"]).toBe("org-1");
    vi.unstubAllGlobals();
  });
});

describe("login", () => {
  it("stores the returned tokens on success", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => {
        store.delete(k);
      },
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    });
    const user = {
      created_at: "2026-12-09T00:00:00Z",
      email: "a@example.com",
      full_name: "A",
      id: "u1",
      status: "active",
      updated_at: "2026-12-09T00:00:00Z",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        json: async () => ({
          access_token: "acc",
          active_organisation_id: "o1",
          expires_in: 900,
          organisations: [{ id: "o1", name: "Acme", slug: "acme" }],
          refresh_token: "ref",
          user,
        }),
        ok: true,
        status: 200,
        statusText: "OK",
        text: async () => "",
      }),
    );
    const data = await login("a@example.com", "password1234");
    expect(data.access_token).toBe("acc");
    expect(getAccessToken()).toBe("acc");
    vi.unstubAllGlobals();
  });

  it("surfaces the backend detail on a 401 (identical for unknown email / wrong password)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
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

describe("token storage", () => {
  it("setTokens / clearTokens round-trip through localStorage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => {
        store.delete(k);
      },
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    });
    setTokens("a", "r");
    expect(getAccessToken()).toBe("a");
    clearTokens();
    expect(getAccessToken()).toBeNull();
    vi.unstubAllGlobals();
  });
});
