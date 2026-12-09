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
  createHlcRecord,
  deleteHlcRecord,
  getIoPointsForProject,
  getProject,
  listControlSequences,
  listHlcRecords,
  updateHlcRecord,
  type HlcRecord,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];
const CHECK_TYPES = ["logic", "interlock", "alarm", "energy", "other"];
const STATUSES = ["open", "in_progress", "resolved", "verified", "closed", "rejected"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

function statusBadge(status: string) {
  if (status === "verified" || status === "resolved") return <Badge variant="success">{status}</Badge>;
  if (status === "closed") return <Badge variant="secondary">closed</Badge>;
  if (status === "rejected") return <Badge variant="destructive">rejected</Badge>;
  if (status === "in_progress") return <Badge variant="warning">in progress</Badge>;
  return <Badge variant="outline">open</Badge>;
}

/**
 * HLC records (Phase 3, DATABASE_SCHEMA.md §7.3): a high-level check /
 * logic record linked to a control sequence and to IO points.
 *
 * NOTE: the exact expansion of "HLC" is still awaiting confirmation at
 * the Phase 0 gate — this page uses the schema's wording ("High-level
 * check / logic record") and does not invent a different expansion.
 */
export default function HlcPage({ params }: { params: Promise<{ id: string }> }) {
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
  const [statusFilter, setStatusFilter] = useState("");
  const hlcQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listHlcRecords(projectId, orgId, page, pageSize, { status: statusFilter || undefined }),
    queryKey: ["hlc", projectId, orgId, page, pageSize, statusFilter],
  });

  const sequencesQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listControlSequences(projectId, orgId, 1, 100),
    queryKey: ["sequences", projectId, orgId, 1, 100],
  });
  const ioQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => getIoPointsForProject(projectId, orgId, 1, 100),
    queryKey: ["io-points", projectId, orgId, 1, 100],
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [checkType, setCheckType] = useState("logic");
  const [controlSequenceId, setControlSequenceId] = useState("");
  const [selectedIoIds, setSelectedIoIds] = useState<string[]>([]);
  const [status, setStatus] = useState("open");
  const [result, setResult] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setReference("");
    setTitle("");
    setDescription("");
    setCheckType("logic");
    setControlSequenceId("");
    setSelectedIoIds([]);
    setStatus("open");
    setResult("");
  }

  function startEdit(h: HlcRecord) {
    setEditingId(h.id);
    setReference(h.reference);
    setTitle(h.title);
    setDescription(h.description ?? "");
    setCheckType(h.check_type ?? "logic");
    setControlSequenceId(h.control_sequence_id ?? "");
    setSelectedIoIds(h.io_point_ids ?? []);
    setStatus(h.status);
    setResult(h.result ?? "");
    setFormError(null);
  }

  function toggleIo(id: string) {
    setSelectedIoIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      if (editingId) {
        await updateHlcRecord(
          projectId,
          editingId,
          {
            check_type: checkType,
            control_sequence_id: controlSequenceId || null,
            description: description.trim() || undefined,
            io_point_ids: selectedIoIds,
            result: result.trim() || null,
            status,
            title: title.trim(),
          },
          orgId,
        );
      } else {
        await createHlcRecord(
          projectId,
          {
            check_type: checkType,
            control_sequence_id: controlSequenceId || undefined,
            description: description.trim() || undefined,
            io_point_ids: selectedIoIds,
            reference: reference.trim(),
            title: title.trim(),
          },
          orgId,
        );
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["hlc", projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(h: HlcRecord) {
    setActionError(null);
    try {
      await deleteHlcRecord(projectId, h.id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["hlc", projectId] });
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
  const items = hlcQuery.data?.items ?? [];
  const sequenceLabel = (seqId: string | null | undefined) => {
    if (!seqId) return "—";
    const s = (sequencesQuery.data?.items ?? []).find((x) => x.id === seqId);
    return s ? `${s.reference} — ${s.title} (v${s.version})` : seqId;
  };
  const ioLabel = (ioId: string) => {
    const p = (ioQuery.data?.items ?? []).find((x) => x.id === ioId);
    return p ? `${p.name}${p.tag ? ` (${p.tag})` : ""}` : ioId;
  };

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">HLC records</h1>
      <p className="mt-1 text-sm text-slate-400">
        High-level check / logic records for {project.name} — each linked to a control sequence
        and to IO points, with a status and a recorded result.
      </p>
      <p className="mt-2 rounded-md border border-slate-800 px-3 py-2 text-xs text-slate-500" role="note">
        Note: the exact meaning of “HLC” is awaiting confirmation — this page follows the
        database schema, which defines HLC records as high-level check / logic records. If the
        confirmed meaning differs, the wording will be updated by migration, not reinterpreted here.
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>HLC records ({hlcQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Status and result are updated from the edit form below.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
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
            {STATUSES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          {hlcQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load HLC records: {errorText(hlcQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {hlcQuery.isSuccess && items.length === 0 && (
            <p className="text-sm text-slate-400">No HLC records yet in this project.</p>
          )}
          {items.map((h) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={h.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{h.reference} — {h.title}</span>
                  <span className="block text-xs text-slate-500">
                    {h.check_type ?? "no check type"} · sequence:{" "}
                    {h.control_sequence_id ? (
                      <Link className="text-sky-400 hover:underline" href={`/projects/${projectId}/sequences`}>
                        {sequenceLabel(h.control_sequence_id)}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  {statusBadge(h.status)}
                  {(h.io_point_ids?.length ?? 0) > 0 && (
                    <Badge variant="secondary">{h.io_point_ids?.length} IO points</Badge>
                  )}
                </span>
              </div>
              {h.description && <p className="mt-1 text-slate-400">{h.description}</p>}
              {h.result && <p className="mt-1 text-slate-300">Result: {h.result}</p>}
              {(h.io_point_ids?.length ?? 0) > 0 && (
                <p className="mt-1 text-xs text-slate-500">
                  IO points: {h.io_point_ids?.map(ioLabel).join(", ")}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                {canWrite && (
                  <Button onClick={() => startEdit(h)} size="sm" type="button" variant="outline">Edit / update status &amp; result</Button>
                )}
                {canDelete &&
                  (confirmDeleteId === h.id ? (
                    <Button onClick={() => void onDelete(h)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(h.id)} size="sm" type="button" variant="destructive">Delete</Button>
                  ))}
              </div>
            </div>
          ))}
          {hlcQuery.isSuccess && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={hlcQuery.data.page}
              pageSize={hlcQuery.data.page_size}
              totalItems={hlcQuery.data.total_items}
              totalPages={hlcQuery.data.total_pages}
            />
          )}
          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit HLC record" : "Add an HLC record"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hlc-reference">Reference</label>
                  <Input id="hlc-reference" onChange={(e) => setReference(e.target.value)} placeholder="HLC-001" required value={reference} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hlc-title">Title</label>
                  <Input id="hlc-title" onChange={(e) => setTitle(e.target.value)} required value={title} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hlc-check-type">Check type</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="hlc-check-type"
                    onChange={(e) => setCheckType(e.target.value)}
                    value={checkType}
                  >
                    {CHECK_TYPES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hlc-sequence">Control sequence (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="hlc-sequence"
                    onChange={(e) => setControlSequenceId(e.target.value)}
                    value={controlSequenceId}
                  >
                    <option value="">— none —</option>
                    {(sequencesQuery.data?.items ?? []).map((s) => (
                      <option key={s.id} value={s.id}>{s.reference} — {s.title} (v{s.version})</option>
                    ))}
                  </select>
                </div>
                {editingId && (
                  <>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="hlc-status">Status</label>
                      <select
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                        id="hlc-status"
                        onChange={(e) => setStatus(e.target.value)}
                        value={status}
                      >
                        {STATUSES.map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="hlc-result">Result (optional)</label>
                      <Input id="hlc-result" onChange={(e) => setResult(e.target.value)} placeholder="Outcome / notes of the check" value={result} />
                    </div>
                  </>
                )}
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hlc-description">Description (optional)</label>
                  <Input id="hlc-description" onChange={(e) => setDescription(e.target.value)} value={description} />
                </div>
              </div>
              <div className="space-y-2">
                <span className="text-sm font-medium" id="hlc-io-label">Linked IO points (optional)</span>
                <div aria-labelledby="hlc-io-label" className="grid max-h-48 gap-1 overflow-y-auto rounded-md border border-slate-800 p-2">
                  {(ioQuery.data?.items ?? []).length === 0 && (
                    <p className="text-sm text-slate-500">No IO points in this project yet.</p>
                  )}
                  {(ioQuery.data?.items ?? []).map((p) => (
                    <label className="flex items-center gap-2 text-sm" key={p.id}>
                      <input
                        checked={selectedIoIds.includes(p.id)}
                        onChange={() => toggleIo(p.id)}
                        type="checkbox"
                      />
                      {p.name}{p.tag ? ` (${p.tag})` : ""}
                    </label>
                  ))}
                </div>
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add HLC record"}</Button>
                {editingId && (
                  <Button onClick={resetForm} type="button" variant="ghost">Cancel edit</Button>
                )}
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
