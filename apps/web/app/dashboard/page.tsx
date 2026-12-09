"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, API_BASE_URL, getDashboardSummary, getHealth, getLegacyAiHealth, getProjects } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { formatNumber } from "@/lib/utils";

/**
 * Dashboard (Phase 2): protected route. All counts come from the real
 * `GET /api/v1/dashboard/summary` in the active organisation — no
 * invented counts and no demo fallback. If the summary cannot load, the
 * page says so honestly instead of showing demo figures. The only
 * metrics shown are the ones the API returns.
 */
export default function DashboardPage() {
  const auth = useRequireAuth();
  const orgId = auth.activeOrganisation?.id;
  const health = useQuery({ queryFn: getHealth, queryKey: ["health"] });
  // Lenient health read: the gateway reports provider health as
  // {status: "configured"|"not_configured"} in Phase 3, which the
  // strict AiHealthSchema does not accept.
  const aiHealth = useQuery({ queryFn: getLegacyAiHealth, queryKey: ["ai-health"] });
  const summaryQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getDashboardSummary(orgId),
    queryKey: ["dashboard-summary", orgId],
  });
  const projectsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProjects(orgId, 1, 5),
    queryKey: ["projects", orgId, 1, 5],
  });

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  const summary = summaryQuery.data;
  const summaryError =
    summaryQuery.isError && summaryQuery.error instanceof ApiError
      ? summaryQuery.error.friendlyMessage()
      : summaryQuery.isError
        ? "Could not load the dashboard."
        : null;
  const projects = projectsQuery.data?.items ?? [];

  const counts: { key: string; label: string; value: number | null; note: string }[] = [
    { key: "projects", label: "Projects", note: "In the active organisation", value: summary?.projects_count ?? null },
    { key: "documents", label: "Documents", note: "Uploaded documents", value: summary?.documents_count ?? null },
    { key: "io-points", label: "IO points", note: "Across all projects", value: summary?.io_points_count ?? null },
    { key: "buildings", label: "Buildings", note: "Across all projects", value: summary?.buildings_count ?? null },
    { key: "systems", label: "Systems", note: "Across all projects", value: summary?.systems_count ?? null },
    { key: "equipment", label: "Equipment", note: "Across all projects", value: summary?.equipment_count ?? null },
    { key: "controllers", label: "Controllers", note: "Across all projects", value: summary?.controllers_count ?? null },
  ];

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Dashboard</h1>
      <p className="mt-1 text-sm text-slate-400">
        Overview of {auth.activeOrganisation?.name ?? "your workspace"} — role: {auth.activeRole ?? "—"}.
      </p>

      {summaryQuery.isPending && (
        <p className="mt-6 text-sm text-slate-400">Loading live dashboard…</p>
      )}
      {summaryError && (
        <p className="mt-6 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">
          Could not load the dashboard: {summaryError}
        </p>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {counts.map((c) => (
          <Card key={c.label}>
            <CardHeader>
              <CardTitle className="text-sm font-medium text-slate-400">{c.label}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-3xl font-bold" data-testid={`count-${c.key}`}>{c.value === null ? "—" : formatNumber(c.value)}</p>
              <p className="text-xs text-slate-500">{c.note}</p>
            </CardContent>
          </Card>
        ))}
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium text-slate-400">API health</CardTitle>
          </CardHeader>
          <CardContent>
            {health.isPending ? (
              <p className="text-sm text-slate-400">Checking {API_BASE_URL}…</p>
            ) : health.isError ? (
              <Badge variant="warning">API not reachable</Badge>
            ) : (
              <Badge variant="success">{health.data.status}</Badge>
            )}
            <p className="mt-2 text-xs text-slate-500">Live check only.</p>
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Projects</CardTitle>
            <CardDescription>Live projects in the active organisation (first 5).</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {projectsQuery.isPending && <p className="text-sm text-slate-400">Loading projects…</p>}
            {projectsQuery.isError && (
              <p className="text-sm text-amber-300">Could not load projects — the API may be unreachable.</p>
            )}
            {projectsQuery.isSuccess && projects.length === 0 && (
              <p className="text-sm text-slate-400">
                No projects yet in this organisation. Create one from the Projects page.
              </p>
            )}
            {projects.map((p) => (
              <Link
                className="flex items-center justify-between rounded-md border border-slate-800 px-4 py-3 hover:bg-slate-800/50"
                href={`/projects/${p.id}`}
                key={p.id}
              >
                <span>
                  <span className="block font-medium">{p.name}</span>
                  <span className="text-xs text-slate-500">{p.client_name ?? p.code ?? "No client set"}</span>
                </span>
                <Badge variant="secondary">{p.status}</Badge>
              </Link>
            ))}
            {projectsQuery.isSuccess && (projectsQuery.data?.total_items ?? 0) > 5 && (
              <Link className="inline-block text-sm text-sky-400 hover:underline" href="/projects">
                See all {projectsQuery.data?.total_items} projects →
              </Link>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
            <CardDescription>Latest audit records in this organisation.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {summaryQuery.isPending && <p className="text-slate-400">Loading activity…</p>}
            {summary && summary.recent_activity.length === 0 && (
              <p className="text-slate-400">No recent activity yet.</p>
            )}
            {summary?.recent_activity.map((a) => (
              <p className="text-slate-300" key={a.id}>
                <span className="font-medium">{a.action}</span>{" "}
                <span className="text-slate-500">{a.resource_type}</span>{" "}
                <span className="font-mono text-xs text-slate-500">
                  {a.resource_id ? a.resource_id.slice(0, 8) : "—"}
                </span>{" "}
                <span className="text-xs text-slate-500">
                  · {new Date(a.created_at).toLocaleString()}
                </span>
              </p>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>AI gateway</CardTitle>
          <CardDescription>Live status from GET /api/v1/ai/health when the API is running.</CardDescription>
        </CardHeader>
        <CardContent>
          {aiHealth.isPending ? (
            <p className="text-sm text-slate-400">Checking…</p>
          ) : aiHealth.isError ? (
            <p className="text-sm text-slate-400">
              AI gateway not reachable — providers shown as <strong>Not configured</strong> on the AI
              page. No fake calls are made.
            </p>
          ) : (
            <p className="text-sm">
              Gateway status: <Badge variant="success">{aiHealth.data.status}</Badge>
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
