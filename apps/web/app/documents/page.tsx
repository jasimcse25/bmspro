"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  deleteDocument,
  getDocumentDownloadUrl,
  getProjects,
  listDocuments,
  uploadDocument,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];

/** Extensions the backend accepts (API_SPECIFICATION §15); the UI never offers others. */
const ACCEPTED_EXTENSIONS = ".pdf,.docx,.xlsx,.csv,.png,.jpg,.jpeg,.txt,.dwg";

/**
 * Documents (Phase 2): protected route, real data only — no demo data.
 * Upload (multipart, 25 MB limit, MIME allowlist enforced by the API),
 * paginated list, download, delete. A duplicate upload (same bytes as a
 * different document in this organisation) returns 409 and is surfaced
 * as "This file already exists as <name>" with a link to that document.
 * Storage is the backend's local filesystem — S3 is NOT live.
 */
export default function DocumentsPage() {
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [projectFilter, setProjectFilter] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const docsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listDocuments(orgId, page, pageSize, {
        project_id: projectFilter || undefined,
        search: appliedSearch || undefined,
      }),
    queryKey: ["documents", orgId, page, pageSize, projectFilter, appliedSearch],
  });
  const projectsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProjects(orgId, 1, 100),
    queryKey: ["projects", orgId, 1, 100],
  });

  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [uploadProject, setUploadProject] = useState("");
  const [uploadError, setUploadError] = useState<React.ReactNode>(null);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);
  const docs = docsQuery.data?.items ?? [];
  const projectName = (id: string | null | undefined) =>
    (projectsQuery.data?.items ?? []).find((p) => p.id === id)?.name ?? (id ? "Another project" : "No project");

  async function onUpload(e: React.FormEvent) {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setUploadError("Choose a file to upload.");
      return;
    }
    setUploadError(null);
    setUploadMsg(null);
    setUploading(true);
    try {
      const doc = await uploadDocument(
        {
          description: description.trim() || undefined,
          file,
          name: name.trim() || undefined,
          project_id: uploadProject || undefined,
        },
        orgId,
      );
      setUploadMsg(`Uploaded “${doc.name}” (revision 1).`);
      setName("");
      setDescription("");
      setUploadProject("");
      if (fileRef.current) fileRef.current.value = "";
      setPage(1);
      await queryClient.invalidateQueries({ queryKey: ["documents", orgId] });
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409 && cause.code() === "duplicate_document") {
        const details = cause.details();
        const existingId = typeof details?.existing_document_id === "string" ? details.existing_document_id : null;
        const existingName =
          typeof details?.existing_document_name === "string" ? details.existing_document_name : "an existing document";
        setUploadError(
          <>
            This file already exists as{" "}
            {existingId ? (
              <Link className="font-medium text-sky-400 hover:underline" href={`/documents/${existingId}`}>
                {existingName}
              </Link>
            ) : (
              <span className="font-medium">{existingName}</span>
            )}
            . Uploading the same bytes again creates a new revision on that document instead.
          </>,
        );
      } else {
        setUploadError(cause instanceof ApiError ? cause.friendlyMessage() : "Upload failed.");
      }
    } finally {
      setUploading(false);
    }
  }

  async function onDelete(id: string) {
    setListError(null);
    try {
      await deleteDocument(id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["documents", orgId] });
    } catch (cause) {
      setListError(cause instanceof ApiError ? cause.friendlyMessage() : "Could not delete the document.");
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Documents</h1>
      <p className="mt-1 text-sm text-slate-400">
        SDS, SOO, FAT and SAT documents, drawings and spreadsheets. Stored on the backend&apos;s local
        filesystem — S3 storage is not live yet.
      </p>

      {canWrite && (
        <Card className="mt-6 max-w-2xl">
          <CardHeader>
            <CardTitle>Upload a document</CardTitle>
            <CardDescription>
              Max 25 MB. Allowed: PDF, DOCX, XLSX, CSV, PNG, JPG, TXT, DWG. A file whose bytes already
              exist as another document is rejected as a duplicate (upload it as a revision instead).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={onUpload}>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="document-file">File</label>
                <input
                  accept={ACCEPTED_EXTENSIONS}
                  className="block w-full text-sm text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-sky-500 file:px-3 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-sky-600"
                  id="document-file"
                  ref={fileRef}
                  required
                  type="file"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="document-name">Name (optional — defaults to the filename)</label>
                <Input id="document-name" onChange={(e) => setName(e.target.value)} value={name} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="document-description">Description (optional)</label>
                <Input id="document-description" onChange={(e) => setDescription(e.target.value)} value={description} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="document-project">Project (optional)</label>
                <select
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                  id="document-project"
                  onChange={(e) => setUploadProject(e.target.value)}
                  value={uploadProject}
                >
                  <option value="">— no project —</option>
                  {(projectsQuery.data?.items ?? []).map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              {uploadError && <p className="text-sm text-red-300" role="alert">{uploadError}</p>}
              {uploadMsg && <p className="text-sm text-slate-300" role="status">{uploadMsg}</p>}
              <Button disabled={uploading} type="submit">{uploading ? "Uploading…" : "Upload document"}</Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>All documents ({docsQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Live documents in the active organisation.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Input
              className="max-w-sm"
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name…"
              value={search}
            />
            <Button
              onClick={() => {
                setAppliedSearch(search.trim());
                setPage(1);
              }}
              type="button"
              variant="outline"
            >
              Search
            </Button>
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
          </div>
          {docsQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load documents:{" "}
              {docsQuery.error instanceof ApiError ? docsQuery.error.friendlyMessage() : "the API could not be reached."}
            </p>
          )}
          {listError && <p className="text-sm text-red-300" role="alert">{listError}</p>}
          {docsQuery.isSuccess && docs.length === 0 && (
            <p className="text-sm text-slate-400">No documents yet in this organisation.</p>
          )}
          {docs.map((d) => (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-4 py-3" key={d.id}>
              <div>
                <Link className="font-medium text-sky-400 hover:underline" href={`/documents/${d.id}`}>{d.name}</Link>
                <p className="text-xs text-slate-500">
                  {projectName(d.project_id)} · {d.revision_count} revision{d.revision_count === 1 ? "" : "s"}
                  {d.current_revision ? ` · ${d.current_revision.filename} (${Math.round(d.current_revision.size_bytes / 1024)} KB)` : ""}
                </p>
                {d.description && <p className="mt-1 text-sm text-slate-400">{d.description}</p>}
              </div>
              <span className="flex items-center gap-2">
                <Badge variant="secondary">rev {d.current_revision?.revision_number ?? "—"}</Badge>
                <a
                  className="rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800"
                  href={getDocumentDownloadUrl(d.id)}
                >
                  Download
                </a>
                {canDelete &&
                  (confirmDeleteId === d.id ? (
                    <Button onClick={() => void onDelete(d.id)} size="sm" type="button" variant="destructive">
                      Confirm delete
                    </Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(d.id)} size="sm" type="button" variant="destructive">
                      Delete
                    </Button>
                  ))}
              </span>
            </div>
          ))}
          {docsQuery.isSuccess && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={docsQuery.data.page}
              pageSize={docsQuery.data.page_size}
              totalItems={docsQuery.data.total_items}
              totalPages={docsQuery.data.total_pages}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
