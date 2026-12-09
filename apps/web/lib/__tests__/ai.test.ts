import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AI_DISCLAIMER,
  extractFindings,
  extractionSummary,
  formatCostEstimate,
  formatTokens,
  isAuthorisationRequiredError,
  isFallbackUsage,
  isLocalExtraction,
  isTerminalSessionStatus,
  resultToText,
  sessionOutputLabel,
  sessionPollIntervalMs,
  usageTotals,
} from "../ai";
import {
  AiProviderSchema,
  AiSessionCreateResponseSchema,
  AiSessionSchema,
  AiUsageRecordSchema,
  ApiError,
  AiHealthSchema,
  ControlSequenceSchema,
  createAiSession,
  getAiSessionUsage,
  HlcRecordSchema,
  legacyProviderHealthy,
  LegacyAiHealthSchema,
  RequirementSchema,
} from "../api";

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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AI Zod schemas", () => {
  it("accepts a provider health row and rejects a missing healthy flag", () => {
    const row = { healthy: false, model: null, provider: "openai" };
    expect(AiProviderSchema.parse(row).provider).toBe("openai");
    expect(() => AiProviderSchema.parse({ provider: "openai" })).toThrow();
  });

  it("accepts a running session and a completed local-extraction session", () => {
    const running = { id: "s1", status: "running", task_type: "analyse_document" };
    expect(AiSessionSchema.parse(running).status).toBe("running");
    const local = {
      ai_generated: false,
      disclaimer: AI_DISCLAIMER,
      id: "s2",
      provider: "local",
      result: "extracted text",
      status: "completed",
      task_type: "analyse_document",
      unverified: true,
    };
    const parsed = AiSessionSchema.parse(local);
    expect(parsed.provider).toBe("local");
    expect(parsed.result).toBe("extracted text");
  });

  it("accepts the 202 session-create response", () => {
    expect(
      AiSessionCreateResponseSchema.parse({ ai_session_id: "s1", status: "running" }).ai_session_id,
    ).toBe("s1");
  });

  it("accepts a usage row with string cost and nullable tokens", () => {
    const row = {
      cost_estimate: "0.0123",
      currency: "USD",
      latency_ms: 812,
      model: "gpt-4o-mini",
      prompt_tokens: 120,
      provider: "openai",
      status: "success",
      total_tokens: 340,
    };
    const parsed = AiUsageRecordSchema.parse(row);
    expect(parsed.cost_estimate).toBe("0.0123");
    expect(parsed.completion_tokens).toBeUndefined();
  });

  it("accepts an AI-extracted requirement with session link", () => {
    const req = {
      ai_extracted: true,
      ai_session_id: "s2",
      category: "functional",
      id: "r1",
      project_id: "p1",
      reference: "REQ-001",
      status: "draft",
      title: "Maintain 21°C",
    };
    const parsed = RequirementSchema.parse(req);
    expect(parsed.ai_extracted).toBe(true);
    expect(parsed.ai_session_id).toBe("s2");
  });

  it("accepts an AI-drafted sequence and rejects a missing version", () => {
    const seq = {
      ai_generated: true,
      content: "Start the AHU…",
      id: "q1",
      project_id: "p1",
      reference: "SEQ-AHU-01",
      sequence_type: "soo",
      status: "draft",
      title: "AHU sequence",
      version: 1,
    };
    expect(ControlSequenceSchema.parse(seq).version).toBe(1);
    expect(() => ControlSequenceSchema.parse({ ...seq, version: undefined })).toThrow();
  });

  it("accepts an HLC record with linked IO points", () => {
    const hlc = {
      check_type: "logic",
      control_sequence_id: "q1",
      id: "h1",
      io_point_ids: ["io1", "io2"],
      project_id: "p1",
      reference: "HLC-001",
      status: "open",
      title: "AHU interlock check",
    };
    expect(HlcRecordSchema.parse(hlc).io_point_ids).toEqual(["io1", "io2"]);
  });
});

describe("session status / polling helpers", () => {
  it("treats completed/failed/cancelled as terminal and running as not", () => {
    expect(isTerminalSessionStatus("completed")).toBe(true);
    expect(isTerminalSessionStatus("failed")).toBe(true);
    expect(isTerminalSessionStatus("cancelled")).toBe(true);
    expect(isTerminalSessionStatus("running")).toBe(false);
  });

  it("polls every 2s while running and stops at a terminal status", () => {
    expect(sessionPollIntervalMs("running")).toBe(2000);
    expect(sessionPollIntervalMs("completed")).toBe(false);
    expect(sessionPollIntervalMs("failed")).toBe(false);
    expect(sessionPollIntervalMs(undefined)).toBe(2000);
  });

  it("labels local sessions as local extraction, never as AI output", () => {
    expect(isLocalExtraction({ provider: "local" })).toBe(true);
    expect(isLocalExtraction({ provider: "openai" })).toBe(false);
    expect(isLocalExtraction({ provider: null })).toBe(false);
    expect(sessionOutputLabel({ provider: "local" })).toBe("local extraction, no AI provider");
    expect(sessionOutputLabel({ provider: "openai" })).toContain("Unverified");
  });
});

describe("privacy gate detection", () => {
  it("detects the 422 ai_authorisation_required envelope and nothing else", () => {
    const gate = new ApiError(
      "fail",
      422,
      JSON.stringify({ error: { code: "ai_authorisation_required", message: "Authorisation required." } }),
    );
    expect(isAuthorisationRequiredError(gate)).toBe(true);
    const other422 = new ApiError(
      "fail",
      422,
      JSON.stringify({ error: { code: "validation_error", message: "Bad input." } }),
    );
    expect(isAuthorisationRequiredError(other422)).toBe(false);
    expect(isAuthorisationRequiredError(new ApiError("fail", 403, null))).toBe(false);
    expect(isAuthorisationRequiredError(new Error("fail"))).toBe(false);
  });
});

describe("usage / cost helpers", () => {
  it("marks fallback rows by status or flag", () => {
    expect(isFallbackUsage({ status: "fallback" })).toBe(true);
    expect(isFallbackUsage({ fallback_used: true, status: "success" })).toBe(true);
    expect(isFallbackUsage({ status: "success" })).toBe(false);
  });

  it("formats cost estimates as estimates and missing values as —", () => {
    expect(formatCostEstimate(0.0123, "USD")).toBe("≈ USD 0.0123 (estimate)");
    expect(formatCostEstimate("0.5", "USD")).toBe("≈ USD 0.5000 (estimate)");
    expect(formatCostEstimate(null, "USD")).toBe("—");
    expect(formatTokens(null)).toBe("—");
    expect(formatTokens(42)).toBe("42");
  });

  it("sums tokens and cost across usage rows", () => {
    const totals = usageTotals([
      {
        cost_estimate: "0.01",
        currency: "USD",
        model: "m1",
        prompt_tokens: 100,
        provider: "openai",
        status: "success",
        total_tokens: 150,
      },
      {
        completion_tokens: 50,
        cost_estimate: 0.02,
        currency: "USD",
        model: "m2",
        prompt_tokens: 10,
        provider: "gemini",
        status: "fallback",
      },
    ]);
    expect(totals.promptTokens).toBe(110);
    expect(totals.completionTokens).toBe(50);
    expect(totals.totalTokens).toBe(210);
    expect(totals.costEstimate).toBeCloseTo(0.03);
    expect(totals.currency).toBe("USD");
    expect(totals.sessionsWithFallback).toBe(1);
  });
});

describe("session result helpers", () => {
  it("extracts text from string, content-field and JSON results", () => {
    expect(resultToText("plain draft")).toBe("plain draft");
    expect(resultToText({ content: "from content" })).toBe("from content");
    expect(resultToText(null)).toBeNull();
    const json = resultToText({ findings: [{ message: "gap" }] });
    expect(json).toContain("findings");
  });

  it("extracts advisory findings and ignores non-findings results", () => {
    expect(
      extractFindings({ findings: [{ message: "Missing setpoint.", severity: "high" }, "Free-text finding"] }),
    ).toEqual([
      { message: "Missing setpoint.", severity: "high" },
      { message: "Free-text finding" },
    ]);
    expect(extractFindings({ content: "no findings here" })).toEqual([]);
    expect(extractFindings("plain")).toEqual([]);
  });

  it("summarises an extraction result (count + created ids + mode)", () => {
    expect(
      extractionSummary({
        count: 3,
        extraction_mode: "local",
        label: "local extraction, no AI provider",
        requirements_created: ["r1", "r2", "r3"],
      }),
    ).toEqual({
      count: 3,
      extractionMode: "local",
      label: "local extraction, no AI provider",
      requirementsCreated: ["r1", "r2", "r3"],
    });
    expect(extractionSummary({})).toEqual({
      count: undefined,
      extractionMode: undefined,
      label: undefined,
      requirementsCreated: [],
    });
    expect(extractionSummary(null).requirementsCreated).toEqual([]);
  });
});

describe("AI session client calls", () => {
  it("posts a session through the proxy and parses the 202 response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ai_session_id: "s1", status: "running" }, 202));
    vi.stubGlobal("fetch", fetchMock);
    const res = await createAiSession({
      authorised_to_send_externally: false,
      input: "Extract requirements",
      project_id: "p1",
      task_type: "analyse_document",
    });
    expect(res.ai_session_id).toBe("s1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/proxy/api/v1/ai/sessions");
    const body = JSON.parse(String(init.body));
    expect(body.task_type).toBe("analyse_document");
    expect(body.authorised_to_send_externally).toBe(false);
    expect(body.provider).toBeUndefined();
  });

  it("accepts session usage as a bare array and as a page envelope", async () => {
    const row = {
      cost_estimate: 0.01,
      currency: "USD",
      model: "m1",
      prompt_tokens: 10,
      provider: "local",
      status: "success",
      total_tokens: 20,
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse([row])));
    expect(await getAiSessionUsage("s1")).toHaveLength(1);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ items: [row], page: 1, page_size: 20, total_items: 1, total_pages: 1 }),
      ),
    );
    expect(await getAiSessionUsage("s1")).toHaveLength(1);
  });

  it("reads legacy provider health in either spelling", () => {
    expect(LegacyAiHealthSchema.parse({ providers: { openai: { status: "not_configured" } }, status: "no_providers_configured" }).status).toBe(
      "no_providers_configured",
    );
    expect(LegacyAiHealthSchema.parse({ providers: { openai: { configured: true, model: "gpt-4o" } }, status: "ok" }).providers?.openai?.configured).toBe(true);
    expect(legacyProviderHealthy({ status: "configured" })).toBe(true);
    expect(legacyProviderHealthy({ status: "not_configured" })).toBe(false);
    expect(legacyProviderHealthy({ configured: false, status: "configured" })).toBe(false);
    expect(legacyProviderHealthy(undefined)).toBe(false);
  });

  it("parses the real /ai/health response shape (coordinator fix, Phase 6)", () => {
    // Live response: {status, default_provider, providers: {name: {status, model}}}.
    // The strict schema previously required `configured: boolean`, which the
    // endpoint never returns, so getAiHealth() failed validation live.
    const parsed = AiHealthSchema.parse({
      status: "no_providers_configured",
      default_provider: "gemini",
      providers: { gemini: { status: "not_configured", model: "gemini-3.5-flash-lite" } },
    });
    expect(parsed.providers?.gemini?.status).toBe("not_configured");
    expect(parsed.default_provider).toBe("gemini");
  });
});
