"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from "@tanstack/react-table";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { PaginationControls } from "@/components/pagination-controls";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  ApiError,
  exportIoPoints,
  getIoPoints,
  getIoTemplateUrl,
  getProjects,
  importIoPoints,
  validateIoPoints,
  type ImportSummary,
  type IoPoint,
  type RowIssue,
  type ValidateResponse,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { parseCsv } from "@/lib/csv";

const CAN_WRITE = ["owner", "admin", "engineer"];

type PointRow = {
  critical: boolean;
  name: string;
  pointType: string;
  projectId: string;
  signal: string;
  tag: string;
  unit: string;
};

const columnHelper = createColumnHelper<PointRow>();

const columns = [
  columnHelper.accessor("name", { header: "Point" }),
  columnHelper.accessor("pointType", { header: "Type" }),
  columnHelper.accessor("tag", { header: "Tag", cell: (info) => <span className="font-mono text-xs">{info.getValue() || "—"}</span> }),
  columnHelper.accessor("signal", { header: "Signal", cell: (info) => info.getValue() || "—" }),
  columnHelper.accessor("unit", { header: "Unit", cell: (info) => info.getValue() || "—" }),
  columnHelper.accessor("critical", { header: "Critical", cell: (info) => (info.getValue() ? "Yes" : "No") }),
  columnHelper.accessor("projectId", { header: "Project" }),
];

function RowIssuesTable({ issues, title }: { issues: RowIssue[]; title: string }) {
  if (issues.length === 0) {
    return <p className="text-sm text-slate-300" role="status">No issues found — every row is valid.</p>;
  }
  return (
    <div>
      <p className="mb-2 text-sm font-medium text-slate-200">{title}</p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Row</TableHead>
            <TableHead>Tag</TableHead>
            <TableHead>Errors</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {issues.map((issue, i) => (
            <TableRow key={`${issue.row}-${i}`}>
              <TableCell className="font-mono text-xs">{issue.row}</TableCell>
              <TableCell className="font-mono text-xs">{issue.tag ?? "—"}</TableCell>
              <TableCell>
                <ul className="list-inside list-disc text-sm text-red-300">
                  {issue.errors.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * IO List (Phase 2): protected route, real data only — no demo data.
 * Paginated TanStack table from GET /api/v1/io-points, CSV import
 * (CSV ONLY — the backend does not implement XLSX import), CSV export,
 * and JSON validation with a per-row issues table.
 */
export default function IoListPage() {
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [projectFilter, setProjectFilter] = useState("");
  const pointsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getIoPoints(orgId, page, pageSize, projectFilter || undefined),
    queryKey: ["io-points", orgId, page, pageSize, projectFilter],
  });
  const projectsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProjects(orgId, 1, 100),
    queryKey: ["projects", orgId, 1, 100],
  });
  const [sorting, setSorting] = useState<SortingState>([]);

  const importFileRef = useRef<HTMLInputElement>(null);
  const validateFileRef = useRef<HTMLInputElement>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const [validateResult, setValidateResult] = useState<ValidateResponse | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  // Hooks (useMemo / useReactTable) must run before any early return.
  const points: IoPoint[] = useMemo(() => pointsQuery.data?.items ?? [], [pointsQuery.data]);
  const projectName = (id: string) =>
    (projectsQuery.data?.items ?? []).find((p) => p.id === id)?.name ?? id;

  const rows: PointRow[] = useMemo(
    () =>
      points.map((p) => ({
        critical: p.is_critical ?? false,
        name: p.name,
        pointType: p.point_type,
        projectId: p.project_id,
        signal: p.signal_type ?? "",
        tag: p.tag ?? "",
        unit: p.engineering_unit ?? p.unit ?? "",
      })),
    [points],
  );

  const table = useReactTable({
    columns,
    data: rows,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    onSortingChange: setSorting,
    state: { sorting },
  });

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);

  async function onImport(e: React.FormEvent) {
    e.preventDefault();
    const file = importFileRef.current?.files?.[0];
    if (!file) {
      setBulkError("Choose a CSV file to import.");
      return;
    }
    setBulkError(null);
    setImportSummary(null);
    setBulkBusy(true);
    try {
      const summary = await importIoPoints(file, orgId);
      setImportSummary(summary);
      if (importFileRef.current) importFileRef.current.value = "";
      await queryClient.invalidateQueries({ queryKey: ["io-points"] });
    } catch (cause) {
      setBulkError(cause instanceof ApiError ? cause.friendlyMessage() : "Import failed.");
    } finally {
      setBulkBusy(false);
    }
  }

  async function onValidate(e: React.FormEvent) {
    e.preventDefault();
    const file = validateFileRef.current?.files?.[0];
    if (!file) {
      setBulkError("Choose a CSV file to validate.");
      return;
    }
    setBulkError(null);
    setValidateResult(null);
    setBulkBusy(true);
    try {
      const text = await file.text();
      const parsedRows = parseCsv(text);
      if (parsedRows.length === 0) {
        setBulkError("The CSV has no data rows.");
        return;
      }
      const result = await validateIoPoints(parsedRows, projectFilter || undefined, orgId);
      setValidateResult(result);
    } catch (cause) {
      setBulkError(cause instanceof ApiError ? cause.friendlyMessage() : "Validation failed.");
    } finally {
      setBulkBusy(false);
    }
  }

  async function onExport() {
    setBulkError(null);
    setExportBusy(true);
    try {
      const blob = await exportIoPoints(projectFilter || undefined, orgId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "io-points-export.csv";
      a.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setBulkError(cause instanceof ApiError ? cause.friendlyMessage() : "Export failed.");
    } finally {
      setExportBusy(false);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">IO List</h1>
      <p className="mt-1 text-sm text-slate-400">
        All AI, DI, AO and DO points across projects in the active organisation.
      </p>

      {pointsQuery.isError && (
        <p className="mt-6 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">
          Could not load IO points:{" "}
          {pointsQuery.error instanceof ApiError ? pointsQuery.error.friendlyMessage() : "the API could not be reached."}
        </p>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>All points ({pointsQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Live IO points, sorted by clicking a column header.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <select
            aria-label="Filter by project"
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100"
            onChange={(e) => {
              setProjectFilter(e.target.value);
              setPage(1);
            }}
            value={projectFilter}
          >
            <option value="">All projects</option>
            {(projectsQuery.data?.items ?? []).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          {pointsQuery.isSuccess && points.length === 0 ? (
            <p className="text-sm text-slate-400">No IO points yet in this organisation.</p>
          ) : (
            <Table>
              <TableHeader>
                {table.getHeaderGroups().map((hg) => (
                  <TableRow key={hg.id}>
                    {hg.headers.map((header) => (
                      <TableHead key={header.id}>
                        {header.column.id === "projectId" ? (
                          <span className="font-medium text-slate-400">Project</span>
                        ) : (
                          <button
                            className="font-medium text-slate-400 hover:text-slate-100"
                            onClick={header.column.getToggleSortingHandler()}
                            type="button"
                          >
                            {flexRender(header.column.columnDef.header, header.getContext())}
                            {header.column.getIsSorted() === "asc" ? " ↑" : header.column.getIsSorted() === "desc" ? " ↓" : ""}
                          </button>
                        )}
                      </TableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => (
                  <TableRow key={row.id}>
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>
                        {cell.column.id === "projectId" ? (
                          <Link className="text-sky-400 hover:underline" href={`/projects/${cell.getValue() as string}`}>
                            {projectName(cell.getValue() as string)}
                          </Link>
                        ) : (
                          flexRender(cell.column.columnDef.cell, cell.getContext())
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
                {table.getRowModel().rows.length === 0 && (
                  <TableRow><TableCell colSpan={columns.length}>No points on this page.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          )}
          {pointsQuery.isSuccess && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={pointsQuery.data.page}
              pageSize={pointsQuery.data.page_size}
              totalItems={pointsQuery.data.total_items}
              totalPages={pointsQuery.data.total_pages}
            />
          )}
          <p className="text-xs text-slate-500">
            Signal types: AI, AO, DI, DO, AV, BV, MSI, MSO. Points are created per project
            (see the project page) or by CSV import below.
          </p>
        </CardContent>
      </Card>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Import CSV</CardTitle>
            <CardDescription>
              CSV only — XLSX import is not implemented by the backend. Valid rows are imported,
              invalid rows are reported below without failing the whole file; a tag that already
              exists in the same project is updated in place.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm">
              <a className="font-medium text-sky-400 hover:underline" href={getIoTemplateUrl()}>
                Download the CSV template
              </a>{" "}
              <span className="text-slate-500">
                (columns: tag, project_id or project_code, controller_tag or controller_id,
                equipment_tag or equipment_id, system_tag, signal_type, engineering_unit,
                description, is_critical).
              </span>
            </p>
            {canWrite && (
              <form className="space-y-4" onSubmit={onImport}>
                <input
                  accept=".csv"
                  className="block w-full text-sm text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-sky-500 file:px-3 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-sky-600"
                  ref={importFileRef}
                  required
                  type="file"
                />
                <Button disabled={bulkBusy} type="submit">{bulkBusy ? "Importing…" : "Import CSV"}</Button>
              </form>
            )}
            {!canWrite && (
              <p className="text-sm text-slate-500">Only owner, admin or engineer roles can import IO points.</p>
            )}
            {importSummary && (
              <div className="space-y-4" role="status">
                <p className="text-sm text-slate-200">
                  Imported {importSummary.imported} · updated {importSummary.updated} · skipped{" "}
                  {importSummary.skipped} · failed {importSummary.failed}.
                </p>
                <RowIssuesTable issues={importSummary.errors} title="Rows that failed to import" />
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Validate &amp; export</CardTitle>
            <CardDescription>
              Validate a CSV file against the same rules as import (no rows are created),
              or export the active organisation&apos;s points as CSV.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form className="space-y-4" onSubmit={onValidate}>
              <input
                accept=".csv"
                aria-label="CSV file to validate"
                className="block w-full text-sm text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-sky-500 file:px-3 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-sky-600"
                ref={validateFileRef}
                required
                type="file"
              />
              <Button disabled={bulkBusy} type="submit">{bulkBusy ? "Validating…" : "Validate CSV"}</Button>
            </form>
            {validateResult && (
              <div role="status">
                <p className="mb-2 text-sm text-slate-200">
                  {validateResult.total_rows} rows checked · {validateResult.rows_with_issues} with issues.
                </p>
                <RowIssuesTable issues={validateResult.issues} title="Validation issues" />
              </div>
            )}
            <div className="border-t border-slate-800 pt-4">
              <Button disabled={exportBusy} onClick={() => void onExport()} type="button" variant="outline">
                {exportBusy ? "Exporting…" : "Export CSV (active organisation)"}
              </Button>
              <p className="mt-2 text-xs text-slate-500">
                Export contains only this organisation&apos;s rows
                {projectFilter ? " for the selected project" : ""}.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
      {bulkError && <p className="mt-4 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">{bulkError}</p>}
    </div>
  );
}
