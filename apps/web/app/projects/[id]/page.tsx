"use client";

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
import { countDemoPointsByType, getDemoIoPointsForProject, getDemoProject, type DemoIoPoint } from "@/lib/demo-data";

const columnHelper = createColumnHelper<DemoIoPoint>();

const columns = [
  columnHelper.accessor("name", { header: "Point" }),
  columnHelper.accessor("pointType", { header: "Type" }),
  columnHelper.accessor("protocol", { header: "Protocol" }),
  columnHelper.accessor("address", { header: "Address" }),
  columnHelper.accessor("unit", { header: "Unit", cell: (info) => info.getValue() ?? "—" }),
  columnHelper.accessor("description", { header: "Description" }),
];

export default function ProjectDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const project = getDemoProject(id);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [filter, setFilter] = useState("");
  const points = useMemo(() => getDemoIoPointsForProject(id), [id]);

  const table = useReactTable({
    columns,
    data: points,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    onSortingChange: setSorting,
    state: { globalFilter: filter, sorting },
  });

  if (!project) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Project not found</h1>
        <p className="mt-2 text-sm text-slate-400">No demo project with id <code className="font-mono">{id}</code> exists.</p>
        <Link className="mt-4 inline-block text-sky-400 hover:underline" href="/projects">← Back to projects</Link>
      </div>
    );
  }

  const counts = countDemoPointsByType(project.id);

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href="/projects">← All projects</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">{project.name}</h1>
      <p className="mt-1 text-sm text-slate-400">{project.site} · {project.type} · {project.status}</p>
      <div className="mt-6"><DemoBanner context={`Project and IO points for ${project.name} are demo data`} /></div>

      <div className="grid gap-4 sm:grid-cols-4">
        {(Object.keys(counts) as Array<keyof typeof counts>).map((type) => (
          <Card key={type}><CardHeader><CardTitle className="text-sm font-medium text-slate-400">{type} points</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{counts[type]}</p></CardContent></Card>
        ))}
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>IO list</CardTitle>
          <CardDescription>{points.length} demo IO points — click a column header to sort, type to filter.</CardDescription>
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
            In the live app this table is fed by <code className="font-mono">GET /api/v1/projects/:id/io-points</code> with the <code className="font-mono">X-Organisation-Id</code> header.
          </p>
        </CardContent>
      </Card>
      <div className="mt-4"><Badge variant="outline">Status: {project.status}</Badge></div>
    </div>
  );
}
