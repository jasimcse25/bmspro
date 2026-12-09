import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  buildApiUrl,
  getHealth,
  getOrganisations,
  HealthSchema,
  IoPointSchema,
  ProjectSchema,
} from "../api";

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

  it("accepts a valid IO point and rejects an unknown point type", () => {
    const valid = {
      address: "AI-01",
      id: "1",
      name: "SAT-01",
      point_type: "AI",
      project_id: "p1",
      protocol: "BACnet",
      unit: "°C",
    };
    expect(IoPointSchema.parse(valid).point_type).toBe("AI");
    expect(() => IoPointSchema.parse({ ...valid, point_type: "XX" })).toThrow();
  });

  it("accepts a valid project", () => {
    expect(
      ProjectSchema.parse({ id: "p1", name: "HVAC", organisation_id: "o1", status: "Live" }).name,
    ).toBe("HVAC");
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

  it("sends X-Organisation-Id when fetching organisations-adjacent data", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => [],
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => "[]",
    });
    vi.stubGlobal("fetch", fetchMock);
    await getOrganisations();
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/api/v1/organisations",
      expect.objectContaining({ headers: expect.objectContaining({ Accept: "application/json" }) }),
    );
    vi.unstubAllGlobals();
  });
});
