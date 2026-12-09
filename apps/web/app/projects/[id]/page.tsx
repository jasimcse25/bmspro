"use client";

import { useQuery } from "@tanstack/react-query";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from "@tanstack/react-table";
import Link from "next/link";
import { use, useMemo, useState } from "react";
import { DemoBanner } from "@/components/demo-banner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getIoPointsForProject, getProject } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { countDemoPointsByType, getDemoIoPointsForProject, getDemoProject } from "@/lib/demo-data";

type PointRow = {
  address: string;
  description: string;
  name: string;
  pointType: string;
  unit: string | null;
};

const columnHelper = createColumnHelper<PointRow>();

const columns = [
  columnHelper.accessor("name", { header: "Point" }),
  columnHelper.accessor("pointType", { header: "Type" }),
  columnHelper.accessor("address", { header: "Tag / Address" }),
  columnHelper.accessor("unit", { header: "Unit", cell: (info) => info.getValue() ?? "—" }),
  columnHelper.accessor("description", { header: "Description" }),
];

/**
 * Project detail (Phase 1): protected route. Live project + IO points from
 * the API (GET /api/v1/projects/:id and .../io-points) when signed in;
 * demo project + demo points ONLY as a labelled fallback when the API is
 * unreachable (or for the demo-* fixture ids, which have no live row).
 */
export default function ProjectDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const auth = useRequireAuth();
  const orgId = auth.activeOrganisation?.id;
  const isDemoId = id.startsWith("demo-");
  const projectQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId) && !isDemoId,
    queryFn: () => getProject(id, orgId),
    queryKey: ["project", id, orgId],
  });
  const pointsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId) && !isDemoId,
    queryFn: () => getIoPointsForProject(id, orgId),
    queryKey: ["io-points", id, orgId],
  });
  const [sorting, setSorting] = useState<SortingState>([]);
  const [filter, setFilter] = useState("");

  const live = projectQuery.isSuccess && pointsQuery.isSuccess;
  const demoProject = getDemoProject(id);
  const rows: PointRow[] = useMemo(() => {
    if (live) {
      return pointsQuery.data.map((p) => ({
        address: p.tag ?? p.signal_type ?? "—",
        description: p.description ?? "",
        name: p.name,
        pointType: p.point_type,
        unit: p.engineering_unit ?? p.unit ?? null,
      }));
    }
    return getDemoIoPointsForProject(id).map((p) => ({
      address: p.address,
      description: p.description,
      name: p.name,
      pointType: p.pointType,
      unit: p.unit,
    }));
  }, [live, pointsQuery.data, id]);

  const table = useReactTable({
    columns,
    data: rows,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    onSortingChange: setSorting,
    state: { globalFilter: filter, sorting },
  });

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  if (!live && !demoProject) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Project not found</h1>
        <p className="mt-2 text-sm text-slate-400">
          No project with id <code className="font-mono">{id}</code> exists in this organisation
          {projectQuery.isError ? " (the API returned an error — it may belong to another organisation)." : "."}
        </p>
        <Link className="mt-4 inline-block text-sky-400 hover:underline" href="/projects">← Back to projects</Link>
      </div>
    );
  }

  const project = live ? projectQuery.data : demoProject;
  if (!project) return null;
  const counts: Record<string, number> = live
    ? rows.reduce<Record<string, number>>((acc, r) => {
        acc[r.pointType] = (acc[r.pointType] ?? 0) + 1;
        return acc;
      }, {})
    : countDemoPointsByType(project.id);

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href="/projects">← All projects</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">{project.name}</h1>
      <p className="mt-1 text-sm text-slate-400">
        {"organisation_id" in project
          ? `${project.client_name ?? "No client"} · ${project.code ?? "No code"} · ${project.status}`
          : `${project.site} · ${project.type} · ${project.status}`}
      </p>
      {!live && (
        <div className="mt-6"><DemoBanner context={`Project and IO points for ${project.name} are demo data — the API could not be reached`} /></div>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-4">
        {(Object.keys(counts).length > 0 ? Object.keys(counts) : ["AI", "AO", "DI", "DO"]).map((type) => (
          <Card key={type}><CardHeader><CardTitle className="text-sm font-medium text-slate-400">{type} points</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{counts[type] ?? 0}</p></CardContent></Card>
        ))}
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>IO list</CardTitle>
          <CardDescription>{rows.length} {live ? "live" : "demo"} IO points — click a column header to sort, type to filter.</CardDescription>
        </CardHeader>
        <CardContent>
          <Input
            className="mb-4 max-w-sm"
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter points…"
            value={filter}
          />
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((hg) => (
                <TableRow key={hg.id}>
                  {hg.headers.map((header) => (
                    <TableHead key={header.id}>
                      <button
                        className="font-medium text-slate-400 hover:text-slate-100"
                        onClick={header.column.getToggleSortingHandler()}
                        type="button"
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {header.column.getIsSorted() === "asc" ? " ↑" : header.column.getIsSorted() === "desc" ? " ↓" : ""}
                      </button>
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>
                  ))}
                </TableRow>
              ))}
              {table.getRowModel().rows.length === 0 && (
                <TableRow><TableCell colSpan={columns.length}>No points match the filter.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
          <p className="mt-4 text-xs text-slate-500">
            {live
              ? "Live data from GET /api/v1/projects/:id/io-points, scoped to the active organisation."
              : "Demo data — the live table is fed by GET /api/v1/projects/:id/io-points with a Bearer token."}
          </p>
        </CardContent>
      </Card>
      <div className="mt-4"><Badge variant="outline">Status: {project.status}</Badge></div>
    </div>
  );
}
