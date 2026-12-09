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
  createQaComment,
  createQaIssue,
  deleteQaIssue,
  explainIssue,
  getAiSession,
  getIoPointsForProject,
  getProject,
  getQaIssue,
  listEquipment,
  listMemberships,
  listQaComments,
  listQaIssues,
  listTestCases,
  updateQaIssue,
  type QaIssue,
  type QaIssueInput,
} from "@/lib/api";
import { AI_DISCLAIMER, resultToText } from "@/lib/ai";
import { useRequireAuth } from "@/lib/auth";
import { QA_CATEGORIES, QA_SEVERITIES, QA_STATUSES, compareQaSeverity, qaNextStatuses } from "@/lib/phase5";

const CAN_WRITE = ["owner", "admin", "engineer", "qa"];
const CAN_DELETE = ["owner", "admin"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

/**
 * QA/QC (API_SPECIFICATION §26, DATABASE_SCHEMA §11.1). Issues with
 * the lifecycle open → in_progress → resolved → verified → closed
 * (plus rejected from open/in_progress, and the reopen moves
 * resolved → in_progress, verified → resolved; illegal → 422).
 * Comments thread on the issue detail. "Explain with AI" calls
 * POST /ai/explain-issue with the real issue_id; the result is
 * labelled AI-generated, unverified — advisory only. With no provider
 * configured the backend returns 422 provider_not_configured; without
 * AI consent it returns 422 ai_authorisation_required; a provider
 * failure mid-call returns a failed session whose error is shown —
 * all surfaced honestly.
 */
export default function QaQcPage({ params }: { params: Promise<{ id: string }> }) {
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
  const ioQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => getIoPointsForProject(projectId, orgId, 1, 100),
    queryKey: ["io-points", projectId, orgId, 1, 100],
  });
  const equipmentQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listEquipment(projectId, orgId, 1, 100),
    queryKey: ["equipment", projectId, orgId, 1, 100],
  });
  const testCasesQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listTestCases(projectId, orgId, 1, 100),
    queryKey: ["test-cases", projectId, orgId, 1, 100],
  });
  const membersQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => listMemberships(orgId as string, 1, 100),
    queryKey: ["memberships", orgId, 1, 100],
  });

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [status, setStatus] = useState("");
  const [severity, setSeverity] = useState("");
  const [category, setCategory] = useState("");
  const [assignee, setAssignee] = useState("");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState("created_at");
  const [sortDir, setSortDir] = useState("desc");
  const listQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listQaIssues(projectId, orgId, page, pageSize, {
        assigned_to: assignee || undefined,
        category: category || undefined,
        search: search.trim() || undefined,
        severity: severity || undefined,
        status: status || undefined,
      }),
    queryKey: ["qa-issues", projectId, orgId, page, pageSize, status, severity, category, assignee, search],
  });
  // The backend list takes no sort params (unknown params are
  // ignored), so sorting is client-side over the fetched page.
  const issues = [...(listQuery.data?.items ?? [])].sort((a, b) => {
    if (sortBy === "severity") {
      const bySeverity = compareQaSeverity(a.severity, b.severity);
      return sortDir === "asc" ? -bySeverity : bySeverity;
    }
    const byCreated = (a.created_at ?? "").localeCompare(b.created_at ?? "");
    return sortDir === "asc" ? byCreated : -byCreated;
  });

  // ---- create / edit form ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [formSeverity, setFormSeverity] = useState("minor");
  const [formCategory, setFormCategory] = useState("");
  const [relatedIoPointId, setRelatedIoPointId] = useState("");
  const [relatedEquipmentId, setRelatedEquipmentId] = useState("");
  const [relatedTestCaseId, setRelatedTestCaseId] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // ---- detail + comments + AI explain ----
  const [detailId, setDetailId] = useState<string | null>(null);
  const detailQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(detailId),
    queryFn: () => getQaIssue(projectId, detailId as string, orgId),
    queryKey: ["qa-issue", projectId, detailId, orgId],
  });
  const commentsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(detailId),
    queryFn: () => listQaComments(projectId, detailId as string, orgId, 1, 50),
    queryKey: ["qa-comments", projectId, detailId, orgId],
  });
  const [commentBody, setCommentBody] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [commentBusy, setCommentBusy] = useState(false);
  const [explainResult, setExplainResult] = useState<string | null>(null);
  const [explainStatus, setExplainStatus] = useState<string | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);
  const [explainBusy, setExplainBusy] = useState(false);

  function resetForm() {
    setEditingId(null);
    setReference("");
    setTitle("");
    setDescription("");
    setFormSeverity("minor");
    setFormCategory("");
    setRelatedIoPointId("");
    setRelatedEquipmentId("");
    setRelatedTestCaseId("");
    setAssignedTo("");
    setDueAt("");
    setFormError(null);
  }

  function startEdit(issue: QaIssue) {
    setEditingId(issue.id);
    setReference(issue.reference);
    setTitle(issue.title);
    setDescription(issue.description ?? "");
    setFormSeverity(issue.severity);
    setFormCategory(issue.category ?? "");
    setRelatedIoPointId(issue.related_io_point_id ?? "");
    setRelatedEquipmentId(issue.related_equipment_id ?? "");
    setRelatedTestCaseId(issue.related_test_case_id ?? "");
    setAssignedTo(issue.assigned_to ?? "");
    setDueAt(issue.due_at ? issue.due_at.slice(0, 10) : "");
    setFormError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!reference.trim() || !title.trim()) {
      setFormError("Reference and title are required.");
      return;
    }
    const input: QaIssueInput = {
      assigned_to: assignedTo || undefined,
      category: formCategory || undefined,
      description: description.trim() || undefined,
      due_at: dueAt ? new Date(`${dueAt}T00:00:00Z`).toISOString() : undefined,
      reference: reference.trim(),
      related_equipment_id: relatedEquipmentId || undefined,
      related_io_point_id: relatedIoPointId || undefined,
      related_test_case_id: relatedTestCaseId || undefined,
      severity: formSeverity,
      title: title.trim(),
    };
    setBusy(true);
    try {
      if (editingId) {
        // `reference` is create-only — the backend rejects it on PATCH
        // (extra='forbid' → 400), so it is never sent when editing.
        const patch: Partial<QaIssueInput> = { ...input };
        delete patch.reference;
        await updateQaIssue(projectId, editingId, patch, orgId);
      } else await createQaIssue(projectId, input, orgId);
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["qa-issues", projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(issue: QaIssue) {
    setActionError(null);
    try {
      await deleteQaIssue(projectId, issue.id, orgId);
      setConfirmDeleteId(null);
      if (detailId === issue.id) setDetailId(null);
      await queryClient.invalidateQueries({ queryKey: ["qa-issues", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  async function onTransition(issue: QaIssue, next: string) {
    setActionError(null);
    try {
      await updateQaIssue(projectId, issue.id, { status: next }, orgId);
      await queryClient.invalidateQueries({ queryKey: ["qa-issues", projectId] });
      await queryClient.invalidateQueries({ queryKey: ["qa-issue", projectId, issue.id] });
    } catch (cause) {
      // Illegal transitions surface the backend 422 here.
      setActionError(errorText(cause));
    }
  }

  async function onPostComment() {
    if (!detailId) return;
    setCommentError(null);
    if (!commentBody.trim()) {
      setCommentError("Write a comment first.");
      return;
    }
    setCommentBusy(true);
    try {
      await createQaComment(projectId, detailId, commentBody.trim(), orgId);
      setCommentBody("");
      await queryClient.invalidateQueries({ queryKey: ["qa-comments", projectId, detailId] });
    } catch (cause) {
      setCommentError(errorText(cause));
    } finally {
      setCommentBusy(false);
    }
  }

  async function onExplain(issue: QaIssue) {
    setExplainError(null);
    setExplainResult(null);
    setExplainStatus(null);
    setExplainBusy(true);
    try {
      const created = await explainIssue({ issue_id: issue.id, project_id: projectId }, orgId);
      setExplainStatus(created.status);
      // The convenience endpoint returns 202 with the session id; the
      // session runs inline, so fetch it for the result text.
      const session = await getAiSession(created.ai_session_id, orgId);
      setExplainStatus(session.status);
      if (session.status === "failed") {
        // A failure during/after a provider call returns the session as
        // `failed` with the provider error — show it honestly.
        setExplainError(
          session.error_message
            ? `AI explanation failed: ${session.error_message}`
            : "AI explanation failed — the provider call did not complete.",
        );
        setExplainResult(null);
        return;
      }
      const text = resultToText(session.result) ?? session.output_summary ?? null;
      setExplainResult(text);
      if (!text) {
        setExplainError(
          session.status === "completed"
            ? "The AI session completed but returned no explanation text."
            : `The AI session is ${session.status} — no explanation is available yet.`,
        );
      }
    } catch (cause) {
      // 422 provider_not_configured (no key) surfaces honestly here.
      setExplainError(errorText(cause));
    } finally {
      setExplainBusy(false);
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
  const memberName = (userId: string | null | undefined) => {
    if (!userId) return "—";
    const m = (membersQuery.data?.items ?? []).find((x) => x.user_id === userId);
    if (m?.user) return `${m.user.full_name} (${m.user.email})`;
    return userId;
  };
  const ioLabel = (ioId: string | null | undefined) => {
    if (!ioId) return "—";
    const p = (ioQuery.data?.items ?? []).find((x) => x.id === ioId);
    return p ? `${p.name}${p.tag ? ` (${p.tag})` : ""}` : ioId;
  };
  const equipmentLabel = (eqId: string | null | undefined) => {
    if (!eqId) return "—";
    const eq = (equipmentQuery.data?.items ?? []).find((x) => x.id === eqId);
    return eq ? `${eq.name}${eq.tag ? ` (${eq.tag})` : ""}` : eqId;
  };
  const testCaseLabel = (tcId: string | null | undefined) => {
    if (!tcId) return "—";
    const tc = (testCasesQuery.data?.items ?? []).find((x) => x.id === tcId);
    return tc ? `${tc.reference} — ${tc.title}` : tcId;
  };
  const detail = detailQuery.data;
  const comments = commentsQuery.data?.items ?? [];

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">QA / QC issues</h1>
      <p className="mt-1 text-sm text-slate-400">
        Quality issues for {project.name}: open → in progress → resolved → verified → closed.
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Issues ({listQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Assignment, status lifecycle, linkage to IO / equipment / test cases.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label="Search issues"
              className="w-56"
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search reference / title…"
              value={search}
            />
            <select
              aria-label="Filter by status"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              value={status}
            >
              <option value="">All statuses</option>
              {QA_STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <select
              aria-label="Filter by severity"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setSeverity(e.target.value);
                setPage(1);
              }}
              value={severity}
            >
              <option value="">All severities</option>
              {QA_SEVERITIES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <select
              aria-label="Filter by category"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setCategory(e.target.value);
                setPage(1);
              }}
              value={category}
            >
              <option value="">All categories</option>
              {QA_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select
              aria-label="Filter by assignee"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setAssignee(e.target.value);
                setPage(1);
              }}
              value={assignee}
            >
              <option value="">All assignees</option>
              {(membersQuery.data?.items ?? []).map((m) => (
                <option key={m.id} value={m.user_id}>{m.user ? `${m.user.full_name} (${m.user.email})` : m.user_id}</option>
              ))}
            </select>
            <select
              aria-label="Sort by"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setSortBy(e.target.value);
                setPage(1);
              }}
              value={sortBy}
            >
              <option value="severity">Sort: severity</option>
              <option value="created_at">Sort: created</option>
            </select>
            <select
              aria-label="Sort direction"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => setSortDir(e.target.value)}
              value={sortDir}
            >
              <option value="desc">Descending</option>
              <option value="asc">Ascending</option>
            </select>
          </div>
          {listQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load issues: {errorText(listQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {listQuery.isSuccess && issues.length === 0 && (
            <p className="text-sm text-slate-400">No QA/QC issues yet in this project.</p>
          )}
          {issues.map((issue) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={issue.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{issue.reference} — {issue.title}</span>
                  <span className="block text-xs text-slate-500">
                    severity: {issue.severity} · status: {issue.status}
                    {issue.category ? ` · ${issue.category}` : ""} · assignee: {memberName(issue.assigned_to)}
                    {issue.due_at ? ` · due ${issue.due_at.slice(0, 10)}` : ""}
                  </span>
                </span>
                <span className="flex gap-2">
                  <Badge variant="secondary">{issue.severity}</Badge>
                  <Badge variant="outline">{issue.status}</Badge>
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button onClick={() => setDetailId(detailId === issue.id ? null : issue.id)} size="sm" type="button" variant="outline">
                  {detailId === issue.id ? "Hide detail" : "Detail & comments"}
                </Button>
                {canWrite &&
                  qaNextStatuses(issue.status).map((next) => (
                    <Button key={next} onClick={() => void onTransition(issue, next)} size="sm" type="button" variant="outline">
                      Mark {next.replace("_", " ")}
                    </Button>
                  ))}
                {canWrite && (
                  <Button onClick={() => startEdit(issue)} size="sm" type="button" variant="outline">Edit</Button>
                )}
                {canDelete &&
                  (confirmDeleteId === issue.id ? (
                    <Button onClick={() => void onDelete(issue)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(issue.id)} size="sm" type="button" variant="destructive">Delete</Button>
                  ))}
              </div>
            </div>
          ))}
          {listQuery.isSuccess && listQuery.data && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={listQuery.data.page}
              pageSize={listQuery.data.page_size}
              totalItems={listQuery.data.total_items}
              totalPages={listQuery.data.total_pages}
            />
          )}

          {detailId && (
            <div className="rounded-md border border-slate-700 px-3 py-3 text-sm" role="region" aria-label="Issue detail">
              {detailQuery.isError && (
                <p className="text-sm text-amber-300" role="alert">
                  Could not load issue detail: {errorText(detailQuery.error)}
                </p>
              )}
              {detail && (
                <>
                  <p className="font-medium text-slate-100">
                    {detail.reference} — {detail.title}
                  </p>
                  {detail.description && <p className="mt-1 text-slate-300">{detail.description}</p>}
                  <p className="mt-1 text-xs text-slate-400">
                    Severity: {detail.severity} · Status: {detail.status}
                    {detail.category ? ` · Category: ${detail.category}` : ""} · Assignee: {memberName(detail.assigned_to)}
                    {detail.due_at ? ` · Due: ${detail.due_at.slice(0, 10)}` : ""}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Related IO point: {ioLabel(detail.related_io_point_id)} · equipment: {equipmentLabel(detail.related_equipment_id)} · test case: {testCaseLabel(detail.related_test_case_id)}
                  </p>
                  {canWrite && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {qaNextStatuses(detail.status).map((next) => (
                        <Button key={next} onClick={() => void onTransition(detail, next)} size="sm" type="button" variant="outline">
                          Mark {next.replace("_", " ")}
                        </Button>
                      ))}
                      <Button disabled={explainBusy} onClick={() => void onExplain(detail)} size="sm" type="button" variant="outline">
                        {explainBusy ? "Explaining…" : "Explain with AI"}
                      </Button>
                    </div>
                  )}
                  {explainError && <p className="mt-2 text-sm text-red-300" role="alert">{explainError}</p>}
                  {explainResult && (
                    <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2" role="status">
                      <p className="text-xs font-medium text-amber-200">
                        AI-generated, unverified — advisory only
                        {explainStatus ? ` (session ${explainStatus})` : ""}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-sm text-slate-200">{explainResult}</p>
                      <p className="mt-1 text-xs text-slate-400">{AI_DISCLAIMER}</p>
                    </div>
                  )}

                  <p className="mt-4 font-medium text-slate-200">Comments</p>
                  {commentsQuery.isError && (
                    <p className="mt-1 text-sm text-amber-300" role="alert">
                      Could not load comments: {errorText(commentsQuery.error)}
                    </p>
                  )}
                  {commentsQuery.isSuccess && comments.length === 0 && (
                    <p className="mt-1 text-xs text-slate-400">No comments yet.</p>
                  )}
                  <ul className="mt-1 space-y-2">
                    {comments.map((c) => (
                      <li className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={c.id}>
                        <p className="text-slate-200">{c.text}</p>
                        <p className="mt-1 text-xs text-slate-500">
                          {c.author_id ? memberName(c.author_id) : (c.created_by ?? "—")}
                          {c.created_at ? ` · ${c.created_at}` : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                  {canWrite && (
                    <div className="mt-2 space-y-2">
                      <label className="text-sm font-medium" htmlFor="qa-comment">Add a comment</label>
                      <textarea
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                        id="qa-comment"
                        onChange={(e) => setCommentBody(e.target.value)}
                        rows={3}
                        value={commentBody}
                      />
                      {commentError && <p className="text-sm text-red-300" role="alert">{commentError}</p>}
                      <Button disabled={commentBusy} onClick={() => void onPostComment()} size="sm" type="button">
                        {commentBusy ? "Posting…" : "Post comment"}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit issue" : "Add an issue"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="qa-reference">Reference *</label>
                  <Input id="qa-reference" onChange={(e) => setReference(e.target.value)} placeholder="e.g. QC-001" value={reference} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="qa-title">Title *</label>
                  <Input id="qa-title" onChange={(e) => setTitle(e.target.value)} value={title} />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <label className="text-sm font-medium" htmlFor="qa-description">Description</label>
                  <textarea
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="qa-description"
                    onChange={(e) => setDescription(e.target.value)}
                    rows={3}
                    value={description}
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="qa-severity">Severity</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="qa-severity"
                    onChange={(e) => setFormSeverity(e.target.value)}
                    value={formSeverity}
                  >
                    {QA_SEVERITIES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="qa-category">Category</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="qa-category"
                    onChange={(e) => setFormCategory(e.target.value)}
                    value={formCategory}
                  >
                    <option value="">— none —</option>
                    {QA_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="qa-io-point">Related IO point (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="qa-io-point"
                    onChange={(e) => setRelatedIoPointId(e.target.value)}
                    value={relatedIoPointId}
                  >
                    <option value="">— none —</option>
                    {(ioQuery.data?.items ?? []).map((p) => (
                      <option key={p.id} value={p.id}>{p.name}{p.tag ? ` (${p.tag})` : ""}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="qa-equipment">Related equipment (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="qa-equipment"
                    onChange={(e) => setRelatedEquipmentId(e.target.value)}
                    value={relatedEquipmentId}
                  >
                    <option value="">— none —</option>
                    {(equipmentQuery.data?.items ?? []).map((eq) => (
                      <option key={eq.id} value={eq.id}>{eq.name}{eq.tag ? ` (${eq.tag})` : ""}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="qa-test-case">Related test case (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="qa-test-case"
                    onChange={(e) => setRelatedTestCaseId(e.target.value)}
                    value={relatedTestCaseId}
                  >
                    <option value="">— none —</option>
                    {(testCasesQuery.data?.items ?? []).map((tc) => (
                      <option key={tc.id} value={tc.id}>{tc.reference} — {tc.title}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="qa-assignee">Assignee (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="qa-assignee"
                    onChange={(e) => setAssignedTo(e.target.value)}
                    value={assignedTo}
                  >
                    <option value="">— unassigned —</option>
                    {(membersQuery.data?.items ?? []).map((m) => (
                      <option key={m.id} value={m.user_id}>{m.user ? `${m.user.full_name} (${m.user.email})` : m.user_id}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="qa-due">Due date (optional)</label>
                  <Input id="qa-due" onChange={(e) => setDueAt(e.target.value)} type="date" value={dueAt} />
                </div>
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add issue"}</Button>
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
