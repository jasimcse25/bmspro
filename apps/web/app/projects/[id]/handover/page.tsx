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
  createHandoverPackage,
  deleteHandoverPackage,
  getHandoverManifestCsvUrl,
  getHandoverManifestUrl,
  getHandoverPackage,
  getProject,
  listDocuments,
  listHandoverPackages,
  signOffHandoverPackage,
  updateHandoverPackage,
  type HandoverChecklistItem,
  type HandoverPackage,
  type HandoverPackageInput,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { formatMissingItem } from "@/lib/phase5";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];
/** Sign-off roles (API §27): owner, admin. */
const CAN_SIGN_OFF = ["owner", "admin"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

/**
 * Handover (API_SPECIFICATION §27, DATABASE_SCHEMA §11.2). Packages
 * with a checklist and linked documents, backend-computed readiness
 * (returned inline on every package GET as readiness: {ready,
 * missing}), and owner/admin sign-off. Sign-off requires status
 * `ready` — the UI moves the package there with a "Mark ready" PATCH
 * (only when the backend reports ready). The manifest download is a
 * real backend download: GET .../manifest (JSON) and
 * GET .../manifest.csv.
 */
export default function HandoverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);
  const canSignOff = auth.activeRole !== null && CAN_SIGN_OFF.includes(auth.activeRole);

  const projectQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProject(projectId, orgId),
    queryKey: ["project", projectId, orgId],
  });
  const documentsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listDocuments(orgId, 1, 100, { project_id: projectId }),
    queryKey: ["documents", projectId, orgId, 1, 100],
  });

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const listQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listHandoverPackages(projectId, orgId, page, pageSize, {
        search: search.trim() || undefined,
        status: status || undefined,
      }),
    queryKey: ["handover-packages", projectId, orgId, page, pageSize, status, search],
  });
  const packages = listQuery.data?.items ?? [];

  // ---- create / edit form ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [checklist, setChecklist] = useState<HandoverChecklistItem[]>([{ done: false, item: "" }]);
  const [selectedDocs, setSelectedDocs] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // ---- detail + readiness ----
  const [detailId, setDetailId] = useState<string | null>(null);
  const detailQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(detailId),
    queryFn: () => getHandoverPackage(projectId, detailId as string, orgId),
    queryKey: ["handover-package", projectId, detailId, orgId],
  });
  const [signOffNote, setSignOffNote] = useState("");
  const [signOffBusy, setSignOffBusy] = useState(false);
  const [markReadyBusy, setMarkReadyBusy] = useState(false);

  function resetForm() {
    setEditingId(null);
    setName("");
    setNotes("");
    setChecklist([{ done: false, item: "" }]);
    setSelectedDocs([]);
    setFormError(null);
  }

  function startEdit(pkg: HandoverPackage) {
    setEditingId(pkg.id);
    setName(pkg.name);
    setNotes(pkg.notes ?? "");
    setChecklist(
      pkg.checklist && pkg.checklist.length > 0
        ? pkg.checklist.map((c) => ({ done: c.done, done_at: c.done_at, done_by: c.done_by, item: c.item }))
        : [{ done: false, item: "" }],
    );
    setSelectedDocs(pkg.document_ids ?? []);
    setFormError(null);
  }

  function setChecklistItem(index: number, patch: Partial<HandoverChecklistItem>) {
    setChecklist((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setFormError("Name is required.");
      return;
    }
    const items = checklist
      .map((c) => ({ ...c, item: c.item.trim() }))
      .filter((c) => c.item !== "");
    const input: HandoverPackageInput = {
      checklist: items,
      document_ids: selectedDocs,
      name: name.trim(),
      notes: notes.trim() || undefined,
    };
    setBusy(true);
    try {
      if (editingId) await updateHandoverPackage(projectId, editingId, input, orgId);
      else await createHandoverPackage(projectId, input, orgId);
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["handover-packages", projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(pkg: HandoverPackage) {
    setActionError(null);
    try {
      await deleteHandoverPackage(projectId, pkg.id, orgId);
      setConfirmDeleteId(null);
      if (detailId === pkg.id) setDetailId(null);
      await queryClient.invalidateQueries({ queryKey: ["handover-packages", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  async function onToggleDetailChecklist(pkg: HandoverPackage, index: number, done: boolean) {
    setActionError(null);
    const items = (pkg.checklist ?? []).map((c, i) => (i === index ? { ...c, done } : c));
    try {
      await updateHandoverPackage(projectId, pkg.id, { checklist: items }, orgId);
      await queryClient.invalidateQueries({ queryKey: ["handover-package", projectId, pkg.id] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  /** Move the package to status `ready` (PATCH) — the gate before sign-off. */
  async function onMarkReady(pkg: HandoverPackage) {
    setActionError(null);
    setMarkReadyBusy(true);
    try {
      await updateHandoverPackage(projectId, pkg.id, { status: "ready" }, orgId);
      await queryClient.invalidateQueries({ queryKey: ["handover-packages", projectId] });
      await queryClient.invalidateQueries({ queryKey: ["handover-package", projectId, pkg.id] });
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setMarkReadyBusy(false);
    }
  }

  async function onSignOff(pkg: HandoverPackage) {
    setActionError(null);
    setSignOffBusy(true);
    try {
      await signOffHandoverPackage(projectId, pkg.id, signOffNote.trim() || undefined, orgId);
      setSignOffNote("");
      await queryClient.invalidateQueries({ queryKey: ["handover-packages", projectId] });
      await queryClient.invalidateQueries({ queryKey: ["handover-package", projectId, pkg.id] });
    } catch (cause) {
      // Backend refuses when not ready (422) or already signed off (409) — surfaced verbatim.
      setActionError(errorText(cause));
    } finally {
      setSignOffBusy(false);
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
  const docName = (docId: string) => {
    const d = (documentsQuery.data?.items ?? []).find((x) => x.id === docId);
    return d ? d.name : docId;
  };
  const detail = detailQuery.data;
  // Readiness is computed by the backend on every package GET and
  // returned inline as readiness: {ready, missing}. Checklist
  // done-ness does not gate it.
  const readinessReady = detail?.readiness?.ready ?? null;
  const readinessMissing = detail?.readiness?.missing ?? null;

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">Handover</h1>
      <p className="mt-1 text-sm text-slate-400">
        Handover packages for {project.name}: checklists, linked documents, readiness and sign-off.
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Handover packages ({listQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Checklists and linked documents, signed off when ready.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label="Search packages"
              className="w-56"
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search name…"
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
              {["draft", "in_review", "ready", "signed_off", "rejected"].map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          {listQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load packages: {errorText(listQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {listQuery.isSuccess && packages.length === 0 && (
            <p className="text-sm text-slate-400">No handover packages yet in this project.</p>
          )}
          {packages.map((pkg) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={pkg.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{pkg.name}</span>
                  <span className="block text-xs text-slate-500">
                    {(pkg.checklist ?? []).filter((c) => c.done).length}/{(pkg.checklist ?? []).length} checklist done ·{" "}
                    {(pkg.document_ids ?? []).length} document(s) linked
                    {pkg.signed_off_at ? ` · signed off ${pkg.signed_off_at}` : ""}
                  </span>
                </span>
                <Badge variant="secondary">{pkg.status}</Badge>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button onClick={() => setDetailId(detailId === pkg.id ? null : pkg.id)} size="sm" type="button" variant="outline">
                  {detailId === pkg.id ? "Hide detail" : "Detail & readiness"}
                </Button>
                {canWrite && (
                  <Button onClick={() => startEdit(pkg)} size="sm" type="button" variant="outline">Edit</Button>
                )}
                {canDelete &&
                  (confirmDeleteId === pkg.id ? (
                    <Button onClick={() => void onDelete(pkg)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(pkg.id)} size="sm" type="button" variant="destructive">Delete</Button>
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
            <div className="rounded-md border border-slate-700 px-3 py-3 text-sm" role="region" aria-label="Package detail">
              {detailQuery.isError && (
                <p className="text-sm text-amber-300" role="alert">
                  Could not load package detail: {errorText(detailQuery.error)}
                </p>
              )}
              {detail && (
                <>
                  <p className="font-medium text-slate-100">
                    {detail.name} — {detail.status}
                  </p>
                  {detail.notes && <p className="mt-1 text-slate-300">{detail.notes}</p>}

                  {/* Readiness (backend-computed, inline on the package GET) */}
                  <div className="mt-3 border-t border-slate-800 pt-3">
                    <p className="font-medium text-slate-200">Readiness</p>
                    {readinessReady === true && (
                      <p className="mt-1 text-emerald-300" role="status">Ready for sign-off.</p>
                    )}
                    {readinessReady === false && (
                      <div className="mt-1" role="status">
                        <p className="text-amber-300">Not ready yet.</p>
                        {readinessMissing && readinessMissing.length > 0 && (
                          <ul className="mt-1 list-disc pl-5 text-xs text-slate-300">
                            {readinessMissing.map((m, i) => (
                              <li key={i}>{formatMissingItem(m)}</li>
                            ))}
                          </ul>
                        )}
                        {(!readinessMissing || readinessMissing.length === 0) && (
                          <p className="mt-1 text-xs text-slate-400">The backend reported no missing-item list.</p>
                        )}
                      </div>
                    )}
                    {readinessReady === null && (
                      <p className="mt-1 text-xs text-slate-400">
                        Readiness was not returned with this package.
                      </p>
                    )}
                  </div>

                  {/* Checklist with done toggles */}
                  <div className="mt-3 border-t border-slate-800 pt-3">
                    <p className="font-medium text-slate-200">Checklist</p>
                    {(detail.checklist ?? []).length === 0 && (
                      <p className="mt-1 text-xs text-slate-400">No checklist items.</p>
                    )}
                    <ul className="mt-1 space-y-1">
                      {(detail.checklist ?? []).map((c, i) => (
                        <li className="flex items-center gap-2 text-sm" key={`${c.item}-${i}`}>
                          <input
                            aria-label={`Mark checklist item ${c.item} as ${c.done ? "not done" : "done"}`}
                            checked={c.done}
                            disabled={!canWrite}
                            onChange={(e) => void onToggleDetailChecklist(detail, i, e.target.checked)}
                            type="checkbox"
                          />
                          <span className={c.done ? "text-slate-400 line-through" : "text-slate-200"}>{c.item}</span>
                          {c.done_by && <span className="text-xs text-slate-500">by {c.done_by}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* Linked documents */}
                  <div className="mt-3 border-t border-slate-800 pt-3">
                    <p className="font-medium text-slate-200">Linked documents</p>
                    {(detail.document_ids ?? []).length === 0 ? (
                      <p className="mt-1 text-xs text-slate-400">No documents linked.</p>
                    ) : (
                      <ul className="mt-1 list-disc pl-5 text-sm">
                        {(detail.document_ids ?? []).map((docId) => (
                          <li key={docId}>
                            <Link className="text-sky-400 hover:underline" href={`/documents/${docId}`}>{docName(docId)}</Link>
                          </li>
                        ))}
                      </ul>
                    )}
                    {detail.signed_off_by && (
                      <p className="mt-2 text-xs text-slate-400">
                        Signed off by {detail.signed_off_by}
                        {detail.signed_off_at ? ` at ${detail.signed_off_at}` : ""}
                      </p>
                    )}
                  </div>

                  {/* Manifest download (backend endpoints, via the proxy) */}
                  <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-800 pt-3">
                    <a
                      className="inline-flex items-center justify-center rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-100 hover:bg-slate-800"
                      href={getHandoverManifestUrl(projectId, detail.id)}
                    >
                      Download manifest (JSON)
                    </a>
                    <a
                      className="inline-flex items-center justify-center rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-100 hover:bg-slate-800"
                      href={getHandoverManifestCsvUrl(projectId, detail.id)}
                    >
                      Download manifest (CSV)
                    </a>
                  </div>

                  {/* Mark ready + sign-off */}
                  {canWrite && detail.status !== "ready" && detail.status !== "signed_off" && (
                    <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                      <Button
                        disabled={markReadyBusy || readinessReady !== true}
                        onClick={() => void onMarkReady(detail)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {markReadyBusy ? "Marking ready…" : "Mark ready"}
                      </Button>
                      {readinessReady !== true && (
                        <p className="mt-1 text-xs text-slate-400">
                          The package can be marked ready only once the backend reports it ready.
                        </p>
                      )}
                    </div>
                  )}
                  {canSignOff && detail.status !== "signed_off" && (
                    <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                      <label className="text-sm font-medium" htmlFor="handover-signoff-note">Sign-off note (optional)</label>
                      <Input id="handover-signoff-note" onChange={(e) => setSignOffNote(e.target.value)} value={signOffNote} />
                      <div>
                        <Button
                          disabled={signOffBusy || detail.status !== "ready"}
                          onClick={() => void onSignOff(detail)}
                          size="sm"
                          type="button"
                        >
                          {signOffBusy ? "Signing off…" : "Sign off"}
                        </Button>
                        {detail.status !== "ready" && (
                          <p className="mt-1 text-xs text-slate-400">
                            Sign-off needs status <code className="font-mono">ready</code> — use “Mark ready”
                            above once the backend reports the package ready. The backend refuses sign-off
                            otherwise (422), and a second sign-off (409).
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit package" : "Add a package"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ho-name">Name *</label>
                  <Input id="ho-name" onChange={(e) => setName(e.target.value)} value={name} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ho-notes">Notes</label>
                  <Input id="ho-notes" onChange={(e) => setNotes(e.target.value)} value={notes} />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <p className="text-sm font-medium">Checklist</p>
                  {checklist.map((c, i) => (
                    <div className="mt-1 flex items-center gap-2" key={i}>
                      <input
                        aria-label={`Checklist item ${i + 1} done`}
                        checked={c.done}
                        onChange={(e) => setChecklistItem(i, { done: e.target.checked })}
                        type="checkbox"
                      />
                      <Input
                        aria-label={`Checklist item ${i + 1}`}
                        onChange={(e) => setChecklistItem(i, { item: e.target.value })}
                        placeholder="Checklist item…"
                        value={c.item}
                      />
                      <Button
                        onClick={() => setChecklist((prev) => prev.filter((_, j) => j !== i))}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                  <Button
                    onClick={() => setChecklist((prev) => [...prev, { done: false, item: "" }])}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    + Add checklist item
                  </Button>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <p className="text-sm font-medium">Linked documents (this project)</p>
                  {(documentsQuery.data?.items ?? []).length === 0 && (
                    <p className="text-xs text-slate-400">No documents in this project yet.</p>
                  )}
                  {(documentsQuery.data?.items ?? []).map((d) => (
                    <label className="flex items-center gap-2 text-sm text-slate-200" key={d.id}>
                      <input
                        checked={selectedDocs.includes(d.id)}
                        onChange={(e) =>
                          setSelectedDocs((prev) =>
                            e.target.checked ? [...prev, d.id] : prev.filter((x) => x !== d.id),
                          )
                        }
                        type="checkbox"
                      />
                      {d.name}
                    </label>
                  ))}
                </div>
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add package"}</Button>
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
