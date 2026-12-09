import { describe, expect, it } from "vitest";
import { parseCsv } from "../csv";

describe("parseCsv", () => {
  it("parses a header row plus data rows", () => {
    const rows = parseCsv("tag,signal_type,engineering_unit\nSAT-01,AI,°C\nSAT-02,AO,%\n");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ engineering_unit: "°C", signal_type: "AI", tag: "SAT-01" });
    expect(rows[1]?.tag).toBe("SAT-02");
  });

  it("handles quoted fields with embedded commas and doubled quotes", () => {
    const rows = parseCsv('tag,description\nT-1,"Supply air, ""main"" duct"\n');
    expect(rows[0]?.description).toBe('Supply air, "main" duct');
  });

  it("handles CRLF line endings and a UTF-8 BOM", () => {
    const rows = parseCsv("\uFEFFtag,signal_type\r\nT-1,AI\r\nT-2,DI\r\n");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.tag).toBe("T-1");
  });

  it("drops empty lines and returns [] for an empty file", () => {
    expect(parseCsv("tag,signal_type\n\n")).toEqual([]);
    expect(parseCsv("")).toEqual([]);
  });

  it("keeps missing trailing columns as empty strings", () => {
    const rows = parseCsv("tag,signal_type,engineering_unit\nT-1,AI\n");
    expect(rows[0]?.engineering_unit).toBe("");
  });
});
