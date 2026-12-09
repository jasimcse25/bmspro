import { ApiError, type AiSession, type AiUsageRecord } from "./api";

/**
 * AI labelling + session helpers (Phase 3).
 *
 * Rules (AI_PROVIDER_ARCHITECTURE.md §14, API_SPECIFICATION.md §28.2):
 * - Every AI output is unverified engineering assistance until a human
 *   reviews it. The UI must label it wherever it appears.
 * - Local extraction (provider "local") is NOT AI output: it must be
 *   labelled "local extraction, no AI provider", never as AI output.
 * - No AI output is ever presented as verified, approved or deployable.
 */

export const AI_DISCLAIMER =
  "AI-generated engineering assistance. Verify before use. Do not deploy to live equipment.";

export const LOCAL_EXTRACTION_LABEL = "local extraction, no AI provider";

export const AI_UNVERIFIED_LABEL = "Unverified — AI-generated, needs human review";

/** Task types the gateway accepts (API_SPECIFICATION.md §28) that the
 * session form can actually start. `generate_structured_output` is NOT
 * listed: the real backend requires a `structured_schema` for it, and
 * sequence drafting has its own endpoint (see sequences page). */
export const AI_TASK_TYPES = [
  { label: "Analyse document (extract requirements)", value: "analyse_document" },
  { label: "Review requirements (advisory findings)", value: "review_requirements" },
  { label: "Explain an engineering issue", value: "explain_issue" },
  { label: "Generate text", value: "generate_text" },
] as const;

export type AiTaskType = (typeof AI_TASK_TYPES)[number]["value"];

export function aiTaskTypeLabel(taskType: string): string {
  return AI_TASK_TYPES.find((t) => t.value === taskType)?.label ?? taskType;
}

/** Provider preference options for the session form. */
export const AI_PROVIDER_PREFERENCES = [
  { label: "Automatic (gateway routing)", value: "" },
  { label: "OpenAI", value: "openai" },
  { label: "Anthropic", value: "anthropic" },
  { label: "Gemini", value: "gemini" },
  { label: "Local (no external provider)", value: "local" },
] as const;

export const TERMINAL_SESSION_STATUSES = ["completed", "failed", "cancelled"] as const;

export function isTerminalSessionStatus(status: string): boolean {
  return (TERMINAL_SESSION_STATUSES as readonly string[]).includes(status);
}

export function isRunningSessionStatus(status: string): boolean {
  return status === "running";
}

/**
 * Polling interval for a session detail query: poll every 2s while the
 * session is running, stop once it reaches a terminal status. Returning
 * `false` tells TanStack Query not to refetch.
 */
export function sessionPollIntervalMs(status: string | undefined): number | false {
  if (!status) return 2000;
  return isRunningSessionStatus(status) ? 2000 : false;
}

/** True when the session ran through deterministic local extraction
 * (no AI provider). The backend marks this with
 * `extraction_mode: "local"` on the session result; `provider:
 * "local"` is the older spelling — accept either. */
export function isLocalExtraction(
  session: Pick<AiSession, "provider" | "extraction_mode"> | null | undefined,
): boolean {
  return session?.provider === "local" || session?.extraction_mode === "local";
}

/**
 * The provenance label for a session's output. Local sessions are never
 * labelled as AI output.
 */
export function sessionOutputLabel(
  session: Pick<AiSession, "provider" | "extraction_mode"> | null | undefined,
): string {
  if (isLocalExtraction(session)) return LOCAL_EXTRACTION_LABEL;
  return AI_UNVERIFIED_LABEL;
}

/** True when the error is the privacy-gate refusal (422 ai_authorisation_required). */
export function isAuthorisationRequiredError(cause: unknown): boolean {
  return (
    cause instanceof ApiError &&
    cause.status === 422 &&
    cause.code() === "ai_authorisation_required"
  );
}

/** True when a usage row came from an approved fallback (not the first-choice provider). */
export function isFallbackUsage(record: Pick<AiUsageRecord, "status"> & { fallback_used?: boolean | null }): boolean {
  return record.status === "fallback" || record.fallback_used === true;
}

/** "≈ $0.0123 USD (estimate)" — cost is always an estimate, never a bill. */
export function formatCostEstimate(
  cost: number | string | null | undefined,
  currency: string | null | undefined,
): string {
  if (cost === null || cost === undefined || cost === "") return "—";
  const n = typeof cost === "string" ? Number(cost) : cost;
  if (!Number.isFinite(n)) return "—";
  const cur = currency ?? "USD";
  return `≈ ${cur} ${n.toFixed(4)} (estimate)`;
}

export function formatTokens(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : String(n);
}

/** Sum tokens + cost across usage rows (for the per-organisation summary). */
export function usageTotals(records: AiUsageRecord[]): {
  completionTokens: number;
  costEstimate: number;
  currency: string | null;
  promptTokens: number;
  sessionsWithFallback: number;
  totalTokens: number;
} {
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let costEstimate = 0;
  let currency: string | null = null;
  let sessionsWithFallback = 0;
  for (const r of records) {
    promptTokens += r.prompt_tokens ?? 0;
    completionTokens += r.completion_tokens ?? 0;
    totalTokens += r.total_tokens ?? (r.prompt_tokens ?? 0) + (r.completion_tokens ?? 0);
    const cost = r.cost_estimate === null || r.cost_estimate === undefined ? NaN : Number(r.cost_estimate);
    if (Number.isFinite(cost)) costEstimate += cost;
    if (r.currency && !currency) currency = r.currency;
    if (isFallbackUsage(r)) sessionsWithFallback += 1;
  }
  return { completionTokens, costEstimate, currency, promptTokens, sessionsWithFallback, totalTokens };
}

/**
 * Pull a human-readable text out of an opaque session `result`.
 * The gateway returns structured output per task; the shapes differ, so
 * this is deliberately generic: prefer a string result, then common
 * text fields, then a JSON rendering. Never invents content.
 */
export function resultToText(result: unknown): string | null {
  if (result === null || result === undefined) return null;
  if (typeof result === "string") return result;
  if (typeof result === "object") {
    const obj = result as Record<string, unknown>;
    for (const key of ["content", "text", "summary", "output", "draft"]) {
      const value = obj[key];
      if (typeof value === "string" && value.trim() !== "") return value;
    }
    try {
      return JSON.stringify(result, null, 2);
    } catch {
      return null;
    }
  }
  return String(result);
}

/** Advisory findings from a review-requirements session result, if any. */
export function extractFindings(result: unknown): { message: string; severity?: string }[] {  if (typeof result !== "object" || result === null) return [];
  const findings = (result as Record<string, unknown>).findings;
  if (!Array.isArray(findings)) return [];
  return findings
    .map((f) => {
      if (typeof f === "string") return { message: f };
      if (typeof f === "object" && f !== null) {
        const obj = f as Record<string, unknown>;
        const message =
          typeof obj.message === "string"
            ? obj.message
            : typeof obj.finding === "string"
              ? obj.finding
              : typeof obj.text === "string"
                ? obj.text
                : typeof obj.summary === "string"
                  ? obj.summary
                  : null;
        if (!message) return null;
        const severity = typeof obj.severity === "string" ? obj.severity : undefined;
        return { message, severity };
      }
      return null;
    })
    .filter((f): f is { message: string; severity?: string } => f !== null);
}

/**
 * Extraction summary from an analyse-document session result. The real
 * backend result carries `{extraction_mode, count,
 * requirements_created: [ids]}` — the extracted items themselves live
 * on the created requirement rows, not in the result, so there is no
 * per-item confidence to display from the session alone.
 */
export function extractionSummary(result: unknown): {
  count?: number;
  extractionMode?: string;
  label?: string;
  requirementsCreated: string[];
} {
  if (typeof result !== "object" || result === null) {
    return { requirementsCreated: [] };
  }
  const obj = result as Record<string, unknown>;
  const count = typeof obj.count === "number" ? obj.count : undefined;
  const extractionMode = typeof obj.extraction_mode === "string" ? obj.extraction_mode : undefined;
  const label = typeof obj.label === "string" ? obj.label : undefined;
  const requirementsCreated = Array.isArray(obj.requirements_created)
    ? obj.requirements_created.filter((x): x is string => typeof x === "string")
    : [];
  return { count, extractionMode, label, requirementsCreated };
}
