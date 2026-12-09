"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  deleteDocument,
  getDocument,
  getDocumentDownloadUrl,
  getRevisionDownloadUrl,
  updateDocument,
  uploadRevision,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];
const ACCEPTED_EXTENSIONS = ".pdf,.docx,.xlsx,.csv,.png,.jpg,.jpeg,.txt,.dwg";

/**
 * Document detail (Phase 2): revisions, per-revision download, new
 * revision upload, rename/description edit, delete. Same-document
 * re-upload always creates a new revision, even for identical bytes.
 */
export default function DocumentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const docQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getDocument(id, orgId),
    queryKey: ["document", id, orgId],
  });

  const revisionFileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [editLoaded, setEditLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  if (docQuery.isError) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Document not found</h1>
        <p className="mt-2 text-sm text-slate-400">
          No document with id <code className="font-mono">{id}</code> exists in this organisation
          (the API returned an error — it may belong to another organisation).
        </p>
        <Link className="mt-4 inline-block text-sky-400 hover:underline" href="/documents">← Back to documents</Link>
      </div>
    );
  }

  const doc = docQuery.data;
  if (doc && !editLoaded) {
    setName(doc.name);
    setDescription(doc.description ?? "");
    setEditLoaded(true);
  }
  if (!doc) return null;

  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);

  async function onSaveMeta(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMsg(null);
    setBusy(true);
    try {
      await updateDocument(id, { description: description.trim() || null, name: name.trim() }, orgId);
      setMsg("Document details saved.");
      await queryClient.invalidateQueries({ queryKey: ["document", id] });
      await queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.friendlyMessage() : "Could not save the document.");
    } finally {
      setBusy(false);
    }
  }

  async function onUploadRevision(e: React.FormEvent) {
    e.preventDefault();
    const file = revisionFileRef.current?.files?.[0];
    if (!file) {
      setError("Choose a file for the new revision.");
      return;
    }
    setError(null);
    setMsg(null);
    setBusy(true);
    try {
      const rev = await uploadRevision(id, file, orgId);
      setMsg(`Revision ${rev.revision_number} uploaded (${rev.filename}).`);
      if (revisionFileRef.current) revisionFileRef.current.value = "";
      await queryClient.invalidateQueries({ queryKey: ["document", id] });
      await queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.friendlyMessage() : "Revision upload failed.");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete() {
    setError(null);
    try {
      await deleteDocument(id, orgId);
      await queryClient.invalidateQueries({ queryKey: ["documents"] });
      window.location.href = "/documents";
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.friendlyMessage() : "Could not delete the document.");
    }
  }

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href="/documents">← All documents</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">{doc.name}</h1>
      <p className="mt-1 text-sm text-slate-400">
        {doc.revision_count} revision{doc.revision_count === 1 ? "" : "s"} · current revision{" "}
        {doc.current_revision?.revision_number ?? "—"}
        {doc.current_revision ? ` · ${doc.current_revision.filename} (${Math.round(doc.current_revision.size_bytes / 1024)} KB)` : ""}
      </p>
      {doc.description && <p className="mt-2 text-sm text-slate-400">{doc.description}</p>}
      {error && <p className="mt-4 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">{error}</p>}
      {msg && <p className="mt-4 text-sm text-slate-300" role="status">{msg}</p>}

      <div className="mt-6 grid gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Current revision</CardTitle>
            <CardDescription>Download the latest file, or an older revision below.</CardDescription>
          </CardHeader>
          <CardContent>
            {doc.current_revision ? (
              <a
                className="inline-block rounded-md bg-sky-500 px-4 py-2 text-sm font-medium text-white hover:bg-sky-600"
                href={getDocumentDownloadUrl(doc.id)}
              >
                Download revision {doc.current_revision.revision_number} — {doc.current_revision.filename}
              </a>
            ) : (
              <p className="text-sm text-slate-400">This document has no revision.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Revisions ({doc.revisions.length})</CardTitle>
            <CardDescription>Newest first. Same-document re-upload always creates a new revision.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {doc.revisions.map((r) => (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-3 py-2" key={r.id}>
                <span>
                  <span className="block font-medium text-slate-100">
                    Revision {r.revision_number} — {r.filename}
                  </span>
                  <span className="font-mono text-xs text-slate-500">
                    {Math.round(r.size_bytes / 1024)} KB · SHA-256 {r.sha256.slice(0, 12)}… ·{" "}
                    {new Date(r.created_at).toLocaleString()}
                  </span>
                </span>
                <a
                  className="rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800"
                  href={getRevisionDownloadUrl(doc.id, r.id)}
                >
                  Download
                </a>
              </div>
            ))}
          </CardContent>
        </Card>

        {canWrite && (
          <Card>
            <CardHeader>
              <CardTitle>Upload a new revision</CardTitle>
              <CardDescription>Max 25 MB. Allowed: PDF, DOCX, XLSX, CSV, PNG, JPG, TXT, DWG.</CardDescription>
            </CardHeader>
            <CardContent>
              <form className="space-y-4" onSubmit={onUploadRevision}>
                <input
                  accept={ACCEPTED_EXTENSIONS}
                  className="block w-full text-sm text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-sky-500 file:px-3 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-sky-600"
                  ref={revisionFileRef}
                  required
                  type="file"
                />
                <Button disabled={busy} type="submit">{busy ? "Uploading…" : "Upload revision"}</Button>
              </form>
            </CardContent>
          </Card>
        )}

        {canWrite && (
          <Card>
            <CardHeader>
              <CardTitle>Edit details</CardTitle>
              <CardDescription>Rename the document or change its description.</CardDescription>
            </CardHeader>
            <CardContent>
              <form className="space-y-4" onSubmit={onSaveMeta}>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="document-detail-name">Name</label>
                  <Input id="document-detail-name" onChange={(e) => setName(e.target.value)} required value={name} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="document-detail-description">Description</label>
                  <Input id="document-detail-description" onChange={(e) => setDescription(e.target.value)} value={description} />
                </div>
                <Button disabled={busy} type="submit">{busy ? "Saving…" : "Save details"}</Button>
              </form>
            </CardContent>
          </Card>
        )}

        {canDelete && (
          <Card>
            <CardHeader>
              <CardTitle>Delete</CardTitle>
              <CardDescription>Soft-delete: the document disappears from lists; stored files are removed by retention, not by this action.</CardDescription>
            </CardHeader>
            <CardContent>
              {confirmDelete ? (
                <Button onClick={() => void onDelete()} type="button" variant="destructive">Confirm delete</Button>
              ) : (
                <Button onClick={() => setConfirmDelete(true)} type="button" variant="destructive">Delete document</Button>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
