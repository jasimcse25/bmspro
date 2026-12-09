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
  createGraphic,
  deleteGraphic,
  getGraphic,
  getIoPointsForProject,
  getProject,
  listGraphics,
  listSystems,
  updateGraphic,
  type Graphic,
  type GraphicInput,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { GRAPHIC_STATUSES, GRAPHIC_TYPES, graphicElements, parseGraphicDefinitionJson } from "@/lib/phase5";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

const DEFINITION_EXAMPLE = JSON.stringify(
  {
    elements: [
      { element_id: "sat-1", io_point_id: "", label: "Supply air temp", x: 120, y: 80 },
      { element_id: "fan-1", io_point_id: "", label: "Supply fan", x: 240, y: 80 },
    ],
  },
  null,
  2,
);

/**
 * Graphics (API_SPECIFICATION §23, DATABASE_SCHEMA §10.1). A graphic
 * is a stored definition: elements with positions and bindings to IO
 * points. The detail view lists the stored mappings — it does NOT
 * render a live graphic, and says so.
 */
export default function GraphicsPage({ params }: { params: Promise<{ id: string }> }) {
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
  const systemsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listSystems(projectId, orgId, 1, 100),
    queryKey: ["systems", projectId, orgId, 1, 100],
  });

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [graphicType, setGraphicType] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const listQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listGraphics(projectId, orgId, page, pageSize, {
        graphic_type: graphicType || undefined,
        search: search.trim() || undefined,
        status: status || undefined,
      }),
    queryKey: ["graphics", projectId, orgId, page, pageSize, graphicType, status, search],
  });
  const graphics = listQuery.data?.items ?? [];

  // ---- create / edit form ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [formGraphicType, setFormGraphicType] = useState("system_schematic");
  const [systemId, setSystemId] = useState("");
  const [formStatus, setFormStatus] = useState("draft");
  const [definitionText, setDefinitionText] = useState(DEFINITION_EXAMPLE);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // ---- detail view ----
  const [detailId, setDetailId] = useState<string | null>(null);
  const detailQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(detailId),
    queryFn: () => getGraphic(detailId as string, orgId),
    queryKey: ["graphic", projectId, detailId, orgId],
  });

  function resetForm() {
    setEditingId(null);
    setName("");
    setFormGraphicType("system_schematic");
    setSystemId("");
    setFormStatus("draft");
    setDefinitionText(DEFINITION_EXAMPLE);
    setFormError(null);
  }

  function startEdit(g: Graphic) {
    setEditingId(g.id);
    setName(g.name);
    setFormGraphicType(g.graphic_type);
    setSystemId(g.system_id ?? "");
    setFormStatus(g.status);
    setDefinitionText(JSON.stringify(g.definition ?? { elements: [] }, null, 2));
    setFormError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setFormError("Name is required.");
      return;
    }
    const parsed = parseGraphicDefinitionJson(definitionText);
    if (!parsed.ok || !parsed.value) {
      setFormError(parsed.error ?? "Invalid definition JSON.");
      return;
    }
    const input: GraphicInput = {
      definition: parsed.value as unknown as Record<string, unknown>,
      graphic_type: formGraphicType,
      name: name.trim(),
      status: formStatus,
      system_id: systemId || undefined,
    };
    setBusy(true);
    try {
      if (editingId) await updateGraphic(editingId, input, orgId);
      else await createGraphic(projectId, input, orgId);
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["graphics", projectId] });
    } catch (cause) {
      // Backend 400 binding errors (unknown IO point, duplicate
      // element/binding) are surfaced next to the form, verbatim.
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(g: Graphic) {
    setActionError(null);
    try {
      await deleteGraphic(g.id, orgId);
      setConfirmDeleteId(null);
      if (detailId === g.id) setDetailId(null);
      await queryClient.invalidateQueries({ queryKey: ["graphics", projectId] });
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
  const ioLabel = (ioId: string | null | undefined) => {
    if (!ioId) return "—";
    const p = (ioQuery.data?.items ?? []).find((x) => x.id === ioId);
    return p ? `${p.name}${p.tag ? ` (${p.tag})` : ""}` : ioId;
  };
  const systemLabel = (sysId: string | null | undefined) => {
    if (!sysId) return "—";
    const s = (systemsQuery.data?.items ?? []).find((x) => x.id === sysId);
    return s ? s.name : sysId;
  };
  const detail = detailQuery.data;
  const detailElements = detail ? graphicElements(detail.definition) : [];

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">Graphics</h1>
      <p className="mt-1 text-sm text-slate-400">
        Graphic definitions for {project.name}: elements with positions, bound to IO points.
      </p>
      <p className="mt-2 rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-300" role="note">
        Viewer lists the stored mappings; no live graphic rendering.
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Graphics ({listQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Stored definitions — elements, positions and IO point bindings.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label="Search graphics"
              className="w-56"
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search name…"
              value={search}
            />
            <select
              aria-label="Filter by graphic type"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setGraphicType(e.target.value);
                setPage(1);
              }}
              value={graphicType}
            >
              <option value="">All types</option>
              {GRAPHIC_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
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
              {GRAPHIC_STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          {listQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load graphics: {errorText(listQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {listQuery.isSuccess && graphics.length === 0 && (
            <p className="text-sm text-slate-400">No graphics yet in this project.</p>
          )}
          {graphics.map((g) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={g.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{g.name}</span>
                  <span className="block text-xs text-slate-500">
                    type: {g.graphic_type} · system: {systemLabel(g.system_id)} · {graphicElements(g.definition).length} element(s)
                  </span>
                </span>
                <Badge variant="secondary">{g.status}</Badge>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button onClick={() => setDetailId(detailId === g.id ? null : g.id)} size="sm" type="button" variant="outline">
                  {detailId === g.id ? "Hide detail" : "Detail & mappings"}
                </Button>
                {canWrite && (
                  <Button onClick={() => startEdit(g)} size="sm" type="button" variant="outline">Edit</Button>
                )}
                {canDelete &&
                  (confirmDeleteId === g.id ? (
                    <Button onClick={() => void onDelete(g)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(g.id)} size="sm" type="button" variant="destructive">Delete</Button>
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
            <div className="rounded-md border border-slate-700 px-3 py-3 text-sm" role="region" aria-label="Graphic detail">
              {detailQuery.isError && (
                <p className="text-sm text-amber-300" role="alert">
                  Could not load graphic detail: {errorText(detailQuery.error)}
                </p>
              )}
              {detail && (
                <>
                  <p className="font-medium text-slate-100">
                    {detail.name} — {detail.graphic_type} · {detail.status}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Viewer lists the stored mappings; no live graphic rendering.
                  </p>
                  {detailElements.length === 0 ? (
                    <p className="mt-2 text-slate-400">No elements in this graphic&apos;s definition.</p>
                  ) : (
                    <table className="mt-2 w-full border-collapse text-xs">
                      <thead>
                        <tr className="text-left text-slate-400">
                          <th className="border border-slate-800 px-2 py-1">Element</th>
                          <th className="border border-slate-800 px-2 py-1">Label</th>
                          <th className="border border-slate-800 px-2 py-1">Position (x, y)</th>
                          <th className="border border-slate-800 px-2 py-1">IO point</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detailElements.map((el) => (
                          <tr key={el.element_id}>
                            <td className="border border-slate-800 px-2 py-1 font-mono">{el.element_id}</td>
                            <td className="border border-slate-800 px-2 py-1">{el.label ?? "—"}</td>
                            <td className="border border-slate-800 px-2 py-1">
                              {el.x ?? "—"}, {el.y ?? "—"}
                            </td>
                            <td className="border border-slate-800 px-2 py-1">{ioLabel(el.io_point_id)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </>
              )}
            </div>
          )}

          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit graphic" : "Add a graphic"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="gfx-name">Name *</label>
                  <Input id="gfx-name" onChange={(e) => setName(e.target.value)} value={name} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="gfx-type">Graphic type</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="gfx-type"
                    onChange={(e) => setFormGraphicType(e.target.value)}
                    value={formGraphicType}
                  >
                    {GRAPHIC_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="gfx-system">System (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="gfx-system"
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
                  <label className="text-sm font-medium" htmlFor="gfx-status">Status</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="gfx-status"
                    onChange={(e) => setFormStatus(e.target.value)}
                    value={formStatus}
                  >
                    {GRAPHIC_STATUSES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <label className="text-sm font-medium" htmlFor="gfx-definition">
                    Definition (JSON — elements with element_id, label, x, y, io_point_id)
                  </label>
                  <textarea
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-slate-100"
                    id="gfx-definition"
                    onChange={(e) => setDefinitionText(e.target.value)}
                    rows={8}
                    value={definitionText}
                  />
                  <p className="text-xs text-slate-500">
                    io_point_id must be the id of an IO point in this project — the backend rejects unknown
                    IO points and duplicate elements/bindings with a 400, shown below.
                  </p>
                </div>
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add graphic"}</Button>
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
