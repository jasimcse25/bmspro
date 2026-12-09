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
  listMemberships,
  updateHlcRecord,
  type HlcRecord,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];
const CHECK_TYPES = ["full_loop", "input", "output", "interlock", "alarm", "other"];
const CHECK_TYPE_LABELS: Record<string, string> = {
  alarm: "alarm",
  full_loop: "full loop",
  input: "input",
  interlock: "interlock",
  other: "other",
  output: "output",
};
const OUTCOMES = ["pass", "fail", "partial", "not_run"];
const OUTCOME_LABELS: Record<string, string> = {
  fail: "fail",
  not_run: "not run",
  partial: "partial",
  pass: "pass",
};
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
 * HLC = Hot Loop Check (confirmed by Md 2026-12-09, Phase 4 revision of
 * the Phase 3 "high-level check / logic record" wording). A Hot Loop
 * Check is a loop check with the control loop energised/live, verifying
 * the full loop sensor → controller logic → actuator/output, including
 * interlocks/alarms — for a control sequence, linked to its IO points,
 * with a per-check outcome, tester, date, and notes.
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
  // `performed_by` is a user id (the backend validates it against the
  // users table), so the form offers the organisation's members.
  const membersQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => listMemberships(orgId as string, 1, 100),
    queryKey: ["memberships", orgId, 1, 100],
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [checkType, setCheckType] = useState("full_loop");
  const [controlSequenceId, setControlSequenceId] = useState("");
  const [selectedIoIds, setSelectedIoIds] = useState<string[]>([]);
  const [status, setStatus] = useState("open");
  const [result, setResult] = useState("");
  const [outcome, setOutcome] = useState("not_run");
  const [performedBy, setPerformedBy] = useState("");
  const [performedAt, setPerformedAt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setReference("");
    setTitle("");
    setDescription("");
    setCheckType("full_loop");
    setControlSequenceId("");
    setSelectedIoIds([]);
    setStatus("open");
    setResult("");
    setOutcome("not_run");
    setPerformedBy("");
    setPerformedAt("");
  }

  function startEdit(h: HlcRecord) {
    setEditingId(h.id);
    setReference(h.reference);
    setTitle(h.title);
    setDescription(h.description ?? "");
    setCheckType(h.check_type ?? "full_loop");
    setControlSequenceId(h.control_sequence_id ?? "");
    setSelectedIoIds(h.io_point_ids ?? []);
    setStatus(h.status);
    setResult(h.result ?? "");
    setOutcome(h.outcome ?? "not_run");
    setPerformedBy(h.performed_by ?? "");
    // datetime-local needs "YYYY-MM-DDTHH:mm"; the API returns ISO.
    setPerformedAt(h.performed_at ? h.performed_at.slice(0, 16) : "");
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
            outcome,
            performed_at: performedAt ? new Date(performedAt).toISOString() : null,
            performed_by: performedBy.trim() || null,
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
            outcome,
            performed_at: performedAt ? new Date(performedAt).toISOString() : undefined,
            performed_by: performedBy.trim() || undefined,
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
  const memberLabel = (userId: string | null | undefined) => {
    if (!userId) return "—";
    const m = (membersQuery.data?.items ?? []).find((x) => x.user_id === userId);
    if (m?.user) return `${m.user.full_name} (${m.user.email})`;
    return userId;
  };

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">Hot Loop Check (HLC)</h1>
      <p className="mt-1 text-sm text-slate-400">
        Hot Loop Checks for {project.name} — a loop check with the control loop energised/live,
        verifying the full loop sensor → controller logic → actuator/output, including
        interlocks/alarms. Each check is linked to a control sequence and to IO points, with an
        outcome, tester, date, and notes.
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Hot Loop Checks ({hlcQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Outcome, tester and date are recorded with each check; status and notes are updated from the edit form below.</CardDescription>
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
            <p className="text-sm text-slate-400">No Hot Loop Checks yet in this project.</p>
          )}
          {items.map((h) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={h.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{h.reference} — {h.title}</span>
                  <span className="block text-xs text-slate-500">
                    {CHECK_TYPE_LABELS[h.check_type ?? ""] ?? h.check_type ?? "no check type"} · sequence:{" "}
                    {h.control_sequence_id ? (
                      <Link className="text-sky-400 hover:underline" href={`/projects/${projectId}/sequences`}>
                        {sequenceLabel(h.control_sequence_id)}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </span>
                  <span className="block text-xs text-slate-500">
                    Outcome: {OUTCOME_LABELS[h.outcome ?? "not_run"] ?? h.outcome ?? "not run"}
                    {h.performed_by ? ` · performed by ${memberLabel(h.performed_by)}` : ""}
                    {h.performed_at ? ` · ${h.performed_at.slice(0, 10)}` : ""}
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
              {h.result && <p className="mt-1 text-slate-300">Notes: {h.result}</p>}
              {(h.io_point_ids?.length ?? 0) > 0 && (
                <p className="mt-1 text-xs text-slate-500">
                  IO points: {h.io_point_ids?.map(ioLabel).join(", ")}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                {canWrite && (
                  <Button onClick={() => startEdit(h)} size="sm" type="button" variant="outline">Edit / update status, outcome &amp; notes</Button>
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
              <p className="font-medium text-slate-200">{editingId ? "Edit Hot Loop Check" : "Add a Hot Loop Check"}</p>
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
                      <option key={c} value={c}>{CHECK_TYPE_LABELS[c] ?? c}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hlc-outcome">Outcome</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="hlc-outcome"
                    onChange={(e) => setOutcome(e.target.value)}
                    value={outcome}
                  >
                    {OUTCOMES.map((o) => (
                      <option key={o} value={o}>{OUTCOME_LABELS[o] ?? o}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hlc-performed-by">Performed by (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="hlc-performed-by"
                    onChange={(e) => setPerformedBy(e.target.value)}
                    value={performedBy}
                  >
                    <option value="">— none —</option>
                    {(membersQuery.data?.items ?? []).map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        {m.user ? `${m.user.full_name} (${m.user.email})` : m.user_id}
                      </option>
                    ))}
                    {performedBy &&
                      !(membersQuery.data?.items ?? []).some((m) => m.user_id === performedBy) && (
                        <option value={performedBy}>{performedBy}</option>
                      )}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hlc-performed-at">Performed at (optional)</label>
                  <Input id="hlc-performed-at" onChange={(e) => setPerformedAt(e.target.value)} type="datetime-local" value={performedAt} />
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
                      <label className="text-sm font-medium" htmlFor="hlc-result">Notes (optional)</label>
                      <Input id="hlc-result" onChange={(e) => setResult(e.target.value)} placeholder="Outcome notes of the check" value={result} />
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
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add Hot Loop Check"}</Button>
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
