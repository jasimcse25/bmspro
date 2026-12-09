"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useEffect, useState } from "react";
import { AiGeneratedBadge, UnverifiedNotice } from "@/components/ai-labels";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  extractFindings,
  extractionSummary,
  isAuthorisationRequiredError,
  sessionOutputLabel,
  sessionPollIntervalMs,
} from "@/lib/ai";
import {
  ApiError,
  createRequirement,
  deleteRequirement,
  extractRequirements,
  getAiSession,
  getProject,
  listDocuments,
  listRequirements,
  rejectRequirement,
  reviewRequirements,
  updateRequirement,
  verifyRequirement,
  type Requirement,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_VERIFY = ["owner", "admin", "qa"];
const CAN_DELETE = ["owner", "admin"];
const CATEGORIES = ["functional", "performance", "safety", "interface", "other"];
const PRIORITIES = ["critical", "high", "medium", "low"];
const STATUSES = ["draft", "in_review", "approved", "implemented", "verified", "rejected"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

function statusBadge(status: string) {
  if (status === "verified") return <Badge variant="success">verified</Badge>;
  if (status === "approved") return <Badge variant="success">approved</Badge>;
  if (status === "rejected") return <Badge variant="destructive">rejected</Badge>;
  if (status === "implemented") return <Badge variant="secondary">implemented</Badge>;
  if (status === "in_review") return <Badge variant="warning">in review</Badge>;
  return <Badge variant="outline">draft</Badge>;
}

/**
 * Requirements (Phase 3): extracted requirements with source document,
 * category, confidence (shown when the backend returns it), AI-extracted
 * badge + unverified label; human verify / reject; extract-from-document
 * (analyse-document) and advisory review-requirements.
 *
 * Review findings are advisory only — they never change a requirement's
 * status; the UI says so wherever findings are shown.
 */
export default function RequirementsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canVerify = auth.activeRole !== null && CAN_VERIFY.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);

  const projectQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProject(projectId, orgId),
    queryKey: ["project", projectId, orgId],
  });

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [statusFilter, setStatusFilter] = useState("");
  const [aiOnly, setAiOnly] = useState(false);
  const reqQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listRequirements(projectId, orgId, page, pageSize, {
        ai_extracted: aiOnly || undefined,
        status: statusFilter || undefined,
      }),
    queryKey: ["requirements", projectId, orgId, page, pageSize, statusFilter, aiOnly],
  });

  const documentsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listDocuments(orgId, 1, 100, { project_id: projectId }),
    queryKey: ["documents", orgId, projectId],
  });

  // ---- extract from document (analyse-document → AI session) ----
  const [extractDocId, setExtractDocId] = useState("");
  const [extractSessionId, setExtractSessionId] = useState<string | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractNeedsConsent, setExtractNeedsConsent] = useState(false);
  const [extractBusy, setExtractBusy] = useState(false);
  const extractSessionQuery = useQuery({
    enabled: Boolean(extractSessionId),
    queryFn: () => getAiSession(extractSessionId as string, orgId),
    queryKey: ["ai-session", extractSessionId, orgId],
    refetchInterval: (query) => sessionPollIntervalMs(query.state.data?.status),
  });
  const extractSession = extractSessionQuery.data;
  const extractSummary = extractSession?.status === "completed"
    ? extractionSummary(extractSession.result)
    : null;
  useEffect(() => {
    if (extractSession?.status === "completed") {
      void queryClient.invalidateQueries({ queryKey: ["requirements", projectId] });
    }
  }, [extractSession?.status, projectId, queryClient]);

  async function onExtract(e: React.FormEvent) {
    e.preventDefault();
    if (!extractDocId) return;
    setExtractError(null);
    setExtractNeedsConsent(false);
    setExtractBusy(true);
    try {
      const res = await extractRequirements(projectId, extractDocId, {}, orgId);
      setExtractSessionId(res.ai_session_id);
    } catch (cause) {
      if (isAuthorisationRequiredError(cause)) {
        setExtractNeedsConsent(true);
      } else {
        setExtractError(errorText(cause));
      }
    } finally {
      setExtractBusy(false);
    }
  }

  // ---- review requirements (advisory findings) ----
  const [reviewSessionId, setReviewSessionId] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const reviewSessionQuery = useQuery({
    enabled: Boolean(reviewSessionId),
    queryFn: () => getAiSession(reviewSessionId as string, orgId),
    queryKey: ["ai-session", reviewSessionId, orgId],
    refetchInterval: (query) => sessionPollIntervalMs(query.state.data?.status),
  });
  const reviewSession = reviewSessionQuery.data;
  const reviewFindings = extractFindings(reviewSession?.result);

  async function onReview() {
    setReviewError(null);
    setReviewBusy(true);
    try {
      const res = await reviewRequirements(projectId, undefined, orgId);
      setReviewSessionId(res.ai_session_id);
    } catch (cause) {
      setReviewError(errorText(cause));
    } finally {
      setReviewBusy(false);
    }
  }

  // ---- create / edit / verify / reject / delete ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("functional");
  const [priority, setPriority] = useState("medium");
  const [sourceDocId, setSourceDocId] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setReference("");
    setTitle("");
    setDescription("");
    setCategory("functional");
    setPriority("medium");
    setSourceDocId("");
  }

  function startEdit(r: Requirement) {
    setEditingId(r.id);
    setReference(r.reference);
    setTitle(r.title);
    setDescription(r.description ?? "");
    setCategory(r.category ?? "functional");
    setPriority(r.priority ?? "medium");
    setSourceDocId(r.source_document_id ?? "");
    setFormError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      if (editingId) {
        // PATCH accepts only title/description/category/priority/status
        // (RequirementUpdate, extra="forbid") — reference and source
        // document cannot be changed in place.
        await updateRequirement(
          projectId,
          editingId,
          {
            category,
            description: description.trim() || undefined,
            priority,
            title: title.trim(),
          },
          orgId,
        );
      } else {
        await createRequirement(
          projectId,
          {
            category,
            description: description.trim() || undefined,
            priority,
            reference: reference.trim(),
            source_document_id: sourceDocId || undefined,
            title: title.trim(),
          },
          orgId,
        );
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["requirements", projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onVerify(r: Requirement) {
    setActionError(null);
    try {
      await verifyRequirement(projectId, r.id, undefined, orgId);
      await queryClient.invalidateQueries({ queryKey: ["requirements", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  async function onReject(r: Requirement) {
    setActionError(null);
    try {
      // Dedicated endpoint — a bare PATCH of status to "rejected" is a
      // 400 on the real backend ("Use /verify or /reject").
      await rejectRequirement(projectId, r.id, undefined, orgId);
      await queryClient.invalidateQueries({ queryKey: ["requirements", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  async function onDelete(r: Requirement) {
    setActionError(null);
    try {
      await deleteRequirement(projectId, r.id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["requirements", projectId] });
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
  const items = reqQuery.data?.items ?? [];
  const docName = (docId: string | null | undefined) =>
    (documentsQuery.data?.items ?? []).find((d) => d.id === docId)?.name ?? docId ?? "—";

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">Requirements</h1>
      <p className="mt-1 text-sm text-slate-400">
        Requirements for {project.name}. AI-extracted requirements are unverified until a human
        reviews them — verifying records the reviewer.
      </p>

      {canWrite && (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Extract from document</CardTitle>
            <CardDescription>
              Runs document analysis through the AI gateway. If no AI provider is configured the
              gateway extracts locally — those results are labelled “local extraction, no AI
              provider”, never as AI output.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="flex flex-wrap items-end gap-3" onSubmit={onExtract}>
              <div className="min-w-64 flex-1 space-y-2">
                <label className="text-sm font-medium" htmlFor="extract-document">Document</label>
                <select
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                  id="extract-document"
                  onChange={(e) => setExtractDocId(e.target.value)}
                  required
                  value={extractDocId}
                >
                  <option value="">— pick a document —</option>
                  {(documentsQuery.data?.items ?? []).map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
              <Button disabled={extractBusy} type="submit">{extractBusy ? "Starting…" : "Extract from document"}</Button>
            </form>
            {extractError && <p className="mt-3 text-sm text-red-300" role="alert">{extractError}</p>}
            {extractNeedsConsent && (
              <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200" role="alert">
                <strong>Authorisation required.</strong> Extracting this document would send its
                content to an external AI provider and the organisation consent is off.{" "}
                <strong>No provider call was made.</strong> An owner/admin can enable consent in{" "}
                <Link className="text-sky-400 hover:underline" href="/settings">Settings</Link>,
                or start the extraction from the{" "}
                <Link className="text-sky-400 hover:underline" href="/ai">AI Gateway</Link> with
                the per-request authorisation ticked.
              </div>
            )}
            {extractSession && (
              <>
                <p className="mt-3 text-sm text-slate-300" role="status">
                  Extraction session{" "}
                  <Link className="text-sky-400 hover:underline" href={`/ai/sessions/${extractSession.id}`}>
                    {extractSession.status}
                  </Link>
                  {extractSession.status === "completed" && (
                    <> — {sessionOutputLabel(extractSession)}. New requirements appear in the list below, all unverified.</>
                  )}
                  {extractSession.status === "failed" && extractSession.error_message && (
                    <> — {extractSession.error_message}</>
                  )}
                </p>
                {extractSummary && (
                  <p className="mt-2 text-sm text-slate-300">
                    Extraction complete — {extractSummary.count ?? extractSummary.requirementsCreated.length} draft
                    requirement(s) created
                    {extractSummary.extractionMode === "local" ? " by local extraction (no AI provider)" : " by the AI provider"}.
                    The saved requirements are listed below.
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}

      {canWrite && (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Review requirements</CardTitle>
            <CardDescription>
              Asks the gateway for advisory findings on this project&apos;s requirements (gaps,
              conflicts, ambiguities). Findings are advisory only — they do{" "}
              <strong>not</strong> change any requirement&apos;s status.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button disabled={reviewBusy} onClick={() => void onReview()} type="button">
              {reviewBusy ? "Starting…" : "Review requirements"}
            </Button>
            {reviewError && <p className="mt-3 text-sm text-red-300" role="alert">{reviewError}</p>}
            {reviewSession && (
              <p className="mt-3 text-sm text-slate-300" role="status">
                Review session{" "}
                <Link className="text-sky-400 hover:underline" href={`/ai/sessions/${reviewSession.id}`}>
                  {reviewSession.status}
                </Link>
                {reviewSession.status === "completed" && reviewFindings.length === 0 && " — no findings returned."}
              </p>
            )}
            {reviewFindings.length > 0 && (
              <div className="mt-3 space-y-2">
                <p className="text-sm text-slate-400">
                  Advisory findings — these do not change any requirement&apos;s status.
                </p>
                {reviewFindings.map((f, i) => (
                  <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={i}>
                    {f.severity && <Badge className="mr-2" variant="outline">{f.severity}</Badge>}
                    {f.message}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Requirements ({reqQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Source document, category and review state for each requirement.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-3">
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
            <label className="flex items-center gap-2 text-sm">
              <input
                checked={aiOnly}
                onChange={(e) => {
                  setAiOnly(e.target.checked);
                  setPage(1);
                }}
                type="checkbox"
              />
              AI-extracted only
            </label>
          </div>
          {reqQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load requirements: {errorText(reqQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {reqQuery.isSuccess && items.length === 0 && (
            <p className="text-sm text-slate-400">No requirements yet in this project.</p>
          )}
          {items.map((r) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={r.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{r.reference} — {r.title}</span>
                  <span className="block text-xs text-slate-500">
                    {r.category ?? "no category"} · {r.priority ?? "no priority"}
                    {r.confidence !== undefined && r.confidence !== null && ` · confidence ${Math.round(r.confidence * 100)}%`} · source:{" "}
                    {r.source_document_id ? (
                      <Link className="text-sky-400 hover:underline" href={`/documents/${r.source_document_id}`}>
                        {docName(r.source_document_id)}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  {statusBadge(r.status)}
                  {r.ai_extracted ? <AiGeneratedBadge local={false} /> : null}
                  {r.verified_by && (
                    <Badge variant="secondary">verified {r.verified_at ? `· ${r.verified_at}` : ""}</Badge>
                  )}
                </span>
              </div>
              {r.description && <p className="mt-1 text-slate-400">{r.description}</p>}
              {r.ai_extracted && (
                <p className="mt-1 text-xs text-amber-200">
                  Unverified — AI-generated, needs human review. {r.ai_session_id && (
                    <>Extracted by session <Link className="text-sky-400 hover:underline" href={`/ai/sessions/${r.ai_session_id}`}>{r.ai_session_id.slice(0, 8)}…</Link></>
                  )}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                {canVerify && r.status !== "verified" && (
                  <Button onClick={() => void onVerify(r)} size="sm" type="button">Verify</Button>
                )}
                {canWrite && r.status !== "rejected" && (
                  <Button onClick={() => void onReject(r)} size="sm" type="button" variant="outline">Reject</Button>
                )}
                {canWrite && (
                  <Button onClick={() => startEdit(r)} size="sm" type="button" variant="outline">Edit</Button>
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
          {reqQuery.isSuccess && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={reqQuery.data.page}
              pageSize={reqQuery.data.page_size}
              totalItems={reqQuery.data.total_items}
              totalPages={reqQuery.data.total_pages}
            />
          )}
          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit requirement" : "Add a requirement"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="req-reference">Reference</label>
                  <Input id="req-reference" onChange={(e) => setReference(e.target.value)} placeholder="REQ-001" required value={reference} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="req-title">Title</label>
                  <Input id="req-title" onChange={(e) => setTitle(e.target.value)} required value={title} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="req-category">Category</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="req-category"
                    onChange={(e) => setCategory(e.target.value)}
                    value={category}
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="req-priority">Priority</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="req-priority"
                    onChange={(e) => setPriority(e.target.value)}
                    value={priority}
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="req-source">Source document (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="req-source"
                    onChange={(e) => setSourceDocId(e.target.value)}
                    value={sourceDocId}
                  >
                    <option value="">— none —</option>
                    {(documentsQuery.data?.items ?? []).map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="req-description">Description (optional)</label>
                  <Input id="req-description" onChange={(e) => setDescription(e.target.value)} value={description} />
                </div>
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add requirement"}</Button>
                {editingId && (
                  <Button onClick={resetForm} type="button" variant="ghost">Cancel edit</Button>
                )}
              </div>
            </form>
          )}
        </CardContent>
      </Card>
      <div className="mt-6">
        <UnverifiedNotice />
      </div>
    </div>
  );
}
