import { describe, expect, it } from "vitest";
import { TestCaseSchema, TestExecutionSchema } from "../api";
import {
  buildStepResults,
  buildTemplateApplyPayload,
  formatProtocolImportError,
  isValidStepResult,
  parseSettingsJson,
  protocolCsvRows,
  protocolCsvTemplate,
  stepResultsComplete,
  validateProtocolCsvRow,
} from "../phase4";

describe("Phase 4 API schemas (backend shapes)", () => {
  it("parses an execution as the backend returns it (null notes, passed status)", () => {
    const parsed = TestExecutionSchema.safeParse({
      approved_at: null,
      approved_by: null,
      created_at: "2026-12-09T08:00:00Z",
      created_by: "user-1",
      evidence_storage_key: null,
      executed_at: "2026-12-09T08:00:00Z",
      executed_by: "user-1",
      id: "exec-1",
      result_notes: "All steps passed.",
      status: "passed",
      step_results: [
        { notes: null, result: "pass", step: 1 },
        { notes: "ok", result: "pass", step: 2 },
      ],
      test_case_id: "case-1",
      witnessed_at: null,
      witnessed_by: null,
    });
    expect(parsed.success).toBe(true);
  });

  it("parses a test case with a latest_execution summary", () => {
    const parsed = TestCaseSchema.safeParse({
      created_at: "2026-12-09T08:00:00Z",
      created_by: "user-1",
      description: null,
      expected_result: null,
      id: "case-1",
      io_point_ids: [],
      latest_execution: { executed_at: "2026-12-09T08:00:00Z", executed_by: "user-1", id: "exec-1", status: "passed" },
      organisation_id: "org-1",
      preconditions: null,
      project_id: "proj-1",
      reference: "FAT-001",
      requirement_ids: [],
      status: "draft",
      steps: [{ action: "Start the AHU", expected: "AHU runs", step: 1 }],
      test_type: "fat",
      title: "E2E AHU FAT",
      updated_at: "2026-12-09T08:00:00Z",
    });
    expect(parsed.success).toBe(true);
  });
});

describe("buildTemplateApplyPayload", () => {
  it("omits empty/blank fields so backend defaults apply", () => {
    expect(buildTemplateApplyPayload({ building_id: "  ", name_prefix: "AHU", system_name: "" })).toEqual({
      name_prefix: "AHU",
    });
  });

  it("trims values and returns {} for an empty form", () => {
    expect(buildTemplateApplyPayload({ name_prefix: "  E2E " })).toEqual({ name_prefix: "E2E" });
    expect(buildTemplateApplyPayload({})).toEqual({});
  });
});

describe("parseSettingsJson", () => {
  it("accepts an empty textarea as {}", () => {
    expect(parseSettingsJson("  ")).toEqual({ ok: true, value: {} });
  });

  it("parses a JSON object of settings", () => {
    expect(parseSettingsJson('{"setpoint_c": 21, "schedule": "08:00-18:00"}')).toEqual({
      ok: true,
      value: { schedule: "08:00-18:00", setpoint_c: 21 },
    });
  });

  it("rejects invalid JSON and non-object JSON", () => {
    expect(parseSettingsJson("{nope").ok).toBe(false);
    expect(parseSettingsJson("[1, 2]").ok).toBe(false);
    expect(parseSettingsJson('"text"').ok).toBe(false);
  });
});

describe("step results", () => {
  it("builds step_results from 1-based step numbers, skipping unrecorded steps", () => {
    const out = buildStepResults(3, {
      1: { notes: "  ok  ", result: "pass" },
      3: { result: "fail" },
    });
    expect(out).toEqual([
      { notes: "ok", result: "pass", step: 1 },
      { notes: undefined, result: "fail", step: 3 },
    ]);
  });

  it("stepResultsComplete is true only when every step has a result", () => {
    expect(stepResultsComplete(2, { 1: { result: "pass" }, 2: { result: "skip" } })).toBe(true);
    expect(stepResultsComplete(2, { 1: { result: "pass" } })).toBe(false);
    expect(stepResultsComplete(0, {})).toBe(true);
  });

  it("isValidStepResult accepts only the contract values", () => {
    for (const v of ["pass", "fail", "skip", "blocked"]) expect(isValidStepResult(v)).toBe(true);
    expect(isValidStepResult("passed")).toBe(false);
    expect(isValidStepResult("")).toBe(false);
  });
});

describe("protocol CSV templates and validation", () => {
  it("BACnet template has the backend's columns and an example row", () => {
    const t = protocolCsvTemplate("bacnet");
    const [header, example] = t.trim().split("\n");
    expect(header).toBe("io_point_id,device_instance,object_type,object_instance,object_name");
    expect(example).toContain("analog-input");
  });

  it("Modbus template has the backend's columns and an example row", () => {
    const t = protocolCsvTemplate("modbus");
    const [header, example] = t.trim().split("\n");
    expect(header).toBe("io_point_id,device_address,register_type,register_address,data_type");
    expect(example).toContain("holding_register");
  });

  it("flags a Modbus device_address outside 0–247 and a bad register_type", () => {
    expect(
      validateProtocolCsvRow("modbus", {
        data_type: "float32",
        device_address: "248",
        register_address: "40001",
        register_type: "holding_register",
      }),
    ).toContain("device_address must be an integer between 0 and 247");
    expect(
      validateProtocolCsvRow("modbus", {
        device_address: "1",
        register_address: "40001",
        register_type: "output_register",
      }),
    ).toContain("register_type must be one of: coil, discrete_input, holding_register, input_register");
  });

  it("flags a bad BACnet object_type and a negative object_instance", () => {
    expect(
      validateProtocolCsvRow("bacnet", { device_instance: "1", object_instance: "1", object_type: "temperature" }),
    ).toContain("object_type must be one of: analog-input, analog-output, analog-value, binary-input, binary-output, binary-value, multi-state-input, multi-state-output, other");
    expect(validateProtocolCsvRow("bacnet", { device_instance: "1", object_instance: "-1", object_type: "analog-input" })).toContain(
      "object_instance must be a non-negative integer",
    );
  });

  it("accepts a valid row with no issues", () => {
    expect(
      validateProtocolCsvRow("modbus", {
        data_type: "float32",
        device_address: "1",
        register_address: "40001",
        register_type: "holding_register",
      }),
    ).toEqual([]);
  });

  it("protocolCsvRows parses the file and reports per-row issues with 1-based lines", () => {
    const { issues, rows } = protocolCsvRows(
      "modbus",
      "io_point_id,device_address,register_type,register_address,data_type\n,1,holding_register,40001,float32\n,999,coil,1,bool\n",
    );
    expect(rows).toHaveLength(2);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.row).toBe(3);
    expect(issues[0]?.errors[0]).toContain("device_address");
  });
});

describe("formatProtocolImportError", () => {
  it("passes a plain string through", () => {
    expect(formatProtocolImportError("row 2: bad register")).toBe("row 2: bad register");
  });

  it("renders an object error as row + messages", () => {
    expect(formatProtocolImportError({ errors: ["invalid register_type"], row: 4, tag: "BAD" })).toBe(
      "row 4: BAD: invalid register_type",
    );
    expect(formatProtocolImportError({ message: "duplicate mapping", row: 2 })).toBe("row 2: duplicate mapping");
  });
});
