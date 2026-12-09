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
  acknowledgeAlarm,
  createAlarm,
  deleteAlarm,
  getAlarm,
  getIoPointsForProject,
  getProject,
  listAlarmHistory,
  listAlarms,
  listEquipment,
  resolveAlarm,
  updateAlarm,
  type Alarm,
  type AlarmInput,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import {
  ALARM_SEVERITIES,
  ALARM_STATES,
  canAcknowledgeAlarm,
  canResolveAlarm,
  compareAlarmSeverity,
} from "@/lib/phase5";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];
/** Acknowledge/resolve roles (API §24): owner, admin, engineer, qa. */
const CAN_ACT = ["owner", "admin", "engineer", "qa"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

/**
 * Alarms (API_SPECIFICATION §24, DATABASE_SCHEMA §10.2). Definitions
 * with a state machine: acknowledge only from `active`, resolve from
 * `active`/`acknowledged` (illegal → 409 conflict). History is the
 * backend's GET .../alarms/{id}/history (audit events with from/to
 * states and actor) plus the alarm's own timestamps.
 */
export default function AlarmsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);
  const canAct = auth.activeRole !== null && CAN_ACT.includes(auth.activeRole);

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
  const [state, setState] = useState("");
  const [severity, setSeverity] = useState("");
  const [sortBy, setSortBy] = useState("created_at");
  const [sortDir, setSortDir] = useState("desc");
  const listQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listAlarms(projectId, orgId, page, pageSize, {
        severity: severity || undefined,
        state: state || undefined,
      }),
    queryKey: ["alarms", projectId, orgId, page, pageSize, state, severity],
  });
  // The backend list takes no sort params (unknown params are
  // ignored), so sorting is client-side over the fetched page.
  const alarms = [...(listQuery.data?.items ?? [])].sort((a, b) => {
    if (sortBy === "severity") {
      const bySeverity = compareAlarmSeverity(a.severity, b.severity);
      return sortDir === "asc" ? -bySeverity : bySeverity;
    }
    const byCreated = (a.created_at ?? "").localeCompare(b.created_at ?? "");
    return sortDir === "asc" ? byCreated : -byCreated;
  });

  // ---- create / edit form ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [formSeverity, setFormSeverity] = useState("medium");
  const [ioPointId, setIoPointId] = useState("");
  const [equipmentId, setEquipmentId] = useState("");
  const [condition, setCondition] = useState("");
  const [threshold, setThreshold] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // ---- detail + history ----
  const [detailId, setDetailId] = useState<string | null>(null);
  const detailQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(detailId),
    queryFn: () => getAlarm(projectId, detailId as string, orgId),
    queryKey: ["alarm", projectId, detailId, orgId],
  });
  const historyQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(detailId),
    queryFn: () => listAlarmHistory(projectId, detailId as string, orgId, 1, 20),
    queryKey: ["alarm-history", projectId, detailId, orgId],
    retry: false,
  });

  function resetForm() {
    setEditingId(null);
    setName("");
    setFormSeverity("medium");
    setIoPointId("");
    setEquipmentId("");
    setCondition("");
    setThreshold("");
    setFormError(null);
  }

  function startEdit(a: Alarm) {
    setEditingId(a.id);
    setName(a.name);
    setFormSeverity(a.severity);
    setIoPointId(a.io_point_id ?? "");
    setEquipmentId(a.equipment_id ?? "");
    setCondition(a.condition ?? "");
    setThreshold(a.threshold_value != null ? String(a.threshold_value) : "");
    setFormError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setFormError("Name is required.");
      return;
    }
    let thresholdValue: number | undefined;
    if (threshold.trim()) {
      const n = Number(threshold);
      if (!Number.isFinite(n)) {
        setFormError("Threshold must be a number.");
        return;
      }
      thresholdValue = n;
    }
    const input: AlarmInput = {
      condition: condition.trim() || undefined,
      equipment_id: equipmentId || undefined,
      io_point_id: ioPointId || undefined,
      name: name.trim(),
      severity: formSeverity,
      threshold_value: thresholdValue,
    };
    setBusy(true);
    try {
      if (editingId) await updateAlarm(projectId, editingId, input, orgId);
      else await createAlarm(projectId, input, orgId);
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["alarms", projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(a: Alarm) {
    setActionError(null);
    try {
      await deleteAlarm(projectId, a.id, orgId);
      setConfirmDeleteId(null);
      if (detailId === a.id) setDetailId(null);
      await queryClient.invalidateQueries({ queryKey: ["alarms", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  async function onAcknowledge(a: Alarm) {
    setActionError(null);
    try {
      await acknowledgeAlarm(projectId, a.id, orgId);
      await queryClient.invalidateQueries({ queryKey: ["alarms", projectId] });
      await queryClient.invalidateQueries({ queryKey: ["alarm", projectId, a.id] });
      await queryClient.invalidateQueries({ queryKey: ["alarm-history", projectId, a.id] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  async function onResolve(a: Alarm) {
    setActionError(null);
    try {
      await resolveAlarm(projectId, a.id, orgId);
      await queryClient.invalidateQueries({ queryKey: ["alarms", projectId] });
      await queryClient.invalidateQueries({ queryKey: ["alarm", projectId, a.id] });
      await queryClient.invalidateQueries({ queryKey: ["alarm-history", projectId, a.id] });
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
  const equipmentLabel = (eqId: string | null | undefined) => {
    if (!eqId) return "—";
    const eq = (equipmentQuery.data?.items ?? []).find((x) => x.id === eqId);
    return eq ? `${eq.name}${eq.tag ? ` (${eq.tag})` : ""}` : eqId;
  };
  const detail = detailQuery.data;
  const history = historyQuery.data?.items ?? [];

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">Alarms</h1>
      <p className="mt-1 text-sm text-slate-400">
        Alarm definitions for {project.name}: acknowledge from active, resolve from active or acknowledged.
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Alarms ({listQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Definitions with their current state.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Filter by state"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setState(e.target.value);
                setPage(1);
              }}
              value={state}
            >
              <option value="">All states</option>
              {ALARM_STATES.map((s) => (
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
              {ALARM_SEVERITIES.map((s) => (
                <option key={s} value={s}>{s}</option>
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
              Could not load alarms: {errorText(listQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {listQuery.isSuccess && alarms.length === 0 && (
            <p className="text-sm text-slate-400">No alarms yet in this project.</p>
          )}
          {alarms.map((a) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={a.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-slate-100">{a.name}</span>
                  <span className="block text-xs text-slate-500">
                    severity: {a.severity} · state: {a.state}
                    {a.condition ? ` · ${a.condition}` : ""}
                    {a.threshold_value != null ? ` · threshold ${a.threshold_value}` : ""} · IO point: {ioLabel(a.io_point_id)} · equipment: {equipmentLabel(a.equipment_id)}
                  </span>
                </span>
                <span className="flex gap-2">
                  <Badge variant="secondary">{a.severity}</Badge>
                  <Badge variant="outline">{a.state}</Badge>
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button onClick={() => setDetailId(detailId === a.id ? null : a.id)} size="sm" type="button" variant="outline">
                  {detailId === a.id ? "Hide detail" : "Detail & history"}
                </Button>
                {canAct && canAcknowledgeAlarm(a.state) && (
                  <Button onClick={() => void onAcknowledge(a)} size="sm" type="button" variant="outline">Acknowledge</Button>
                )}
                {canAct && canResolveAlarm(a.state) && (
                  <Button onClick={() => void onResolve(a)} size="sm" type="button" variant="outline">Resolve</Button>
                )}
                {canWrite && (
                  <Button onClick={() => startEdit(a)} size="sm" type="button" variant="outline">Edit</Button>
                )}
                {canDelete &&
                  (confirmDeleteId === a.id ? (
                    <Button onClick={() => void onDelete(a)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(a.id)} size="sm" type="button" variant="destructive">Delete</Button>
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
            <div className="rounded-md border border-slate-700 px-3 py-3 text-sm" role="region" aria-label="Alarm detail">
              {detailQuery.isError && (
                <p className="text-sm text-amber-300" role="alert">
                  Could not load alarm detail: {errorText(detailQuery.error)}
                </p>
              )}
              {detail && (
                <>
                  <p className="font-medium text-slate-100">
                    {detail.name} — {detail.severity} · {detail.state}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Created {detail.created_at ?? "—"}
                    {detail.acknowledged_at ? ` · acknowledged ${detail.acknowledged_at}` : ""}
                    {detail.resolved_at ? ` · resolved ${detail.resolved_at}` : ""}
                  </p>
                  {canAct && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {canAcknowledgeAlarm(detail.state) && (
                        <Button onClick={() => void onAcknowledge(detail)} size="sm" type="button" variant="outline">Acknowledge</Button>
                      )}
                      {canResolveAlarm(detail.state) && (
                        <Button onClick={() => void onResolve(detail)} size="sm" type="button" variant="outline">Resolve</Button>
                      )}
                    </div>
                  )}
                  <p className="mt-4 font-medium text-slate-200">History</p>
                  <ul className="mt-1 space-y-1 text-xs text-slate-400">
                    <li>created — {detail.created_at ?? "—"}</li>
                    {detail.acknowledged_at && (
                      <li>
                        acknowledged — {detail.acknowledged_at}
                        {detail.acknowledged_by ? ` by ${detail.acknowledged_by}` : ""}
                      </li>
                    )}
                    {detail.resolved_at && <li>resolved — {detail.resolved_at}</li>}
                  </ul>
                  {historyQuery.isSuccess && history.length > 0 && (
                    <table className="mt-2 w-full border-collapse text-xs">
                      <thead>
                        <tr className="text-left text-slate-400">
                          <th className="border border-slate-800 px-2 py-1">When</th>
                          <th className="border border-slate-800 px-2 py-1">Event</th>
                          <th className="border border-slate-800 px-2 py-1">Transition</th>
                          <th className="border border-slate-800 px-2 py-1">Actor</th>
                        </tr>
                      </thead>
                      <tbody>
                        {history.map((h, i) => (
                          <tr key={`${h.created_at}-${i}`}>
                            <td className="border border-slate-800 px-2 py-1">{h.created_at}</td>
                            <td className="border border-slate-800 px-2 py-1">{h.event}</td>
                            <td className="border border-slate-800 px-2 py-1">
                              {h.from_state ?? "—"} → {h.to_state ?? "—"}
                            </td>
                            <td className="border border-slate-800 px-2 py-1">{h.actor_id ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {historyQuery.isError && (
                    <p className="mt-2 text-xs text-slate-500">
                      History could not be loaded: {errorText(historyQuery.error)}
                    </p>
                  )}
                  {historyQuery.isSuccess && history.length === 0 && (
                    <p className="mt-2 text-xs text-slate-500">
                      No recorded transitions yet — the timestamps above are the recorded state
                      transitions.
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit alarm" : "Add an alarm"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="alarm-name">Name *</label>
                  <Input id="alarm-name" onChange={(e) => setName(e.target.value)} value={name} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="alarm-severity">Severity</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="alarm-severity"
                    onChange={(e) => setFormSeverity(e.target.value)}
                    value={formSeverity}
                  >
                    {ALARM_SEVERITIES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="alarm-io-point">IO point (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="alarm-io-point"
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
                  <label className="text-sm font-medium" htmlFor="alarm-equipment">Equipment (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="alarm-equipment"
                    onChange={(e) => setEquipmentId(e.target.value)}
                    value={equipmentId}
                  >
                    <option value="">— none —</option>
                    {(equipmentQuery.data?.items ?? []).map((eq) => (
                      <option key={eq.id} value={eq.id}>{eq.name}{eq.tag ? ` (${eq.tag})` : ""}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="alarm-condition">Condition (optional)</label>
                  <Input id="alarm-condition" onChange={(e) => setCondition(e.target.value)} placeholder="e.g. value > threshold" value={condition} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="alarm-threshold">Threshold value (optional)</label>
                  <Input id="alarm-threshold" inputMode="decimal" onChange={(e) => setThreshold(e.target.value)} placeholder="e.g. 28.5" value={threshold} />
                </div>
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add alarm"}</Button>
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
