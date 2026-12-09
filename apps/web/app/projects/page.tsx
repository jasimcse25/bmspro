import Link from "next/link";
import { DemoBanner } from "@/components/demo-banner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { demoProjects } from "@/lib/demo-data";

export default function ProjectsPage() {
  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Projects</h1>
      <p className="mt-1 text-sm text-slate-400">HVAC, BACnet and Modbus engineering projects.</p>
      <div className="mt-6"><DemoBanner context="All projects listed here are demo data" /></div>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {demoProjects.map((p) => (
          <Card key={p.id}>
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <CardTitle className="text-base">{p.name}</CardTitle>
                <Badge variant="secondary">{p.status}</Badge>
              </div>
              <CardDescription>{p.site}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p className="text-slate-400">Type: <span className="text-slate-200">{p.type}</span> · IO points: <span className="text-slate-200">{p.points}</span></p>
              <div>
                <div className="mb-1 flex justify-between text-xs text-slate-500"><span>Progress</span><span>{p.progress}%</span></div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full bg-sky-500" style={{ width: `${p.progress}%` }} /></div>
              </div>
              <Link className="inline-block font-medium text-sky-400 hover:underline" href={`/projects/${p.id}`}>Open project →</Link>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
