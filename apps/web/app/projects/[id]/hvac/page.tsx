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
  applyHvacTemplate,
  createHvacProfile,
  deleteHvacProfile,
  getProject,
  listBuildings,
  listEquipment,
  listHvacProfiles,
  listHvacTemplates,
  listSystems,
  updateHvacProfile,
  type HvacProfile,
  type HvacTemplate,
  type HvacTemplateApplyResult,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { buildTemplateApplyPayload, parseSettingsJson } from "@/lib/phase4";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];
const PROFILE_TYPES = ["schedule", "setpoint", "operating_mode", "other"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

/**
 * HVAC profiles + template library (API_SPECIFICATION §20,
 * DATABASE_SCHEMA §9.1). Profiles are engineering data (schedules,
 * setpoints, operating modes) — not a live control path. Applying a
 * template creates real system / equipment / IO-point / profile /
 * control-sequence rows; the UI labels them template-derived drafts
 * until a human reviews them.
 */
export default function HvacPage({ params }: { params: Promise<{ id: string }> }) {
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

  // ---- templates ----
  const templatesQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => listHvacTemplates(projectId, orgId),
    queryKey: ["hvac-templates", projectId, orgId],
  });
  const buildingsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listBuildings(projectId, orgId, 1, 100),
    queryKey: ["buildings", projectId, orgId, 1, 100],
  });
  const [applyKey, setApplyKey] = useState<string | null>(null);
  const [applyPrefix, setApplyPrefix] = useState("");
  const [applyBuildingId, setApplyBuildingId] = useState("");
  const [applySystemName, setApplySystemName] = useState("");
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyResult, setApplyResult] = useState<{ key: string; result: HvacTemplateApplyResult } | null>(null);

  async function onApplyTemplate(template: HvacTemplate) {
    setApplyError(null);
    setApplyBusy(true);
    try {
      const result = await applyHvacTemplate(
        projectId,
        template.key,
        buildTemplateApplyPayload({
          building_id: applyBuildingId,
          name_prefix: applyPrefix,
          system_name: applySystemName,
        }),
        orgId,
      );
      setApplyResult({ key: template.key, result });
      setApplyKey(null);
      await queryClient.invalidateQueries({ queryKey: ["hvac-profiles", projectId] });
    } catch (cause) {
      setApplyError(errorText(cause));
    } finally {
      setApplyBusy(false);
    }
  }

  // ---- profiles ----
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [typeFilter, setTypeFilter] = useState("");
  const profilesQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listHvacProfiles(projectId, orgId, page, pageSize, {
        profile_type: typeFilter || undefined,
      }),
    queryKey: ["hvac-profiles", projectId, orgId, page, pageSize, typeFilter],
  });
  const systemsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listSystems(projectId, orgId, 1, 100),
    queryKey: ["systems", projectId, orgId, 1, 100],
  });
  const equipmentQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listEquipment(projectId, orgId, 1, 100),
    queryKey: ["equipment", projectId, orgId, 1, 100],
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [profileType, setProfileType] = useState("schedule");
  const [systemId, setSystemId] = useState("");
  const [equipmentId, setEquipmentId] = useState("");
  const [settingsText, setSettingsText] = useState("{}");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setName("");
    setProfileType("schedule");
    setSystemId("");
    setEquipmentId("");
    setSettingsText("{}");
    setFormError(null);
  }

  function startEdit(p: HvacProfile) {
    setEditingId(p.id);
    setName(p.name);
    setProfileType(p.profile_type);
    setSystemId(p.system_id ?? "");
    setEquipmentId(p.equipment_id ?? "");
    setSettingsText(JSON.stringify(p.settings ?? {}, null, 2));
    setFormError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const parsed = parseSettingsJson(settingsText);
    if (!parsed.ok) {
      setFormError(parsed.error ?? "Invalid settings JSON.");
      return;
    }
    setBusy(true);
    try {
      const payload = {
        equipment_id: equipmentId || undefined,
        name: name.trim(),
        profile_type: profileType,
        settings: parsed.value ?? {},
        system_id: systemId || undefined,
      };
      if (editingId) {
        await updateHvacProfile(projectId, editingId, payload, orgId);
      } else {
        await createHvacProfile(projectId, payload, orgId);
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["hvac-profiles", projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(p: HvacProfile) {
    setActionError(null);
    try {
      await deleteHvacProfile(projectId, p.id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["hvac-profiles", projectId] });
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
  const profiles = profilesQuery.data?.items ?? [];
  const templates = templatesQuery.data ?? [];
  const systemLabel = (id: string | null | undefined) => {
    if (!id) return "—";
    const s = (systemsQuery.data?.items ?? []).find((x) => x.id === id);
    return s ? `${s.name}${s.code ? ` (${s.code})` : ""}` : id;
  };
  const equipmentLabel = (id: string | null | undefined) => {
    if (!id) return "—";
    const eq = (equipmentQuery.data?.items ?? []).find((x) => x.id === id);
    return eq ? `${eq.name}${eq.tag ? ` (${eq.tag})` : ""}` : id;
  };

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">HVAC profiles &amp; templates</h1>
      <p className="mt-1 text-sm text-slate-400">
        HVAC engineering data for {project.name} — schedules, setpoints and operating modes.
        These are engineering records only, not a live control path.
      </p>

      {applyResult && (
        <div className="mt-6 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200" role="status">
          <p>
            <strong>Template “{applyResult.key}” applied — template-derived drafts.</strong> The
            items below were created from the template and are drafts until reviewed: check each
            one (system, equipment, IO points, profiles, control sequence) before relying on it.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
            {applyResult.result.system_id && <li>System: {applyResult.result.system_id}</li>}
            {(applyResult.result.equipment_ids ?? []).length > 0 && (
              <li>Equipment ({applyResult.result.equipment_ids?.length}): {applyResult.result.equipment_ids?.join(", ")}</li>
            )}
            {(applyResult.result.io_point_ids ?? []).length > 0 && (
              <li>IO points ({applyResult.result.io_point_ids?.length}): {applyResult.result.io_point_ids?.join(", ")}</li>
            )}
            {(applyResult.result.profile_ids ?? []).length > 0 && (
              <li>HVAC profiles ({applyResult.result.profile_ids?.length}): {applyResult.result.profile_ids?.join(", ")}</li>
            )}
            {applyResult.result.control_sequence_id && (
              <li>Control sequence: {applyResult.result.control_sequence_id}</li>
            )}
          </ul>
          <Button className="mt-3" onClick={() => setApplyResult(null)} size="sm" type="button" variant="outline">
            Dismiss
          </Button>
        </div>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Template library</CardTitle>
          <CardDescription>
            Built-in HVAC templates (AHU, FCU, VAV and more when the backend provides them).
            Applying a template creates the starter system, equipment, IO points, profiles and
            control sequence for this project.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {templatesQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load templates: {errorText(templatesQuery.error)}
            </p>
          )}
          {templatesQuery.isSuccess && templates.length === 0 && (
            <p className="text-sm text-slate-400">No HVAC templates are available from the backend yet.</p>
          )}
          {applyError && <p className="text-sm text-red-300" role="alert">{applyError}</p>}
          {templates.map((t) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={t.key}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{t.name}</span>
                  <span className="block text-xs text-slate-500">
                    {t.system_type ? `${t.system_type} · ` : ""}
                    {(t.equipment?.length ?? 0)} equipment · {(t.io_points?.length ?? 0)} IO points
                  </span>
                </span>
                <Badge variant="secondary">template</Badge>
              </div>
              {t.description && <p className="mt-1 text-slate-400">{t.description}</p>}
              {t.sequence_outline && (
                <p className="mt-1 text-xs text-slate-500">Sequence outline: {t.sequence_outline}</p>
              )}
              {canWrite && (
                <div className="mt-2">
                  {applyKey === t.key ? (
                    <div className="space-y-3 rounded-md border border-amber-500/40 p-3">
                      <p className="text-sm text-amber-200">
                        Apply “{t.name}” to this project? This creates a new system, equipment, IO
                        points, HVAC profiles and a control sequence. The created items are
                        template-derived drafts until reviewed.
                      </p>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-300" htmlFor={`apply-prefix-${t.key}`}>Name prefix (optional)</label>
                          <Input id={`apply-prefix-${t.key}`} onChange={(e) => setApplyPrefix(e.target.value)} placeholder="e.g. L2-AHU" value={applyPrefix} />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-300" htmlFor={`apply-building-${t.key}`}>Building (optional)</label>
                          <select
                            className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                            id={`apply-building-${t.key}`}
                            onChange={(e) => setApplyBuildingId(e.target.value)}
                            value={applyBuildingId}
                          >
                            <option value="">— none —</option>
                            {(buildingsQuery.data?.items ?? []).map((b) => (
                              <option key={b.id} value={b.id}>{b.name}</option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-300" htmlFor={`apply-system-${t.key}`}>System name (optional)</label>
                          <Input id={`apply-system-${t.key}`} onChange={(e) => setApplySystemName(e.target.value)} placeholder="e.g. AHU-01" value={applySystemName} />
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button disabled={applyBusy} onClick={() => void onApplyTemplate(t)} type="button">
                          {applyBusy ? "Applying…" : "Confirm — apply template"}
                        </Button>
                        <Button
                          onClick={() => {
                            setApplyKey(null);
                            setApplyError(null);
                          }}
                          type="button"
                          variant="ghost"
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      onClick={() => {
                        setApplyKey(t.key);
                        setApplyPrefix("");
                        setApplyBuildingId("");
                        setApplySystemName("");
                        setApplyError(null);
                      }}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      Apply template…
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>HVAC profiles ({profilesQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Schedule, setpoint and operating-mode profiles linked to a system or equipment.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <select
            aria-label="Filter by profile type"
            className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setPage(1);
            }}
            value={typeFilter}
          >
            <option value="">All types</option>
            {PROFILE_TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          {profilesQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load HVAC profiles: {errorText(profilesQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {profilesQuery.isSuccess && profiles.length === 0 && (
            <p className="text-sm text-slate-400">No HVAC profiles yet in this project.</p>
          )}
          {profiles.map((p) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={p.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{p.name}</span>
                  <span className="block text-xs text-slate-500">
                    {p.profile_type} · system: {systemLabel(p.system_id)} · equipment: {equipmentLabel(p.equipment_id)}
                  </span>
                </span>
                <Badge variant="secondary">{p.profile_type}</Badge>
              </div>
              <pre className="mt-1 overflow-x-auto whitespace-pre-wrap text-xs text-slate-400">
                {JSON.stringify(p.settings ?? {}, null, 2)}
              </pre>
              <div className="mt-2 flex flex-wrap gap-2">
                {canWrite && (
                  <Button onClick={() => startEdit(p)} size="sm" type="button" variant="outline">Edit</Button>
                )}
                {canDelete &&
                  (confirmDeleteId === p.id ? (
                    <Button onClick={() => void onDelete(p)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(p.id)} size="sm" type="button" variant="destructive">Delete</Button>
                  ))}
              </div>
            </div>
          ))}
          {profilesQuery.isSuccess && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={profilesQuery.data.page}
              pageSize={profilesQuery.data.page_size}
              totalItems={profilesQuery.data.total_items}
              totalPages={profilesQuery.data.total_pages}
            />
          )}
          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit HVAC profile" : "Add an HVAC profile"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hvac-name">Name</label>
                  <Input id="hvac-name" onChange={(e) => setName(e.target.value)} required value={name} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hvac-type">Profile type</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="hvac-type"
                    onChange={(e) => setProfileType(e.target.value)}
                    value={profileType}
                  >
                    {PROFILE_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hvac-system">System (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="hvac-system"
                    onChange={(e) => setSystemId(e.target.value)}
                    value={systemId}
                  >
                    <option value="">— none —</option>
                    {(systemsQuery.data?.items ?? []).map((s) => (
                      <option key={s.id} value={s.id}>{s.name}{s.code ? ` (${s.code})` : ""}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="hvac-equipment">Equipment (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="hvac-equipment"
                    onChange={(e) => setEquipmentId(e.target.value)}
                    value={equipmentId}
                  >
                    <option value="">— none —</option>
                    {(equipmentQuery.data?.items ?? []).map((eq) => (
                      <option key={eq.id} value={eq.id}>{eq.name}{eq.tag ? ` (${eq.tag})` : ""}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="hvac-settings">Settings (JSON object)</label>
                <textarea
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-slate-100"
                  id="hvac-settings"
                  onChange={(e) => setSettingsText(e.target.value)}
                  placeholder='{"setpoint_c": 21, "schedule": "08:00-18:00"}'
                  rows={5}
                  value={settingsText}
                />
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add HVAC profile"}</Button>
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
