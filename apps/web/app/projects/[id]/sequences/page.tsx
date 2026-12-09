"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useState } from "react";
import { AiGeneratedBadge, DraftBanner, UnverifiedNotice } from "@/components/ai-labels";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  approveControlSequence,
  ApiError,
  createControlSequence,
  createSequenceVersion,
  deleteControlSequence,
  draftControlSequence,
  getProject,
  listControlSequences,
  listDocuments,
  listSystems,
  updateControlSequence,
  type ControlSequence,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];
const CAN_APPROVE = ["owner", "admin", "engineer"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

function statusBadge(status: string) {
  if (status === "approved") return <Badge variant="success">approved</Badge>;
  if (status === "superseded") return <Badge variant="secondary">superseded</Badge>;
  if (status === "in_review") return <Badge variant="warning">in review</Badge>;
  if (status === "archived") return <Badge variant="secondary">archived</Badge>;
  return <Badge variant="outline">draft</Badge>;
}

/**
 * Control sequences — SDS / SOO (Phase 3). List with version + status,
 * create/edit, version history, human approval (records the approver),
 * and AI drafting via the dedicated draft endpoint. Drafts always carry
 * a visible DRAFT label; AI-drafted content is labelled unverified and
 * must never be deployed to live equipment.
 *
 * AI drafting runs through POST .../control-sequences/draft, which
 * creates the sequence directly (ai_generated=true, status draft) and
 * returns it with the session. Local drafting is NOT offered for
 * control logic: with no provider configured the endpoint returns 422
 * provider_not_configured, and this page says so honestly instead of
 * faking a draft.
 */
export default function SequencesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);
  const canApprove = auth.activeRole !== null && CAN_APPROVE.includes(auth.activeRole);

  const projectQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProject(projectId, orgId),
    queryKey: ["project", projectId, orgId],
  });

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [typeFilter, setTypeFilter] = useState("");
  const seqQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listControlSequences(projectId, orgId, page, pageSize, {
        sequence_type: typeFilter || undefined,
      }),
    queryKey: ["sequences", projectId, orgId, page, pageSize, typeFilter],
  });

  const systemsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listSystems(projectId, orgId, 1, 100),
    queryKey: ["systems", projectId, orgId, 1, 100],
  });
  const documentsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listDocuments(orgId, 1, 100, { project_id: projectId }),
    queryKey: ["documents", orgId, projectId],
  });

  // ---- selected sequence + version history ----
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = (seqQuery.data?.items ?? []).find((s) => s.id === selectedId) ?? null;
  const versionsQuery = useQuery({
    enabled: Boolean(selected),
    queryFn: () =>
      listControlSequences(projectId, orgId, 1, 100, { search: selected?.reference ?? "" }),
    queryKey: ["sequence-versions", projectId, orgId, selected?.reference],
  });
  const versions = (versionsQuery.data?.items ?? [])
    .filter((s) => s.reference === selected?.reference)
    .sort((a, b) => b.version - a.version);

  // ---- create / edit ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [title, setTitle] = useState("");
  const [sequenceType, setSequenceType] = useState("soo");
  const [systemId, setSystemId] = useState("");
  const [sourceDocId, setSourceDocId] = useState("");
  const [content, setContent] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setReference("");
    setTitle("");
    setSequenceType("soo");
    setSystemId("");
    setSourceDocId("");
    setContent("");
  }

  function startEdit(s: ControlSequence) {
    setEditingId(s.id);
    setReference(s.reference);
    setTitle(s.title);
    setSequenceType(s.sequence_type);
    setSystemId(s.system_id ?? "");
    setSourceDocId(s.source_document_id ?? "");
    setContent(s.content);
    setFormError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      if (editingId) {
        await updateControlSequence(projectId, editingId, { content, title: title.trim() }, orgId);
      } else {
        await createControlSequence(
          projectId,
          {
            content,
            reference: reference.trim(),
            sequence_type: sequenceType,
            source_document_id: sourceDocId || undefined,
            system_id: systemId || undefined,
            title: title.trim(),
          },
          orgId,
        );
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["sequences", projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onNewVersion(s: ControlSequence) {
    setActionError(null);
    try {
      const next = await createSequenceVersion(projectId, s.id, orgId);
      setSelectedId(next.id);
      await queryClient.invalidateQueries({ queryKey: ["sequences", projectId] });
      await queryClient.invalidateQueries({ queryKey: ["sequence-versions", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  async function onApprove(s: ControlSequence) {
    setActionError(null);
    try {
      await approveControlSequence(projectId, s.id, undefined, orgId);
      await queryClient.invalidateQueries({ queryKey: ["sequences", projectId] });
      await queryClient.invalidateQueries({ queryKey: ["sequence-versions", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  async function onDelete(s: ControlSequence) {
    setActionError(null);
    try {
      await deleteControlSequence(projectId, s.id, orgId);
      setConfirmDeleteId(null);
      if (selectedId === s.id) setSelectedId(null);
      await queryClient.invalidateQueries({ queryKey: ["sequences", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  // ---- AI draft (dedicated draft endpoint → creates the sequence) ----
  const [draftPrompt, setDraftPrompt] = useState("");
  const [draftSystemId, setDraftSystemId] = useState("");
  const [draftDocId, setDraftDocId] = useState("");
  const [draftAuthorised, setDraftAuthorised] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftCreated, setDraftCreated] = useState<ControlSequence | null>(null);
  const [draftSessionId, setDraftSessionId] = useState<string | null>(null);

  async function onDraft(e: React.FormEvent) {
    e.preventDefault();
    setDraftError(null);
    setDraftCreated(null);
    setDraftSessionId(null);
    setDraftBusy(true);
    try {
      const res = await draftControlSequence(
        projectId,
        {
          authorised_to_send_externally: draftAuthorised,
          context: draftPrompt.trim() || undefined,
          reference: reference.trim(),
          sequence_type: sequenceType,
          source_document_id: draftDocId || undefined,
          system_id: draftSystemId || undefined,
          title: title.trim(),
        },
        orgId,
      );
      setDraftSessionId(res.ai_session_id);
      if (res.sequence) {
        setDraftCreated(res.sequence);
        setSelectedId(res.sequence.id);
      }
      await queryClient.invalidateQueries({ queryKey: ["sequences", projectId] });
    } catch (cause) {
      setDraftError(errorText(cause));
    } finally {
      setDraftBusy(false);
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
  const items = seqQuery.data?.items ?? [];
  const isAiDraft = (s: ControlSequence) => s.ai_generated === true;

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">Control sequences — SDS / SOO</h1>
      <p className="mt-1 text-sm text-slate-400">
        Sequences of operation for {project.name}. Approved sequences are never edited in place —
        create a new version instead. AI drafts are always labelled DRAFT and unverified.
      </p>

      {canWrite && (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Generate an AI draft</CardTitle>
            <CardDescription>
              Drafts a sequence through the AI gateway and saves it directly as a DRAFT
              (ai_generated, unverified) — it must be approved by a human before use. Local
              drafting is not offered for control logic: with no AI provider configured the
              gateway refuses (422 provider_not_configured) instead of faking a draft.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form className="space-y-4" onSubmit={onDraft}>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="draft-reference">Reference</label>
                  <Input id="draft-reference" onChange={(e) => setReference(e.target.value)} placeholder="SEQ-AHU-01" required value={reference} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="draft-title">Title</label>
                  <Input id="draft-title" onChange={(e) => setTitle(e.target.value)} required value={title} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="draft-type">Type</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="draft-type"
                    onChange={(e) => setSequenceType(e.target.value)}
                    value={sequenceType}
                  >
                    <option value="soo">SOO — Sequence of Operation</option>
                    <option value="sds">SDS — Sequence Description</option>
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="draft-system">System (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="draft-system"
                    onChange={(e) => setDraftSystemId(e.target.value)}
                    value={draftSystemId}
                  >
                    <option value="">— none —</option>
                    {(systemsQuery.data?.items ?? []).map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="draft-document">Source document (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="draft-document"
                    onChange={(e) => setDraftDocId(e.target.value)}
                    value={draftDocId}
                  >
                    <option value="">— none —</option>
                    {(documentsQuery.data?.items ?? []).map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="draft-prompt">What should the sequence cover?</label>
                <textarea
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                  id="draft-prompt"
                  onChange={(e) => setDraftPrompt(e.target.value)}
                  placeholder="e.g. AHU start/stop, supply-air temperature control and frost protection."
                  required
                  rows={3}
                  value={draftPrompt}
                />
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input
                  checked={draftAuthorised}
                  className="mt-0.5"
                  onChange={(e) => setDraftAuthorised(e.target.checked)}
                  type="checkbox"
                />
                <span>
                  I authorise sending this content to an external AI provider for this request
                  (only needed when the organisation consent is off and an external provider is used).
                </span>
              </label>
              {draftError && <p className="text-sm text-red-300" role="alert">{draftError}</p>}
              <Button disabled={draftBusy} type="submit">{draftBusy ? "Drafting…" : "Generate AI draft"}</Button>
            </form>
            {draftCreated && (
              <div className="space-y-3 border-t border-slate-800 pt-4" role="status">
                <DraftBanner aiGenerated />
                <p className="text-sm text-slate-300">
                  Draft created: {draftCreated.reference} — {draftCreated.title} (v{draftCreated.version}).
                  See it in the list below, labelled DRAFT / AI-generated.
                  {draftSessionId && (
                    <> Drafting session: <Link className="text-sky-400 hover:underline" href={`/ai/sessions/${draftSessionId}`}>{draftSessionId.slice(0, 8)}…</Link></>
                  )}
                </p>
                <pre className="whitespace-pre-wrap break-words rounded-md bg-slate-900 px-3 py-2 text-sm text-slate-200">{draftCreated.content}</pre>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Sequences ({seqQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Version and approval status for each sequence. Select one to view it.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <select
            aria-label="Filter by type"
            className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setPage(1);
            }}
            value={typeFilter}
          >
            <option value="">SDS + SOO</option>
            <option value="sds">SDS only</option>
            <option value="soo">SOO only</option>
          </select>
          {seqQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load sequences: {errorText(seqQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {seqQuery.isSuccess && items.length === 0 && (
            <p className="text-sm text-slate-400">No sequences yet in this project.</p>
          )}
          {items.map((s) => (
            <div
              className={`rounded-md border px-3 py-2 text-sm ${selectedId === s.id ? "border-sky-500" : "border-slate-800"}`}
              key={s.id}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  className="text-left"
                  onClick={() => setSelectedId(selectedId === s.id ? null : s.id)}
                  type="button"
                >
                  <span className="font-medium text-slate-100">
                    {s.reference} — {s.title} <span className="text-slate-500">· v{s.version} · {s.sequence_type.toUpperCase()}</span>
                  </span>
                  <span className="block text-xs text-slate-500">
                    {s.approved_by ? `approved ${s.approved_at ?? ""}` : "not approved"}
                    {s.ai_session_id && <> · AI session <span className="font-mono">{s.ai_session_id.slice(0, 8)}…</span></>}
                  </span>
                </button>
                <span className="flex items-center gap-2">
                  {statusBadge(s.status)}
                  {s.status === "draft" && <Badge variant="warning">DRAFT</Badge>}
                  {isAiDraft(s) && <AiGeneratedBadge />}
                </span>
              </div>
              {selectedId === s.id && (
                <div className="mt-3 space-y-3 border-t border-slate-800 pt-3">
                  {s.status === "draft" && <DraftBanner aiGenerated={isAiDraft(s)} />}
                  <pre className="whitespace-pre-wrap break-words rounded-md bg-slate-900 px-3 py-2 text-sm text-slate-200">{s.content}</pre>
                  {versions.length > 1 && (
                    <div>
                      <p className="text-sm font-medium text-slate-200">Version history ({s.reference})</p>
                      <ul className="mt-1 space-y-1 text-xs text-slate-400">
                        {versions.map((v) => (
                          <li key={v.id}>
                            v{v.version} — {v.status}
                            {v.approved_by ? ` · approved ${v.approved_at ?? ""}` : ""} ·{" "}
                            <button className="text-sky-400 hover:underline" onClick={() => setSelectedId(v.id)} type="button">
                              view
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {canWrite && s.status === "draft" && (
                      <Button onClick={() => startEdit(s)} size="sm" type="button" variant="outline">Edit draft</Button>
                    )}
                    {canWrite && (
                      <Button onClick={() => void onNewVersion(s)} size="sm" type="button" variant="outline">New version</Button>
                    )}
                    {canApprove && s.status !== "approved" && (
                      <Button onClick={() => void onApprove(s)} size="sm" type="button">Approve</Button>
                    )}
                    {canDelete &&
                      (confirmDeleteId === s.id ? (
                        <Button onClick={() => void onDelete(s)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                      ) : (
                        <Button onClick={() => setConfirmDeleteId(s.id)} size="sm" type="button" variant="destructive">Delete</Button>
                      ))}
                  </div>
                  {s.status === "approved" && (
                    <p className="text-xs text-slate-500">
                      Approved sequences are not edited in place — use “New version” to change one.
                    </p>
                  )}
                </div>
              )}
            </div>
          ))}
          {seqQuery.isSuccess && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={seqQuery.data.page}
              pageSize={seqQuery.data.page_size}
              totalItems={seqQuery.data.total_items}
              totalPages={seqQuery.data.total_pages}
            />
          )}
          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit draft sequence" : "Add a sequence"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="seq-reference">Reference</label>
                  <Input disabled={Boolean(editingId)} id="seq-reference" onChange={(e) => setReference(e.target.value)} placeholder="SEQ-AHU-01" required value={reference} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="seq-title">Title</label>
                  <Input id="seq-title" onChange={(e) => setTitle(e.target.value)} required value={title} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="seq-type">Type</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    disabled={Boolean(editingId)}
                    id="seq-type"
                    onChange={(e) => setSequenceType(e.target.value)}
                    value={sequenceType}
                  >
                    <option value="soo">SOO — Sequence of Operation</option>
                    <option value="sds">SDS — Sequence Description</option>
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="seq-system">System (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    disabled={Boolean(editingId)}
                    id="seq-system"
                    onChange={(e) => setSystemId(e.target.value)}
                    value={systemId}
                  >
                    <option value="">— none —</option>
                    {(systemsQuery.data?.items ?? []).map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="seq-source">Source document (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    disabled={Boolean(editingId)}
                    id="seq-source"
                    onChange={(e) => setSourceDocId(e.target.value)}
                    value={sourceDocId}
                  >
                    <option value="">— none —</option>
                    {(documentsQuery.data?.items ?? []).map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="seq-content">Content</label>
                <textarea
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                  id="seq-content"
                  onChange={(e) => setContent(e.target.value)}
                  required
                  rows={8}
                  value={content}
                />
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add sequence"}</Button>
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
