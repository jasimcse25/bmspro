import { DemoBanner } from "@/components/demo-banner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const DOCS = [
  { kind: "SDS", name: "System Description — Riverside Office HVAC", project: "Riverside Office — HVAC Controls", status: "Draft" },
  { kind: "SOO", name: "Sequence of Operation — AHU-01", project: "Riverside Office — HVAC Controls", status: "Draft" },
  { kind: "FAT", name: "FAT Checklist — North Wing BACnet", project: "North Wing — BACnet Integration", status: "In review" },
  { kind: "SAT", name: "SAT Checklist — Riverside Office", project: "Riverside Office — HVAC Controls", status: "Not started" },
  { kind: "IO list", name: "IO List v3 — Plant Room Modbus", project: "Plant Room — Modbus Energy Meters", status: "Draft" },
];

export default function DocumentsPage() {
  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Documents</h1>
      <p className="mt-1 text-sm text-slate-400">SDS, SOO, FAT and SAT documents generated from project data.</p>
      <div className="mt-6"><DemoBanner context="All documents listed here are demo data" /></div>
      <div className="space-y-4">
        {DOCS.map((d) => (
          <Card key={d.name}>
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-base">{d.name}</CardTitle>
                  <CardDescription>{d.project}</CardDescription>
                </div>
                <Badge variant="secondary">{d.status}</Badge>
              </div>
            </CardHeader>
            <CardContent className="text-sm text-slate-400">
              Type: <span className="text-slate-200">{d.kind}</span> · Document generation from live project data is not yet connected — this is a demo listing.
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
