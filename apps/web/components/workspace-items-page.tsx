"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useRef, useState } from "react";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  createWorkspaceItem,
  deleteWorkspaceItem,
  getIoPointsForProject,
  getProject,
  getWorkspaceExportUrl,
  importWorkspaceItems,
  listEquipment,
  listWorkspaceItems,
  updateWorkspaceItem,
  validateWorkspaceItems,
  type ValidateResponse,
  type WorkspaceImportSummary,
  type WorkspaceItem,
  type WorkspaceItemInput,
  type WorkspaceKind,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import {
  DESIGO_ITEM_TYPES,
  SIEMENS_ITEM_TYPES,
  downloadTextFile,
  workspaceCsvRows,
  workspaceCsvTemplate,
} from "@/lib/phase5";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

export type WorkspaceItemsPageProps = {
  kind: WorkspaceKind;
  /** The exact offline-only note for this workspace (task requirement). */
  note: string;
  params: Promise<{ id: string }>;
  subtitle: string;
  title: string;
};

/**
 * Shared Siemens / Desigo workspace page (API_SPECIFICATION §22,
 * DATABASE_SCHEMA §9.4–9.5). The two workspaces are separate tables
 * with the same shape, so one component serves both routes; the
 * offline-only note differs (ABT Site vs Desigo CC).
 *
 * Offline workspace only — no live Siemens ABT Site / Desigo CC
 * connection. Items are organised from imports and manual entry; no
 * device is contacted.
 */
export default function WorkspaceItemsPage({ kind, note, params, subtitle, title }: WorkspaceItemsPageProps) {
  const { id: projectId } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);
  const itemTypes = kind === "siemens" ? SIEMENS_ITEM_TYPES : DESIGO_ITEM_TYPES;
  const kindLabel = kind === "siemens" ? "Siemens" : "Desigo CC";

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

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [itemType, setItemType] = useState("");
  const [search, setSearch] = useState("");
  const listQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listWorkspaceItems(kind, projectId, orgId, page, pageSize, {
        item_type: itemType || undefined,
        search: search.trim() || undefined,
      }),
    queryKey: ["workspace-items", kind, projectId, orgId, page, pageSize, itemType, search],
  });
  const items = listQuery.data?.items ?? [];

  // ---- create / edit form ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [itemTitle, setItemTitle] = useState("");
  const [formItemType, setFormItemType] = useState("datapoint");
  const [ioPointId, setIoPointId] = useState("");
  const [equipmentId, setEquipmentId] = useState("");
  const [source, setSource] = useState("");
  const [payloadText, setPayloadText] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setReference("");
    setItemTitle("");
    setFormItemType("datapoint");
    setIoPointId("");
    setEquipmentId("");
    setSource("");
    setPayloadText("");
    setFormError(null);
  }

  function startEdit(item: WorkspaceItem) {
    setEditingId(item.id);
    setReference(item.reference);
    setItemTitle(item.title ?? "");
    setFormItemType(item.item_type ?? "datapoint");
    setIoPointId(item.io_point_id ?? "");
    setEquipmentId(item.equipment_id ?? "");
    setSource(item.source ?? "");
    setPayloadText(item.payload && Object.keys(item.payload).length > 0 ? JSON.stringify(item.payload, null, 2) : "");
    setFormError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!reference.trim()) {
      setFormError("Reference is required.");
      return;
    }
    let payload: Record<string, unknown> | undefined;
    if (payloadText.trim()) {
      try {
        const parsed: unknown = JSON.parse(payloadText);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          setFormError("Payload must be a JSON object.");
          return;
        }
        payload = parsed as Record<string, unknown>;
      } catch (cause) {
        setFormError(`Invalid payload JSON: ${cause instanceof Error ? cause.message : String(cause)}`);
        return;
      }
    }
    const input: WorkspaceItemInput = {
      equipment_id: equipmentId || undefined,
      io_point_id: ioPointId || undefined,
      item_type: formItemType || undefined,
      payload,
      reference: reference.trim(),
      source: source.trim() || undefined,
      title: itemTitle.trim() || undefined,
    };
    setBusy(true);
    try {
      if (editingId) await updateWorkspaceItem(kind, editingId, input, orgId);
      else await createWorkspaceItem(kind, projectId, input, orgId);
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["workspace-items", kind, projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(item: WorkspaceItem) {
    setActionError(null);
    try {
      await deleteWorkspaceItem(kind, item.id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["workspace-items", kind, projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  // ---- import / validate ----
  const importInputRef = useRef<HTMLInputElement>(null);
  const validateInputRef = useRef<HTMLInputElement>(null);
  const [importSummary, setImportSummary] = useState<WorkspaceImportSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [validateResult, setValidateResult] = useState<ValidateResponse | null>(null);
  const [validateError, setValidateError] = useState<string | null>(null);
  const [validateBusy, setValidateBusy] = useState(false);

  async function onImportFile(file: File) {
    setImportError(null);
    setImportSummary(null);
    setImportBusy(true);
    try {
      const summary = await importWorkspaceItems(kind, projectId, file, orgId);
      setImportSummary(summary);
      await queryClient.invalidateQueries({ queryKey: ["workspace-items", kind, projectId] });
    } catch (cause) {
      setImportError(errorText(cause));
    } finally {
      setImportBusy(false);
      if (importInputRef.current) importInputRef.current.value = "";
    }
  }

  async function onValidateFile(file: File) {
    setValidateError(null);
    setValidateResult(null);
    setValidateBusy(true);
    try {
      const text = await file.text();
      const rows = workspaceCsvRows(text);
      const res = await validateWorkspaceItems(kind, projectId, rows as Record<string, unknown>[], orgId);
      setValidateResult(res);
    } catch (cause) {
      setValidateError(errorText(cause));
    } finally {
      setValidateBusy(false);
      if (validateInputRef.current) validateInputRef.current.value = "";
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

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">{title}</h1>
      <p className="mt-1 text-sm text-slate-400">{subtitle} — {project.name}.</p>
      <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200" role="note">
        {note}
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{kindLabel} items ({listQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Items organised from imports and manual entry.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label="Search items"
              className="w-56"
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search reference / title…"
              value={search}
            />
            <select
              aria-label="Filter by item type"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setItemType(e.target.value);
                setPage(1);
              }}
              value={itemType}
            >
              <option value="">All types</option>
              {itemTypes.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          {listQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load items: {errorText(listQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {listQuery.isSuccess && items.length === 0 && (
            <p className="text-sm text-slate-400">No {kindLabel} items yet in this project.</p>
          )}
          {items.map((item) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={item.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{item.reference}</span>
                  {item.title && <span className="text-slate-300"> — {item.title}</span>}
                  <span className="block text-xs text-slate-500">
                    type: {item.item_type ?? "—"} · source: {item.source ?? "—"} · IO point: {ioLabel(item.io_point_id)} · equipment: {equipmentLabel(item.equipment_id)}
                  </span>
                </span>
                {item.item_type && <Badge variant="secondary">{item.item_type}</Badge>}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {canWrite && (
                  <Button onClick={() => startEdit(item)} size="sm" type="button" variant="outline">Edit</Button>
                )}
                {canDelete &&
                  (confirmDeleteId === item.id ? (
                    <Button onClick={() => void onDelete(item)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(item.id)} size="sm" type="button" variant="destructive">Delete</Button>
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

          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? `Edit ${kindLabel} item` : `Add a ${kindLabel} item`}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ws-reference">Reference *</label>
                  <Input id="ws-reference" onChange={(e) => setReference(e.target.value)} placeholder="e.g. SIEM-001" value={reference} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ws-title">Title</label>
                  <Input id="ws-title" onChange={(e) => setItemTitle(e.target.value)} value={itemTitle} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ws-item-type">Item type</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="ws-item-type"
                    onChange={(e) => setFormItemType(e.target.value)}
                    value={formItemType}
                  >
                    {itemTypes.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ws-source">Source</label>
                  <Input id="ws-source" onChange={(e) => setSource(e.target.value)} placeholder="manual / imported file" value={source} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ws-io-point">IO point (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="ws-io-point"
                    onChange={(e) => setIoPointId(e.target.value)}
                    value={ioPointId}
                  >
                    <option value="">— none —</option>
                    {(ioQuery.data?.items ?? []).map((p) => (
                      <option key={p.id} value={p.id}>{p.name}{p.tag ? ` (${p.tag})` : ""}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ws-equipment">Equipment (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="ws-equipment"
                    onChange={(e) => setEquipmentId(e.target.value)}
                    value={equipmentId}
                  >
                    <option value="">— none —</option>
                    {(equipmentQuery.data?.items ?? []).map((eq) => (
                      <option key={eq.id} value={eq.id}>{eq.name}{eq.tag ? ` (${eq.tag})` : ""}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <label className="text-sm font-medium" htmlFor="ws-payload">Payload (JSON object, optional)</label>
                  <textarea
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-slate-100"
                    id="ws-payload"
                    onChange={(e) => setPayloadText(e.target.value)}
                    placeholder='{"key": "value"}'
                    rows={3}
                    value={payloadText}
                  />
                </div>
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : `Add ${kindLabel} item`}</Button>
                {editingId && (
                  <Button onClick={resetForm} type="button" variant="ghost">Cancel edit</Button>
                )}
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{kindLabel} CSV — template, import, export, validate</CardTitle>
          <CardDescription>File tools only. Columns: reference,title,item_type,io_point_tag,equipment_tag,source. No device is contacted.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => downloadTextFile(`${kind}-items-template.csv`, workspaceCsvTemplate(kind))}
              size="sm"
              type="button"
              variant="outline"
            >
              Download CSV template
            </Button>
            <a
              className="inline-flex items-center rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800"
              href={getWorkspaceExportUrl(kind, projectId)}
            >
              Export items as CSV
            </a>
          </div>

          {canWrite && (
            <>
              <div className="space-y-2 border-t border-slate-800 pt-4">
                <label className="text-sm font-medium" htmlFor="ws-import-file">Import CSV file</label>
                <input
                  accept=".csv"
                  className="block text-sm text-slate-300"
                  id="ws-import-file"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void onImportFile(f);
                  }}
                  ref={importInputRef}
                  type="file"
                />
                {importBusy && <p className="text-sm text-slate-400">Importing…</p>}
                {importError && <p className="text-sm text-red-300" role="alert">{importError}</p>}
                {importSummary && (
                  <div className="text-sm text-slate-300" role="status">
                    <p>
                      Created {importSummary.created} · skipped {importSummary.skipped} ·{" "}
                      {importSummary.errors.length} row error{importSummary.errors.length === 1 ? "" : "s"}
                    </p>
                    {importSummary.errors.length > 0 && (
                      <table className="mt-2 w-full border-collapse text-xs">
                        <thead>
                          <tr className="text-left text-slate-400">
                            <th className="border border-slate-800 px-2 py-1">Row</th>
                            <th className="border border-slate-800 px-2 py-1">Tag</th>
                            <th className="border border-slate-800 px-2 py-1">Issues</th>
                          </tr>
                        </thead>
                        <tbody>
                          {importSummary.errors.map((err, i) => (
                            <tr key={i}>
                              <td className="border border-slate-800 px-2 py-1">{err.row}</td>
                              <td className="border border-slate-800 px-2 py-1">{err.tag ?? "—"}</td>
                              <td className="border border-slate-800 px-2 py-1">{err.errors.join("; ")}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-2 border-t border-slate-800 pt-4">
                <label className="text-sm font-medium" htmlFor="ws-validate-file">Validate a CSV file (no import)</label>
                <input
                  accept=".csv"
                  className="block text-sm text-slate-300"
                  id="ws-validate-file"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void onValidateFile(f);
                  }}
                  ref={validateInputRef}
                  type="file"
                />
                {validateBusy && <p className="text-sm text-slate-400">Validating…</p>}
                {validateError && <p className="text-sm text-red-300" role="alert">{validateError}</p>}
                {validateResult && (
                  <div className="text-sm text-slate-300" role="status">
                    <p>
                      {validateResult.total_rows} rows checked · {validateResult.rows_with_issues} with issues
                    </p>
                    {validateResult.issues.length > 0 && (
                      <table className="mt-2 w-full border-collapse text-xs">
                        <thead>
                          <tr className="text-left text-slate-400">
                            <th className="border border-slate-800 px-2 py-1">Row</th>
                            <th className="border border-slate-800 px-2 py-1">Tag</th>
                            <th className="border border-slate-800 px-2 py-1">Issues</th>
                          </tr>
                        </thead>
                        <tbody>
                          {validateResult.issues.map((issue, i) => (
                            <tr key={i}>
                              <td className="border border-slate-800 px-2 py-1">{issue.row}</td>
                              <td className="border border-slate-800 px-2 py-1">{issue.tag ?? "—"}</td>
                              <td className="border border-slate-800 px-2 py-1">{issue.errors.join("; ")}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {validateResult.issues.length === 0 && (
                      <p className="mt-1 text-slate-400">No issues found.</p>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
