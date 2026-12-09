"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { DemoBanner } from "@/components/demo-banner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { API_BASE_URL, getAiHealth, getHealth, getIoPoints, getProjects, type Project } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { demoOrganisations, demoProjects, type DemoProject } from "@/lib/demo-data";
import { formatNumber } from "@/lib/utils";

/** Narrows the live/demo project union for rendering. */
function isLiveProject(p: Project | DemoProject): p is Project {
  return "organisation_id" in p;
}

/**
 * Dashboard (Phase 1): protected route. When signed in and the API is
 * reachable, counts come from the live API (projects + IO points in the
 * active organisation). When the API is unreachable, clearly-labelled
 * demo data is shown as a fallback — never presented as real.
 */
export default function DashboardPage() {
  const auth = useRequireAuth();
  const orgId = auth.activeOrganisation?.id;
  const health = useQuery({ queryFn: getHealth, queryKey: ["health"] });
  const aiHealth = useQuery({ queryFn: getAiHealth, queryKey: ["ai-health"] });
  const projectsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProjects(orgId),
    queryKey: ["projects", orgId],
  });
  const ioQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getIoPoints(orgId),
    queryKey: ["io-points", orgId],
  });

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  const live = projectsQuery.isSuccess && ioQuery.isSuccess;
  const projects = live ? projectsQuery.data : demoProjects;
  const totalPoints = live
    ? ioQuery.data.length
    : demoProjects.reduce((sum, p) => sum + p.points, 0);
  const orgCount = live ? auth.organisations.length : demoOrganisations.length;

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Dashboard</h1>
      <p className="mt-1 text-sm text-slate-400">
        Overview of {auth.activeOrganisation?.name ?? "your workspace"} — role: {auth.activeRole ?? "—"}.
      </p>
      {!live && (
        <div className="mt-6">
          <DemoBanner
            context={
              projectsQuery.isError || ioQuery.isError
                ? "The API could not be reached, so all figures on this page are demo data"
                : "Loading live data — demo data shown meanwhile"
            }
          />
        </div>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader><CardTitle className="text-sm font-medium text-slate-400">Organisations</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{orgCount}</p><p className="text-xs text-slate-500">{live ? "Your memberships" : "Demo organisations"}</p></CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm font-medium text-slate-400">Projects</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{projects.length}</p><p className="text-xs text-slate-500">{live ? "In the active organisation" : "Demo projects"}</p></CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm font-medium text-slate-400">IO points</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{formatNumber(totalPoints)}</p><p className="text-xs text-slate-500">{live ? "In the active organisation" : "Across demo projects"}</p></CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm font-medium text-slate-400">API health</CardTitle></CardHeader><CardContent>
          {health.isPending ? <p className="text-sm text-slate-400">Checking {API_BASE_URL}…</p> : health.isError ? <Badge variant="warning">API not reachable (demo data shown)</Badge> : <Badge variant="success">{health.data.status}</Badge>}
          <p className="mt-2 text-xs text-slate-500">Live check only.</p>
        </CardContent></Card>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>{live ? "Projects" : "Demo projects"}</CardTitle><CardDescription>{live ? "Live projects in the active organisation." : "Fictional projects for UI preview."}</CardDescription></CardHeader>
          <CardContent className="space-y-3">
            {projects.length === 0 && (
              <p className="text-sm text-slate-400">
                No projects yet in this organisation. Create one from the Projects page.
              </p>
            )}
            {projects.map((p) => (
              <Link className="flex items-center justify-between rounded-md border border-slate-800 px-4 py-3 hover:bg-slate-800/50" href={`/projects/${p.id}`} key={p.id}>
                <span><span className="block font-medium">{p.name}</span><span className="text-xs text-slate-500">{isLiveProject(p) ? (p.client_name ?? p.code ?? "No client set") : `${p.site} · ${p.points} points`}</span></span>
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
