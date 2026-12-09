/**
 * Phase 4 helpers (pure, unit-tested): HVAC template-apply payloads,
 * test-case step-results handling, and BACnet/Modbus offline CSV
 * parsing/validation display. No API calls here — see lib/api.ts.
 */
import { parseCsv } from "./csv";

/** Hot Loop Check types (Phase 4 revision; DATABASE_SCHEMA §7.3). */
export const HLC_CHECK_TYPES = ["full_loop", "input", "output", "interlock", "alarm", "other"] as const;
export const HLC_OUTCOMES = ["pass", "fail", "partial", "not_run"] as const;

/** Test-case types: FAT / SFAT (Site Factory Acceptance Test) / SAT. */
export const TEST_TYPE_LABELS: Record<string, string> = {
  fat: "FAT — Factory Acceptance Test",
  sat: "SAT — Site Acceptance Test",
  sfat: "SFAT — Site Factory Acceptance Test",
};

export const STEP_RESULT_VALUES = ["pass", "fail", "skip", "blocked"] as const;

// ------------------------------------------------------- HVAC template apply
export type TemplateApplyForm = {
  building_id?: string;
  name_prefix?: string;
  system_name?: string;
};

/**
 * Build the POST .../hvac-templates/{key}/apply body: trim values and
 * omit anything empty, so the backend's defaults apply.
 */
export function buildTemplateApplyPayload(form: TemplateApplyForm): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(form)) {
    const trimmed = (value ?? "").trim();
    if (trimmed) out[key] = trimmed;
  }
  return out;
}

/** Parse the HVAC settings JSON textarea: `{ok, value}` or `{ok:false, error}`. */
export function parseSettingsJson(
  text: string,
): { error?: string; ok: boolean; value?: Record<string, unknown> } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: {} };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: "Settings must be a JSON object (e.g. {\"setpoint_c\": 21}).", ok: false };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (cause) {
    return { error: `Invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`, ok: false };
  }
}

// ------------------------------------------------------------ step results
export type StepResultInput = { notes?: string; result: string; step: number | string };

/**
 * Build the execution `step_results` array from a test case's ordered
 * steps and the per-step results the user recorded (keyed by 1-based
 * step number). Only steps with a recorded result are included.
 */
export function buildStepResults(
  stepCount: number,
  results: Record<number, { notes?: string; result: string }>,
): StepResultInput[] {
  const out: StepResultInput[] = [];
  for (let n = 1; n <= stepCount; n += 1) {
    const r = results[n];
    if (!r || !r.result) continue;
    out.push({ notes: r.notes?.trim() ? r.notes.trim() : undefined, result: r.result, step: n });
  }
  return out;
}

/** True when every step of the case has a recorded result. */
export function stepResultsComplete(stepCount: number, results: Record<number, { result: string }>): boolean {
  if (stepCount === 0) return true;
  for (let n = 1; n <= stepCount; n += 1) {
    if (!results[n]?.result) return false;
  }
  return true;
}

/** Validate one step-result value against the contract allowlist. */
export function isValidStepResult(value: string): boolean {
  return (STEP_RESULT_VALUES as readonly string[]).includes(value);
}

// ------------------------------------------------- protocol CSV (offline)
/** BACnet object-type allowlist (API_SPECIFICATION §21.1). */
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
export const MODBUS_REGISTER_TYPES = ["coil", "discrete_input", "holding_register", "input_register"] as const;
export const MODBUS_DATA_TYPES = ["uint16", "int16", "uint32", "int32", "float32", "bool"] as const;

/** CSV columns mirror the backend (app/core/protocol_validation.py). */
export const BACNET_CSV_COLUMNS = [
  "io_point_id",
  "device_instance",
  "object_type",
  "object_instance",
  "object_name",
] as const;
export const MODBUS_CSV_COLUMNS = [
  "io_point_id",
  "device_address",
  "register_type",
  "register_address",
  "data_type",
] as const;

/** Client-side CSV template (header + example row) for each protocol. */
export function protocolCsvTemplate(kind: "bacnet" | "modbus"): string {
  if (kind === "bacnet") {
    return [
      "io_point_id,device_instance,object_type,object_instance,object_name",
      ",1,analog-input,1,AHU-01 Supply Air Temp",
    ].join("\n") + "\n";
  }
  return [
    "io_point_id,device_address,register_type,register_address,data_type",
    ",1,holding_register,40001,float32",
  ].join("\n") + "\n";
}

function isIntAtLeast(value: string, min: number): boolean {
  if (!/^-?\d+$/.test(value.trim())) return false;
  return Number(value) >= min;
}

function isIntInRange(value: string, min: number, max: number): boolean {
  if (!/^-?\d+$/.test(value.trim())) return false;
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max;
}

/**
 * Client-side validation of one parsed CSV row (same rules the backend
 * enforces, so bad rows are caught before upload). Returns issue
 * strings; an empty array means the row looks valid.
 */
export function validateProtocolCsvRow(
  kind: "bacnet" | "modbus",
  row: Record<string, string>,
): string[] {
  const issues: string[] = [];
  if (kind === "bacnet") {
    // Backend rules (app/core/protocol_validation.py): instances >= 0,
    // object_type in the allowlist. No upper bound is enforced.
    if (row.device_instance && !isIntAtLeast(row.device_instance, 0)) {
      issues.push("device_instance must be a non-negative integer");
    }
    if (row.object_type && !(BACNET_OBJECT_TYPES as readonly string[]).includes(row.object_type)) {
      issues.push(`object_type must be one of: ${BACNET_OBJECT_TYPES.join(", ")}`);
    }
    if (row.object_instance && !isIntAtLeast(row.object_instance, 0)) {
      issues.push("object_instance must be a non-negative integer");
    }
  } else {
    if (row.device_address && !isIntInRange(row.device_address, 0, 247)) {
      issues.push("device_address must be an integer between 0 and 247");
    }
    if (row.register_type && !(MODBUS_REGISTER_TYPES as readonly string[]).includes(row.register_type)) {
      issues.push(`register_type must be one of: ${MODBUS_REGISTER_TYPES.join(", ")}`);
    }
    if (row.register_address && !isIntAtLeast(row.register_address, 0)) {
      issues.push("register_address must be a non-negative integer");
    }
    if (row.data_type && !(MODBUS_DATA_TYPES as readonly string[]).includes(row.data_type)) {
      issues.push(`data_type must be one of: ${MODBUS_DATA_TYPES.join(", ")}`);
    }
  }
  return issues;
}

/**
 * Parse a protocol CSV file's text into rows (via lib/csv.ts) plus any
 * client-side per-row issues. `rows` keep the CSV header keys as-is;
 * `issues` are `{row, errors}` with `row` = 1-based CSV line (header is
 * line 1), matching the backend's per-row error shape.
 */
export function protocolCsvRows(
  kind: "bacnet" | "modbus",
  text: string,
): { issues: { errors: string[]; row: number }[]; rows: Record<string, string>[] } {
  const rows = parseCsv(text);
  const issues: { errors: string[]; row: number }[] = [];
  rows.forEach((row, idx) => {
    const errors = validateProtocolCsvRow(kind, row);
    if (errors.length > 0) issues.push({ errors, row: idx + 2 });
  });
  return { issues, rows };
}

/**
 * One-line display text for a protocol import error entry, which the
 * backend may return as a plain string or as `{row, message?, errors?[]}`.
 */
export function formatProtocolImportError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err !== null && typeof err === "object") {
    const e = err as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof e.row === "number") parts.push(`row ${e.row}`);
    if (typeof e.tag === "string" && e.tag) parts.push(e.tag);
    if (typeof e.message === "string" && e.message) parts.push(e.message);
    if (Array.isArray(e.errors)) {
      parts.push(...e.errors.filter((x): x is string => typeof x === "string"));
    }
    if (parts.length > 0) return parts.join(": ");
  }
  return JSON.stringify(err);
}

/** Download helper for client-generated files (CSV templates). */
export function downloadTextFile(filename: string, text: string, mime = "text/csv"): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
