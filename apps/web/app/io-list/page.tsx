"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { DemoBanner } from "@/components/demo-banner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getIoPoints, getProjects } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { demoIoPoints, demoProjects } from "@/lib/demo-data";

/**
 * IO List (Phase 1): protected route. Live points from
 * GET /api/v1/io-points in the active organisation; demo points ONLY as a
 * labelled fallback when the API is unreachable. Real points have no
 * `protocol`/`address` fields (Phase 0 demo shape) — the table shows tag,
 * signal type and engineering unit instead.
 */
export default function IoListPage() {
  const auth = useRequireAuth();
  const orgId = auth.activeOrganisation?.id;
  const pointsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getIoPoints(orgId),
    queryKey: ["io-points", orgId],
  });
  const projectsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProjects(orgId),
    queryKey: ["projects", orgId],
  });

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  const live = pointsQuery.isSuccess;
  const projectName = (id: string) =>
    (live ? projectsQuery.data?.find((p) => p.id === id)?.name : demoProjects.find((p) => p.id === id)?.name) ?? id;

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">IO List</h1>
      <p className="mt-1 text-sm text-slate-400">All AI, DI, AO and DO points across projects in the active organisation.</p>
      {!live && (
        <div className="mt-6"><DemoBanner context="The API could not be reached, so all IO points on this page are demo data" /></div>
      )}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>All points ({live ? pointsQuery.data.length : demoIoPoints.length})</CardTitle>
          <CardDescription>{live ? "Live IO points." : "Grouped view; per-project tables live on each project page."}</CardDescription>
        </CardHeader>
        <CardContent>
          {live && pointsQuery.data.length === 0 ? (
            <p className="text-sm text-slate-400">No IO points yet in this organisation.</p>
          ) : (
            <Table>
              <TableHeader><TableRow><TableHead>Point</TableHead><TableHead>Type</TableHead><TableHead>Tag / Signal</TableHead><TableHead>Unit</TableHead><TableHead>Project</TableHead></TableRow></TableHeader>
              <TableBody>
                {live
                  ? pointsQuery.data.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell className="font-medium">{p.name}</TableCell>
                        <TableCell><Badge variant="secondary">{p.point_type}</Badge></TableCell>
                        <TableCell className="font-mono text-xs">{p.tag ?? p.signal_type ?? "—"}</TableCell>
                        <TableCell>{p.engineering_unit ?? p.unit ?? "—"}</TableCell>
                        <TableCell><Link className="text-sky-400 hover:underline" href={`/projects/${p.project_id}`}>{projectName(p.project_id)}</Link></TableCell>
                      </TableRow>
                    ))
                  : demoIoPoints.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell className="font-medium">{p.name}</TableCell>
                        <TableCell><Badge variant="secondary">{p.pointType}</Badge></TableCell>
                        <TableCell className="font-mono text-xs">{p.address}</TableCell>
                        <TableCell>{p.unit ?? "—"}</TableCell>
                        <TableCell><Link className="text-sky-400 hover:underline" href={`/projects/${p.projectId}`}>{projectName(p.projectId)}</Link></TableCell>
                      </TableRow>
                    ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
