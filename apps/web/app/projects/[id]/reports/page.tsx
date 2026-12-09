"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useState } from "react";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  createReport,
  deleteReport,
  getProject,
  getReportDownloadUrl,
  listReports,
  type Report,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];
const REPORT_TYPES = ["project_summary", "io_list", "test_summary"];
const REPORT_STATUSES = ["pending", "processing", "completed", "failed"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

function statusBadge(status: string) {
  if (status === "completed") return <Badge variant="success">completed</Badge>;
  if (status === "failed") return <Badge variant="destructive">failed</Badge>;
  if (status === "processing") return <Badge variant="warning">processing</Badge>;
  return <Badge variant="outline">pending</Badge>;
}

function isActive(report: Report): boolean {
  return report.status === "pending" || report.status === "processing";
}

/**
 * Reports (API_SPECIFICATION §30). A report is requested (202,
 * status pending) and generated asynchronously; this page polls the
 * list while any report is still pending/processing, and offers a
 * download once it is completed.
 */
export default function ReportsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);

  const projectQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProject(projectId, orgId),
    queryKey: ["project", projectId, orgId],
  });

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const reportsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listReports(projectId, orgId, page, pageSize, {
        report_type: typeFilter || undefined,
        status: statusFilter || undefined,
      }),
    queryKey: ["reports", projectId, orgId, page, pageSize, typeFilter, statusFilter],
    // Poll while any listed report is still being generated.
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return false;
      return data.items.some(isActive) ? 3000 : false;
    },
  });

  const [name, setName] = useState("");
  const [reportType, setReportType] = useState("project_summary");
  const [parametersText, setParametersText] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    let parameters: Record<string, unknown> = {};
    const trimmed = parametersText.trim();
    if (trimmed) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          setFormError("Parameters must be a JSON object (or leave empty).");
          return;
        }
        parameters = parsed as Record<string, unknown>;
      } catch (cause) {
        setFormError(`Invalid JSON parameters: ${cause instanceof Error ? cause.message : String(cause)}`);
        return;
      }
    }
    setBusy(true);
    try {
      await createReport(projectId, { name: name.trim(), parameters, report_type: reportType }, orgId);
      setName("");
      setParametersText("");
      setPage(1);
      await queryClient.invalidateQueries({ queryKey: ["reports", projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(report: Report) {
    setActionError(null);
    try {
      await deleteReport(projectId, report.id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["reports", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  if (projectQuery.isError) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Project not found</h1>
        <p className="mt-2 text-sm text-slate-400">
          No project with id <code className="font-mono">{projectId}</code> exists in this organisation.
        </p>
        <Link className="mt-4 inline-block text-sky-400 hover:underline" href="/projects">← Back to projects</Link>
      </div>
    );
  }

  const project = projectQuery.data;
  if (!project) return null;
  const reports = reportsQuery.data?.items ?? [];

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">Reports</h1>
      <p className="mt-1 text-sm text-slate-400">
        Generated reports for {project.name}. A report is requested and generated asynchronously —
        this page refreshes automatically while a report is pending or processing.
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Reports ({reportsQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Project summary, IO list and test summary reports, scoped to this project.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Filter by report type"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
              value={typeFilter}
            >
              <option value="">All types</option>
              {REPORT_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <select
              aria-label="Filter by status"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              value={statusFilter}
            >
              <option value="">All statuses</option>
              {REPORT_STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          {reportsQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load reports: {errorText(reportsQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {reportsQuery.isSuccess && reports.length === 0 && (
            <p className="text-sm text-slate-400">No reports requested for this project yet.</p>
          )}
          {reports.map((r) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={r.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{r.name}</span>
                  <span className="block text-xs text-slate-500">
                    {r.report_type} · requested {r.created_at?.slice(0, 16).replace("T", " ") ?? "—"}
                    {r.generated_at ? ` · generated ${r.generated_at.slice(0, 16).replace("T", " ")}` : ""}
                    {r.generated_by ? ` · by ${r.generated_by}` : ""}
                  </span>
                </span>
                {statusBadge(r.status)}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {r.status === "completed" && (
                  <a
                    className="inline-flex items-center rounded-md bg-sky-500/15 px-3 py-1.5 text-sm font-medium text-sky-300 hover:bg-sky-500/25"
                    href={getReportDownloadUrl(projectId, r.id)}
                  >
                    Download
                  </a>
                )}
                {isActive(r) && (
                  <span className="text-xs text-slate-400">Generating… this list refreshes automatically.</span>
                )}
                {canDelete &&
                  (confirmDeleteId === r.id ? (
                    <Button onClick={() => void onDelete(r)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(r.id)} size="sm" type="button" variant="destructive">Delete</Button>
                  ))}
              </div>
            </div>
          ))}
          {reportsQuery.isSuccess && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={reportsQuery.data.page}
              pageSize={reportsQuery.data.page_size}
              totalItems={reportsQuery.data.total_items}
              totalPages={reportsQuery.data.total_pages}
            />
          )}
          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">Request a report</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="report-name">Name</label>
                  <Input id="report-name" onChange={(e) => setName(e.target.value)} placeholder="e.g. December test summary" required value={name} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="report-type">Report type</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="report-type"
                    onChange={(e) => setReportType(e.target.value)}
                    value={reportType}
                  >
                    {REPORT_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="report-parameters">Parameters (JSON object, optional)</label>
                <textarea
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-slate-100"
                  id="report-parameters"
                  onChange={(e) => setParametersText(e.target.value)}
                  placeholder='{"include_io_points": true}'
                  rows={3}
                  value={parametersText}
                />
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <Button disabled={busy} type="submit">{busy ? "Requesting…" : "Request report"}</Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
