import { describe, expect, it } from "vitest";
import {
  countDemoPointsByType,
  demoIoPoints,
  demoOrganisations,
  demoProjects,
  getDemoIoPointsForProject,
  getDemoProject,
} from "../demo-data";

describe("demo data", () => {
  it("has 2 demo organisations and 3 demo projects", () => {
    expect(demoOrganisations).toHaveLength(2);
    expect(demoProjects).toHaveLength(3);
  });

  it("covers HVAC, BACnet and Modbus projects", () => {
    const types = new Set(demoProjects.map((p) => p.type));
    expect(types.has("HVAC")).toBe(true);
    expect(types.has("BACnet")).toBe(true);
    expect(types.has("Modbus")).toBe(true);
  });

  it("covers AI, DI, AO and DO points across BACnet and Modbus", () => {
    const types = new Set(demoIoPoints.map((p) => p.pointType));
    expect(types).toEqual(new Set(["AI", "DI", "AO", "DO"]));
    expect(new Set(demoIoPoints.map((p) => p.protocol))).toEqual(new Set(["BACnet", "Modbus"]));
  });

  it("looks up a project and its IO points", () => {
    expect(getDemoProject("demo-proj-1")?.name).toContain("HVAC");
    expect(getDemoIoPointsForProject("demo-proj-1")).toHaveLength(5);
    expect(countDemoPointsByType("demo-proj-1")).toEqual({ AI: 2, AO: 1, DI: 1, DO: 1 });
  });
});
