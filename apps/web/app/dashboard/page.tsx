"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { DemoBanner } from "@/components/demo-banner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { API_BASE_URL, getAiHealth, getHealth } from "@/lib/api";
import { demoOrganisations, demoProjects } from "@/lib/demo-data";
import { formatNumber } from "@/lib/utils";

export default function DashboardPage() {
  const health = useQuery({ queryFn: getHealth, queryKey: ["health"] });
  const aiHealth = useQuery({ queryFn: getAiHealth, queryKey: ["ai-health"] });
  const totalPoints = demoProjects.reduce((sum, p) => sum + p.points, 0);

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Dashboard</h1>
      <p className="mt-1 text-sm text-slate-400">Overview of your BMS engineering workspace.</p>
      <div className="mt-6">
        <DemoBanner context="All figures on this page are demo data" />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader><CardTitle className="text-sm font-medium text-slate-400">Organisations</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{demoOrganisations.length}</p><p className="text-xs text-slate-500">Demo organisations</p></CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm font-medium text-slate-400">Projects</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{demoProjects.length}</p><p className="text-xs text-slate-500">Demo projects</p></CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm font-medium text-slate-400">IO points</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{formatNumber(totalPoints)}</p><p className="text-xs text-slate-500">Across demo projects</p></CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm font-medium text-slate-400">API health</CardTitle></CardHeader><CardContent>
          {health.isPending ? <p className="text-sm text-slate-400">Checking {API_BASE_URL}…</p> : health.isError ? <Badge variant="warning">API not reachable (demo data shown)</Badge> : <Badge variant="success">{health.data.status}</Badge>}
          <p className="mt-2 text-xs text-slate-500">Live check only — dashboard figures remain demo data.</p>
        </CardContent></Card>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Demo projects</CardTitle><CardDescription>Fictional projects for UI preview.</CardDescription></CardHeader>
          <CardContent className="space-y-3">
            {demoProjects.map((p) => (
              <Link className="flex items-center justify-between rounded-md border border-slate-800 px-4 py-3 hover:bg-slate-800/50" href={`/projects/${p.id}`} key={p.id}>
                <span><span className="block font-medium">{p.name}</span><span className="text-xs text-slate-500">{p.site} · {p.points} points</span></span>
                <Badge variant="secondary">{p.status}</Badge>
              </Link>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>AI gateway</CardTitle><CardDescription>Live status from GET /api/v1/ai/health when the API is running.</CardDescription></CardHeader>
          <CardContent>
            {aiHealth.isPending ? <p className="text-sm text-slate-400">Checking…</p> : aiHealth.isError ? <p className="text-sm text-slate-400">AI gateway not reachable — providers shown as <strong>Not configured</strong> on the AI page. No fake calls are made.</p> : <p className="text-sm">Gateway status: <Badge variant="success">{aiHealth.data.status}</Badge></p>}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
