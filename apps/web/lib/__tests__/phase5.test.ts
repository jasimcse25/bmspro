import { describe, expect, it } from "vitest";
import {
  AlarmSchema,
  GraphicSchema,
  HandoverPackageSchema,
  HandoverReadinessSchema,
  QaCommentSchema,
  QaIssueSchema,
  TrendAnalyseResponseSchema,
  TrendAnalysisResultSchema,
  TrendIngestResultSchema,
  TrendSampleSchema,
  TrendSchema,
  WorkspaceImportSummarySchema,
  WorkspaceItemSchema,
  cursorPageSchema,
  pageSchema,
} from "../api";
import {
  canAcknowledgeAlarm,
  canResolveAlarm,
  checklistToText,
  formatAnomalyFlag,
  formatMissingItem,
  formatTrendGap,
  graphicElements,
  isLegalQaTransition,
  parseChecklistText,
  parseGraphicDefinitionJson,
  parseTrendSamplesJson,
  parseTrendSeriesCsv,
  qaNextStatuses,
  trendSeriesCsvTemplate,
  workspaceCsvRows,
  workspaceCsvTemplate,
} from "../phase5";

describe("Phase 5 API schemas (backend shapes)", () => {
  it("parses a Siemens workspace item inside the pagination envelope", () => {
    const parsed = pageSchema(WorkspaceItemSchema).safeParse({
      items: [
        {
          created_at: "2026-12-09T08:00:00Z",
          created_by: "user-1",
          equipment_id: null,
          id: "ws-1",
          io_point_id: "io-1",
          item_type: "datapoint",
          organisation_id: "org-1",
          payload: { unit: "°C" },
          project_id: "proj-1",
          reference: "SIEM-001",
          source: "manual",
          title: "AHU-01 supply air datapoint",
          updated_at: "2026-12-09T08:00:00Z",
        },
      ],
      page: 1,
      page_size: 20,
      total_items: 1,
      total_pages: 1,
    });
    expect(parsed.success).toBe(true);
  });

  it("parses a graphic with a definition of mapped elements", () => {
    const parsed = GraphicSchema.safeParse({
      created_at: "2026-12-09T08:00:00Z",
      definition: {
        elements: [
          { element_id: "sat-1", io_point_id: "io-1", label: "Supply air temp", x: 120, y: 80 },
          { element_id: "fan-1", io_point_id: null, label: "Supply fan", x: 240, y: 80 },
        ],
      },
      graphic_type: "system_schematic",
      id: "gfx-1",
      name: "AHU-01 schematic",
      organisation_id: "org-1",
      project_id: "proj-1",
      status: "draft",
      system_id: null,
      updated_at: "2026-12-09T08:00:00Z",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(graphicElements(parsed.data.definition)).toHaveLength(2);
    }
  });

  it("parses an alarm with acknowledged/resolved timestamps", () => {
    const parsed = AlarmSchema.safeParse({
      acknowledged_at: "2026-12-09T09:00:00Z",
      acknowledged_by: "user-1",
      condition: "value > threshold",
      created_at: "2026-12-09T08:00:00Z",
      created_by: "user-1",
      equipment_id: null,
      id: "alarm-1",
      io_point_id: "io-1",
      name: "High supply air temp",
      organisation_id: "org-1",
      project_id: "proj-1",
      resolved_at: null,
      severity: "high",
      state: "acknowledged",
      threshold_value: 28.5,
      updated_at: "2026-12-09T09:00:00Z",
    });
    expect(parsed.success).toBe(true);
  });

  it("parses a trend with an analysis_result (min/max/mean, gaps, anomalies)", () => {
    const parsed = TrendSchema.safeParse({
      analysis_result: {
        anomalies: [{ sampled_at: "2026-12-09T09:35:00Z", type: "spike", value: 42.1 }],
        count: 12,
        gaps: [{ from: "2026-12-09T09:10:00Z", to: "2026-12-09T09:20:00Z" }],
        max: 42.1,
        mean: 22.4,
        min: 21.5,
      },
      created_at: "2026-12-09T08:00:00Z",
      id: "trend-1",
      interval_seconds: 300,
      io_point_id: "io-1",
      name: "Supply air temp trend",
      organisation_id: "org-1",
      project_id: "proj-1",
      unit: "°C",
      updated_at: "2026-12-09T08:00:00Z",
    });
    expect(parsed.success).toBe(true);
    expect(TrendAnalysisResultSchema.safeParse({ count: 3, max: 2, mean: 1.5, min: 1 }).success).toBe(true);
    expect(TrendAnalysisResultSchema.safeParse({}).success).toBe(true);
  });

  it("parses trend series samples via the cursor page (no total fields)", () => {
    const parsed = cursorPageSchema(TrendSampleSchema).safeParse({
      items: [
        { quality: "good", sampled_at: "2026-12-09T09:00:00Z", value: 21.5 },
        { quality: null, sampled_at: "2026-12-09T09:05:00Z", value: null },
      ],
      next_cursor: "opaque-1",
    });
    expect(parsed.success).toBe(true);
    const noCursor = cursorPageSchema(TrendSampleSchema).safeParse({
      items: [],
      next_cursor: null,
    });
    expect(noCursor.success).toBe(true);
  });

  it("parses a QA/QC issue and a comment in the envelope", () => {
    const issue = QaIssueSchema.safeParse({
      assigned_to: "user-2",
      category: "wiring",
      created_at: "2026-12-09T08:00:00Z",
      description: "Sensor wired to the wrong terminal.",
      due_at: "2026-12-12T00:00:00Z",
      id: "qa-1",
      organisation_id: "org-1",
      project_id: "proj-1",
      reference: "QC-001",
      related_equipment_id: null,
      related_io_point_id: "io-1",
      related_test_case_id: null,
      resolved_at: null,
      severity: "major",
      status: "open",
      title: "Wrong sensor wiring",
      updated_at: "2026-12-09T08:00:00Z",
      verified_at: null,
    });
    expect(issue.success).toBe(true);
    const comments = pageSchema(QaCommentSchema).safeParse({
      items: [
        {
          author_id: "user-2",
          created_at: "2026-12-09T10:00:00Z",
          created_by: "user-2",
          id: "c-1",
          issue_id: "qa-1",
          text: "Rewired and re-tested.",
        },
      ],
      page: 1,
      page_size: 20,
      total_items: 1,
      total_pages: 1,
    });
    expect(comments.success).toBe(true);
  });

  it("parses a handover package and its readiness shape", () => {
    const pkg = HandoverPackageSchema.safeParse({
      checklist: [
        { done: true, done_at: null, done_by: null, item: "As-built drawings" },
        { done: false, done_at: null, done_by: null, item: "O&M manuals" },
      ],
      created_at: "2026-12-09T08:00:00Z",
      document_ids: ["doc-1"],
      id: "ho-1",
      name: "Handover pack 1",
      notes: null,
      organisation_id: "org-1",
      project_id: "proj-1",
      readiness: { missing: ["O&M manuals"], ready: false },
      signed_off_at: null,
      signed_off_by: null,
      status: "draft",
      updated_at: "2026-12-09T08:00:00Z",
    });
    expect(pkg.success).toBe(true);
    expect(HandoverReadinessSchema.safeParse({ missing: ["O&M manuals"], ready: false }).success).toBe(true);
    expect(HandoverReadinessSchema.safeParse({ missing: [], ready: true }).success).toBe(true);
    expect(HandoverReadinessSchema.safeParse({ ready: true }).success).toBe(true);
  });

  it("workspace import summary is {created, skipped, errors} — not the IO import shape", () => {
    const parsed = WorkspaceImportSummarySchema.safeParse({
      created: 1,
      errors: [{ errors: ["reference is required"], row: 3 }],
      skipped: 0,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.errors[0]?.row).toBe(3);
    // The IO import's {imported, updated, failed} fields are NOT part of this shape
    // (unknown keys are stripped by the schema, not errors).
    expect(
      WorkspaceImportSummarySchema.safeParse({
        created: 1,
        errors: [],
        failed: 1,
        imported: 1,
        skipped: 0,
        updated: 0,
      }).success,
    ).toBe(true);
    expect(WorkspaceImportSummarySchema.safeParse({ created: 1, skipped: 0 }).success).toBe(false);
  });

  it("analyse returns the analysis directly (not wrapped in analysis_result)", () => {
    const parsed = TrendAnalyseResponseSchema.safeParse({
      anomalies: [{ reason: "spike", sampled_at: "2026-12-09T09:35:00Z", value: 42.1 }],
      bad_quality_count: 0,
      count: 3,
      gaps: [{ from: "2026-12-09T09:10:00Z", gap_seconds: 600, to: "2026-12-09T09:20:00Z" }],
      max: 22.1,
      mean: 21.6,
      min: 21.5,
      stddev: 0.3,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.count).toBe(3);
    expect(parsed.data?.stddev).toBe(0.3);
    expect(formatAnomalyFlag(parsed.data?.anomalies?.[0])).toContain("spike");
  });

  it("trend ingest result is lenient about which count field the backend returns", () => {
    expect(TrendIngestResultSchema.safeParse({ created: 3 }).success).toBe(true);
    expect(TrendIngestResultSchema.safeParse({ ingested: 3, skipped: 1 }).success).toBe(true);
    expect(TrendIngestResultSchema.safeParse({}).success).toBe(true);
  });
});

describe("workspace CSV templates", () => {
  it("Siemens template has the backend import columns", () => {
    const [header, example] = workspaceCsvTemplate("siemens").trim().split("\n");
    expect(header).toBe("reference,title,item_type,io_point_tag,equipment_tag,source");
    expect(example).toContain("SIEM-001");
  });

  it("Desigo template has the same columns with a Desigo example", () => {
    const [header, example] = workspaceCsvTemplate("desigo").trim().split("\n");
    expect(header).toBe("reference,title,item_type,io_point_tag,equipment_tag,source");
    expect(example).toContain("DES-001");
  });

  it("workspaceCsvRows parses tag columns for backend resolution", () => {
    const rows = workspaceCsvRows(
      "reference,title,item_type,io_point_tag,equipment_tag,source\nSIEM-001,Supply air,datapoint,AHU-01-SAT,AHU-01,manual\n",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ io_point_tag: "AHU-01-SAT", reference: "SIEM-001" });
  });
});

describe("graphic definition parsing", () => {
  it("accepts an empty textarea as an empty elements list", () => {
    expect(parseGraphicDefinitionJson("  ")).toEqual({ ok: true, value: { elements: [] } });
  });

  it("parses elements with positions and IO bindings", () => {
    const parsed = parseGraphicDefinitionJson(
      '{"elements": [{"element_id": "sat-1", "label": "SAT", "x": 120, "y": 80, "io_point_id": "io-1"}]}',
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.value?.elements).toHaveLength(1);
  });

  it("rejects invalid JSON, non-object definitions and elements without an id", () => {
    expect(parseGraphicDefinitionJson("{nope").ok).toBe(false);
    expect(parseGraphicDefinitionJson("[1, 2]").ok).toBe(false);
    expect(parseGraphicDefinitionJson('{"elements": "nope"}').ok).toBe(false);
    expect(parseGraphicDefinitionJson('{"elements": [{"label": "no id"}]}').ok).toBe(false);
  });

  it("graphicElements tolerates non-object definitions", () => {
    expect(graphicElements(null)).toEqual([]);
    expect(graphicElements({})).toEqual([]);
    expect(graphicElements({ elements: [{ element_id: "a" }, { label: "no id" }] })).toHaveLength(1);
  });
});

describe("alarm state rules", () => {
  it("acknowledge is legal only from active", () => {
    expect(canAcknowledgeAlarm("active")).toBe(true);
    expect(canAcknowledgeAlarm("acknowledged")).toBe(false);
    expect(canAcknowledgeAlarm("resolved")).toBe(false);
    expect(canAcknowledgeAlarm("suppressed")).toBe(false);
  });

  it("resolve is legal from active or acknowledged only", () => {
    expect(canResolveAlarm("active")).toBe(true);
    expect(canResolveAlarm("acknowledged")).toBe(true);
    expect(canResolveAlarm("resolved")).toBe(false);
    expect(canResolveAlarm("suppressed")).toBe(false);
  });
});

describe("trend series parsing", () => {
  it("CSV template has sampled_at,value,quality columns", () => {
    const [header] = trendSeriesCsvTemplate().trim().split("\n");
    expect(header).toBe("sampled_at,value,quality");
  });

  it("parses valid CSV rows and flags bad rows with 1-based lines", () => {
    const { errors, samples } = parseTrendSeriesCsv(
      "sampled_at,value,quality\n2026-12-09T09:00:00Z,21.5,good\nnot-a-date,22,good\n2026-12-09T09:10:00Z,abc,good\n",
    );
    expect(samples).toHaveLength(1);
    expect(samples[0]).toEqual({ quality: "good", sampled_at: "2026-12-09T09:00:00Z", value: 21.5 });
    expect(errors).toHaveLength(2);
    expect(errors[0]?.row).toBe(3);
    expect(errors[1]?.row).toBe(4);
  });

  it("parses bulk JSON samples (array or {samples}) and rejects bad shapes", () => {
    const ok = parseTrendSamplesJson('[{"sampled_at": "2026-12-09T09:00:00Z", "value": 21.5}]');
    expect(ok.ok).toBe(true);
    expect(ok.samples).toHaveLength(1);
    const wrapped = parseTrendSamplesJson('{"samples": [{"sampled_at": "2026-12-09T09:00:00Z", "value": null}]}');
    expect(wrapped.ok).toBe(true);
    expect(wrapped.samples?.[0]?.value).toBeNull();
    expect(parseTrendSamplesJson("").ok).toBe(false);
    expect(parseTrendSamplesJson('{"nope": true}').ok).toBe(false);
    expect(parseTrendSamplesJson('[{"value": 1}]').ok).toBe(false);
  });

  it("formats anomaly flags and gaps without inventing content", () => {
    expect(formatAnomalyFlag("spike at 09:35")).toBe("spike at 09:35");
    expect(formatAnomalyFlag({ sampled_at: "2026-12-09T09:35:00Z", type: "spike", value: 42.1 })).toContain("spike");
    expect(formatTrendGap({ from: "2026-12-09T09:10:00Z", to: "2026-12-09T09:20:00Z" })).toBe(
      "2026-12-09T09:10:00Z → 2026-12-09T09:20:00Z",
    );
  });
});

describe("QA/QC status workflow", () => {
  it("follows open → in_progress → resolved → verified → closed, with reopen moves", () => {
    expect(qaNextStatuses("open")).toEqual(["in_progress", "rejected"]);
    expect(qaNextStatuses("in_progress")).toEqual(["resolved", "rejected"]);
    expect(qaNextStatuses("resolved")).toEqual(["verified", "in_progress"]);
    expect(qaNextStatuses("verified")).toEqual(["closed", "resolved"]);
    expect(qaNextStatuses("closed")).toEqual([]);
    expect(qaNextStatuses("rejected")).toEqual([]);
  });

  it("isLegalQaTransition allows the reopen moves but rejects skips", () => {
    expect(isLegalQaTransition("open", "in_progress")).toBe(true);
    expect(isLegalQaTransition("open", "resolved")).toBe(false);
    // Reopen moves (backend QA_QC_TRANSITIONS): resolved → in_progress, verified → resolved.
    expect(isLegalQaTransition("resolved", "in_progress")).toBe(true);
    expect(isLegalQaTransition("verified", "resolved")).toBe(true);
    expect(isLegalQaTransition("resolved", "closed")).toBe(false);
    expect(isLegalQaTransition("closed", "open")).toBe(false);
  });
});

describe("handover helpers", () => {
  it("parses and renders checklist text with done toggles", () => {
    const items = parseChecklistText("[x] As-built drawings\n[ ] O&M manuals\nSnag list");
    expect(items).toEqual([
      { done: true, item: "As-built drawings" },
      { done: false, item: "O&M manuals" },
      { done: false, item: "Snag list" },
    ]);
    expect(checklistToText(items)).toBe("[x] As-built drawings\n[ ] O&M manuals\n[ ] Snag list");
  });

  it("formats missing-readiness entries (string or object)", () => {
    expect(formatMissingItem("O&M manuals")).toBe("O&M manuals");
    expect(formatMissingItem({ item: "O&M manuals", reason: "not linked" })).toContain("O&M manuals");
  });
});
