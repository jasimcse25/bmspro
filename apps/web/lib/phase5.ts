/**
 * Phase 5 helpers (pure, unit-tested): Siemens/Desigo offline CSV,
 * graphic element definitions, trend series parsing/analysis display,
 * alarm state rules, QA/QC status workflow, handover readiness and
 * manifest helpers. No API calls here — see lib/api.ts.
 *
 * Contract notes (API_SPECIFICATION.md §§22–28, DATABASE_SCHEMA.md
 * §§9.4–9.5, 10–11): Siemens/Desigo are OFFLINE workspaces — no live
 * Siemens ABT Site / Desigo CC connection exists or is claimed. All
 * route shapes and response fields below were verified against the
 * Phase 5 backend code in apps/api (read-only) while it landed — see
 * IMPLEMENTATION_STATUS.md for the corrections this produced
 * (flat item routes, workspace import shape, real alarm-history and
 * handover-manifest endpoints, inline handover readiness).
 */
import { parseCsv } from "./csv";
import { downloadTextFile } from "./phase4";

// ------------------------------------------------- Siemens / Desigo items
/** Item types the backend allows (app/models/siemens.py — no "other"). */
export const SIEMENS_ITEM_TYPES = ["datapoint", "program", "device", "note"] as const;
export const DESIGO_ITEM_TYPES = ["datapoint", "graphic", "trend", "alarm", "note"] as const;

/** CSV columns for the workspace import (backend import contract). */
export const WORKSPACE_CSV_COLUMNS = [
  "reference",
  "title",
  "item_type",
  "io_point_tag",
  "equipment_tag",
  "source",
] as const;

/** Client-side CSV template (header + example row) for a workspace. */
export function workspaceCsvTemplate(kind: "siemens" | "desigo"): string {
  const example =
    kind === "siemens"
      ? "SIEM-001,AHU-01 supply air datapoint,datapoint,AHU-01-SAT,AHU-01,manual"
      : "DES-001,AHU-01 supply air datapoint,datapoint,AHU-01-SAT,AHU-01,manual";
  return [WORKSPACE_CSV_COLUMNS.join(","), example].join("\n") + "\n";
}

/**
 * Parse a workspace CSV file's text into rows (via lib/csv.ts).
 * `rows` keep the CSV header keys as-is; the backend resolves
 * `io_point_tag` / `equipment_tag` to ids within the project.
 */
export function workspaceCsvRows(text: string): Record<string, string>[] {
  return parseCsv(text);
}

/** Download helper re-exported for the workspace pages. */
export { downloadTextFile };

// ------------------------------------------------------------ graphics
export type GraphicElementInput = {
  element_id: string;
  io_point_id?: string;
  label?: string;
  x?: number;
  y?: number;
};

/** Parse the graphic definition JSON textarea: `{ok, value}` or `{ok:false, error}`. */
export function parseGraphicDefinitionJson(text: string): {
  error?: string;
  ok: boolean;
  value?: { elements: GraphicElementInput[] };
} {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: { elements: [] } };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: "Definition must be a JSON object (e.g. {\"elements\": [...]}).", ok: false };
    }
    const def = parsed as Record<string, unknown>;
    if (def.elements !== undefined && !Array.isArray(def.elements)) {
      return { error: "Definition.elements must be an array.", ok: false };
    }
    const elements = (Array.isArray(def.elements) ? def.elements : []) as unknown[];
    for (const el of elements) {
      if (el === null || typeof el !== "object" || Array.isArray(el)) {
        return { error: "Each element must be an object with element_id, label, x, y and io_point_id.", ok: false };
      }
      const e = el as Record<string, unknown>;
      if (typeof e.element_id !== "string" || e.element_id.trim() === "") {
        return { error: "Each element needs a non-empty element_id.", ok: false };
      }
      if (e.x !== undefined && typeof e.x !== "number") return { error: "Element x must be a number.", ok: false };
      if (e.y !== undefined && typeof e.y !== "number") return { error: "Element y must be a number.", ok: false };
    }
    return { ok: true, value: { elements: elements as GraphicElementInput[] } };
  } catch (cause) {
    return { error: `Invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`, ok: false };
  }
}

/** Extract the elements array from a stored graphic definition (tolerant of shapes). */
export function graphicElements(definition: unknown): GraphicElementInput[] {
  if (definition === null || typeof definition !== "object" || Array.isArray(definition)) return [];
  const def = definition as Record<string, unknown>;
  if (!Array.isArray(def.elements)) return [];
  return (def.elements as unknown[]).filter(
    (el): el is GraphicElementInput =>
      el !== null && typeof el === "object" && typeof (el as Record<string, unknown>).element_id === "string",
  );
}

export const GRAPHIC_TYPES = ["floor_plan", "system_schematic", "dashboard", "other"] as const;
export const GRAPHIC_STATUSES = ["draft", "in_review", "approved", "superseded", "archived"] as const;

// --------------------------------------------------------------- alarms
export const ALARM_SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export const ALARM_STATES = ["active", "acknowledged", "resolved", "suppressed"] as const;

/** Acknowledge is legal only from `active` (API §24). */
export function canAcknowledgeAlarm(state: string): boolean {
  return state === "active";
}

/** Resolve is legal from `active` or `acknowledged` (API §24). */
export function canResolveAlarm(state: string): boolean {
  return state === "active" || state === "acknowledged";
}

/** Severity ordering for client-side sorting (worst first). */
export const ALARM_SEVERITY_RANK: Record<string, number> = {
  critical: 0,
  high: 1,
  info: 4,
  low: 3,
  medium: 2,
};

export function compareAlarmSeverity(a: string, b: string): number {
  return (ALARM_SEVERITY_RANK[a] ?? 99) - (ALARM_SEVERITY_RANK[b] ?? 99);
}

// --------------------------------------------------------------- trends
export type TrendSampleInput = { quality?: string; sampled_at: string; value: number | null };

/**
 * Parse a trend-series CSV file's text (`sampled_at,value,quality`) into
 * sample rows. Returns `{samples, errors}` — errors are per-row strings
 * with the 1-based CSV line (header is line 1), matching the backend's
 * per-row error shape.
 */
export function parseTrendSeriesCsv(text: string): {
  errors: { errors: string[]; row: number }[];
  samples: TrendSampleInput[];
} {
  const rows = parseCsv(text);
  const samples: TrendSampleInput[] = [];
  const errors: { errors: string[]; row: number }[] = [];
  rows.forEach((row, idx) => {
    const line = idx + 2;
    const issues: string[] = [];
    const sampledAt = (row.sampled_at ?? "").trim();
    const valueRaw = (row.value ?? "").trim();
    if (!sampledAt) issues.push("sampled_at is required");
    else if (Number.isNaN(Date.parse(sampledAt))) issues.push(`sampled_at '${sampledAt}' is not a valid date/time`);
    let value: number | null = null;
    if (valueRaw === "") {
      value = null;
    } else {
      const n = Number(valueRaw);
      if (!Number.isFinite(n)) issues.push(`value '${valueRaw}' is not a number`);
      else value = n;
    }
    if (issues.length > 0) {
      errors.push({ errors: issues, row: line });
      return;
    }
    samples.push({
      quality: (row.quality ?? "").trim() || undefined,
      sampled_at: sampledAt,
      value,
    });
  });
  return { errors, samples };
}

/** Parse the bulk-JSON samples textarea: `{ok, samples}` or `{ok:false, error}`. */
export function parseTrendSamplesJson(text: string): {
  error?: string;
  ok: boolean;
  samples?: TrendSampleInput[];
} {
  const trimmed = text.trim();
  if (!trimmed) return { error: "Paste at least one sample.", ok: false };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed !== null && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).samples)
        ? ((parsed as Record<string, unknown>).samples as unknown[])
        : null;
    if (list === null) {
      return { error: "Samples must be a JSON array, or an object with a \"samples\" array.", ok: false };
    }
    const samples: TrendSampleInput[] = [];
    for (const item of list) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        return { error: "Each sample must be an object with sampled_at and value.", ok: false };
      }
      const s = item as Record<string, unknown>;
      if (typeof s.sampled_at !== "string" || s.sampled_at.trim() === "") {
        return { error: "Each sample needs a sampled_at timestamp.", ok: false };
      }
      if (s.value !== null && typeof s.value !== "number") {
        return { error: "Each sample value must be a number or null.", ok: false };
      }
      samples.push({
        quality: typeof s.quality === "string" ? s.quality : undefined,
        sampled_at: s.sampled_at,
        value: (s.value ?? null) as number | null,
      });
    }
    return { ok: true, samples };
  } catch (cause) {
    return { error: `Invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`, ok: false };
  }
}

/** Client-side CSV template for trend-series ingest. */
export function trendSeriesCsvTemplate(): string {
  return ["sampled_at,value,quality", "2026-12-09T09:00:00Z,21.5,good", "2026-12-09T09:05:00Z,21.7,good"].join("\n") + "\n";
}

/** One anomaly flag as the backend returns it (string or object with reason). */
export function formatAnomalyFlag(flag: unknown): string {
  if (typeof flag === "string") return flag;
  if (flag !== null && typeof flag === "object") {
    const f = flag as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof f.sampled_at === "string") parts.push(f.sampled_at);
    if (typeof f.reason === "string") parts.push(f.reason);
    if (typeof f.message === "string") parts.push(f.message);
    if (typeof f.value === "number") parts.push(`value ${f.value}`);
    if (typeof f.type === "string") parts.push(f.type);
    if (parts.length > 0) return parts.join(" — ");
  }
  return JSON.stringify(flag);
}

/** One gap entry as the backend returns it (string or object). */
export function formatTrendGap(gap: unknown): string {
  if (typeof gap === "string") return gap;
  if (gap !== null && typeof gap === "object") {
    const g = gap as Record<string, unknown>;
    const from = typeof g.from === "string" ? g.from : typeof g.start === "string" ? g.start : null;
    const to = typeof g.to === "string" ? g.to : typeof g.end === "string" ? g.end : null;
    if (from && to) return `${from} → ${to}`;
    if (typeof g.duration_seconds === "number") return `gap of ${g.duration_seconds}s`;
  }
  return JSON.stringify(gap);
}

// ---------------------------------------------------------------- QA/QC
export const QA_SEVERITIES = ["critical", "major", "minor", "observation"] as const;
export const QA_STATUSES = ["open", "in_progress", "resolved", "verified", "closed", "rejected"] as const;
export const QA_CATEGORIES = ["installation", "wiring", "labelling", "documentation", "other"] as const;

/**
 * Legal QA/QC status transitions (app/models/qa_qc.py
 * QA_QC_TRANSITIONS, API §26): open → in_progress → resolved →
 * verified → closed, plus rejected from open/in_progress, and reopen
 * moves resolved → in_progress and verified → resolved. Anything else
 * is illegal and the backend returns 422.
 */
export const QA_NEXT_STATUSES: Record<string, string[]> = {
  closed: [],
  in_progress: ["resolved", "rejected"],
  open: ["in_progress", "rejected"],
  rejected: [],
  resolved: ["verified", "in_progress"],
  verified: ["closed", "resolved"],
};

export function qaNextStatuses(status: string): string[] {
  return QA_NEXT_STATUSES[status] ?? [];
}

export function isLegalQaTransition(from: string, to: string): boolean {
  return qaNextStatuses(from).includes(to);
}

/** Severity ordering for client-side sorting (worst first). */
export const QA_SEVERITY_RANK: Record<string, number> = {
  critical: 0,
  major: 1,
  minor: 2,
  observation: 3,
};

export function compareQaSeverity(a: string, b: string): number {
  return (QA_SEVERITY_RANK[a] ?? 99) - (QA_SEVERITY_RANK[b] ?? 99);
}

// ------------------------------------------------------------- handover
export const HANDOVER_STATUSES = ["draft", "in_review", "ready", "signed_off", "rejected"] as const;

export type HandoverChecklistItemInput = {
  done: boolean;
  done_at?: string | null;
  done_by?: string | null;
  item: string;
};

/** Parse the checklist editor text (one item per line, "[x] " = done). */
export function parseChecklistText(text: string): HandoverChecklistItemInput[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const done = /^\[x\]\s*/i.test(line);
      const item = line.replace(/^\[[ x]\]\s*/i, "");
      return { done, item };
    });
}

/** Render checklist items back into the editor text format. */
export function checklistToText(items: HandoverChecklistItemInput[]): string {
  return items.map((it) => `${it.done ? "[x] " : "[ ] "}${it.item}`).join("\n");
}

/** One missing-readiness entry as the backend returns it (a plain string). */
export function formatMissingItem(entry: unknown): string {
  if (typeof entry === "string") return entry;
  if (entry !== null && typeof entry === "object") {
    const e = entry as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof e.item === "string") parts.push(e.item);
    if (typeof e.message === "string") parts.push(e.message);
    if (typeof e.reason === "string") parts.push(e.reason);
    if (parts.length > 0) return parts.join(" — ");
  }
  return JSON.stringify(entry);
}
