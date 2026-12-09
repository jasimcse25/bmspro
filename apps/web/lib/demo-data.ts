/**
 * DEMO DATA — clearly labelled, fictional, for UI development only.
 *
 * Nothing here is real customer, building or device data. The live API
 * (lib/api.ts) is the source of truth once the backend is connected;
 * these fixtures exist so pages can be built and reviewed before then.
 */

export const DEMO_LABEL = "DEMO DATA";

export type DemoOrganisation = {
  id: string;
  name: string;
  slug: string;
  plan: "SaaS" | "Enterprise Private Cloud";
  buildings: number;
};

export type DemoProject = {
  id: string;
  organisationId: string;
  name: string;
  type: "HVAC" | "BACnet" | "Modbus" | "Mixed";
  status: "Design" | "FAT" | "SAT" | "Live" | "Handover";
  site: string;
  points: number;
  progress: number;
};

export type DemoIoPoint = {
  id: string;
  projectId: string;
  name: string;
  pointType: "AI" | "DI" | "AO" | "DO";
  protocol: "BACnet" | "Modbus";
  address: string;
  unit: string | null;
  description: string;
};

export const demoOrganisations: DemoOrganisation[] = [
  { buildings: 4, id: "demo-org-1", name: "Demo Estates Ltd", plan: "SaaS", slug: "demo-estates" },
  { buildings: 12, id: "demo-org-2", name: "Demo Hospitals Group", plan: "Enterprise Private Cloud", slug: "demo-hospitals" },
];

export const demoProjects: DemoProject[] = [
  {
    id: "demo-proj-1",
    name: "Riverside Office — HVAC Controls",
    organisationId: "demo-org-1",
    points: 128,
    progress: 72,
    site: "Riverside Office, London",
    status: "SAT",
    type: "HVAC",
  },
  {
    id: "demo-proj-2",
    name: "North Wing — BACnet Integration",
    organisationId: "demo-org-2",
    points: 342,
    progress: 45,
    site: "North Wing Hospital, Manchester",
    status: "FAT",
    type: "BACnet",
  },
  {
    id: "demo-proj-3",
    name: "Plant Room — Modbus Energy Meters",
    organisationId: "demo-org-1",
    points: 86,
    progress: 18,
    site: "Riverside Office Plant Room",
    status: "Design",
    type: "Modbus",
  },
];

export const demoIoPoints: DemoIoPoint[] = [
  { address: "AI-01 / BACnet AV-101", description: "Supply air temperature sensor", id: "demo-io-1", name: "SAT-01 Supply Air Temp", pointType: "AI", projectId: "demo-proj-1", protocol: "BACnet", unit: "°C" },
  { address: "AI-02 / BACnet AV-102", description: "Return air temperature sensor", id: "demo-io-2", name: "RAT-01 Return Air Temp", pointType: "AI", projectId: "demo-proj-1", protocol: "BACnet", unit: "°C" },
  { address: "DI-01 / BACnet BI-201", description: "AHU fan running status", id: "demo-io-3", name: "AHU-01 Fan Status", pointType: "DI", projectId: "demo-proj-1", protocol: "BACnet", unit: null },
  { address: "AO-01 / BACnet AO-301", description: "Chilled water valve command", id: "demo-io-4", name: "CHW Valve Command", pointType: "AO", projectId: "demo-proj-1", protocol: "BACnet", unit: "%" },
  { address: "DO-01 / BACnet BO-401", description: "AHU start/stop command", id: "demo-io-5", name: "AHU-01 Start/Stop", pointType: "DO", projectId: "demo-proj-1", protocol: "BACnet", unit: null },
  { address: "40001 / Modbus holding", description: "Main incomer energy meter", id: "demo-io-6", name: "EM-01 Total Energy", pointType: "AI", projectId: "demo-proj-3", protocol: "Modbus", unit: "kWh" },
  { address: "40002 / Modbus holding", description: "Chiller power demand", id: "demo-io-7", name: "CH-01 Power", pointType: "AI", projectId: "demo-proj-3", protocol: "Modbus", unit: "kW" },
  { address: "00001 / Modbus coil", description: "Chiller enable command", id: "demo-io-8", name: "CH-01 Enable", pointType: "DO", projectId: "demo-proj-2", protocol: "Modbus", unit: null },
  { address: "AI-03 / BACnet AV-103", description: "Ward temperature sensor", id: "demo-io-9", name: "WARD-02 Temp", pointType: "AI", projectId: "demo-proj-2", protocol: "BACnet", unit: "°C" },
  { address: "DI-02 / BACnet BI-202", description: "Fire alarm interface status", id: "demo-io-10", name: "FA-01 Alarm Status", pointType: "DI", projectId: "demo-proj-2", protocol: "BACnet", unit: null },
];

export function getDemoProject(id: string): DemoProject | undefined {
  return demoProjects.find((p) => p.id === id);
}

export function getDemoIoPointsForProject(projectId: string): DemoIoPoint[] {
  return demoIoPoints.filter((p) => p.projectId === projectId);
}

export function countDemoPointsByType(projectId: string): Record<DemoIoPoint["pointType"], number> {
  const counts: Record<DemoIoPoint["pointType"], number> = { AI: 0, AO: 0, DI: 0, DO: 0 };
  for (const point of getDemoIoPointsForProject(projectId)) counts[point.pointType] += 1;
  return counts;
}
