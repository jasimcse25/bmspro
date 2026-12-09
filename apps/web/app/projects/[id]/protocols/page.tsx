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
  createBacnetMapping,
  createModbusMapping,
  deleteBacnetMapping,
  deleteModbusMapping,
  getIoPointsForProject,
  getProject,
  getProtocolExportUrl,
  importProtocolMappings,
  listBacnetMappings,
  listModbusMappings,
  updateBacnetMapping,
  updateModbusMapping,
  validateProtocolMappings,
  type BacnetMapping,
  type ModbusMapping,
  type ProtocolImportSummary,
  type ProtocolKind,
  type ValidateResponse,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import {
  BACNET_OBJECT_TYPES,
  MODBUS_DATA_TYPES,
  MODBUS_REGISTER_TYPES,
  downloadTextFile,
  formatProtocolImportError,
  protocolCsvRows,
  protocolCsvTemplate,
} from "@/lib/phase4";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

type Mapping = BacnetMapping | ModbusMapping;

/**
 * BACnet / Modbus offline tools (API_SPECIFICATION §21, DATABASE_SCHEMA
 * §9.2–9.3). Mappings are imported/exported/validated as files.
 *
 * Offline tools only — no live BACnet/Modbus connection. No device is
 * scanned or contacted from this page.
 */
export default function ProtocolsPage({ params }: { params: Promise<{ id: string }> }) {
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

  const [kind, setKind] = useState<ProtocolKind>("bacnet");
  const ioQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => getIoPointsForProject(projectId, orgId, 1, 100),
    queryKey: ["io-points", projectId, orgId, 1, 100],
  });

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [search, setSearch] = useState("");
  const bacnetQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId) && kind === "bacnet",
    queryFn: () =>
      listBacnetMappings(projectId, orgId, page, pageSize, { search: search.trim() || undefined }),
    queryKey: ["bacnet-mappings", projectId, orgId, page, pageSize, search],
  });
  const modbusQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId) && kind === "modbus",
    queryFn: () =>
      listModbusMappings(projectId, orgId, page, pageSize, { search: search.trim() || undefined }),
    queryKey: ["modbus-mappings", projectId, orgId, page, pageSize, search],
  });
  const mappings: Mapping[] = kind === "bacnet" ? (bacnetQuery.data?.items ?? []) : (modbusQuery.data?.items ?? []);
  const listData = kind === "bacnet" ? bacnetQuery.data : modbusQuery.data;
  const listError = kind === "bacnet" ? bacnetQuery.error : modbusQuery.error;
  const listIsSuccess = kind === "bacnet" ? bacnetQuery.isSuccess : modbusQuery.isSuccess;

  // ---- create / edit form ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [ioPointId, setIoPointId] = useState("");
  // BACnet fields
  const [deviceInstance, setDeviceInstance] = useState("");
  const [objectType, setObjectType] = useState("analog-input");
  const [objectInstance, setObjectInstance] = useState("");
  const [objectName, setObjectName] = useState("");
  // Modbus fields
  const [deviceAddress, setDeviceAddress] = useState("");
  const [registerType, setRegisterType] = useState("holding_register");
  const [registerAddress, setRegisterAddress] = useState("");
  const [dataType, setDataType] = useState("uint16");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setIoPointId("");
    setDeviceInstance("");
    setObjectType("analog-input");
    setObjectInstance("");
    setObjectName("");
    setDeviceAddress("");
    setRegisterType("holding_register");
    setRegisterAddress("");
    setDataType("uint16");
    setFormError(null);
  }

  function startEdit(m: Mapping) {
    setEditingId(m.id);
    setIoPointId(m.io_point_id ?? "");
    if (kind === "bacnet") {
      const b = m as BacnetMapping;
      setDeviceInstance(b.device_instance != null ? String(b.device_instance) : "");
      setObjectType(b.object_type ?? "analog-input");
      setObjectInstance(b.object_instance != null ? String(b.object_instance) : "");
      setObjectName(b.object_name ?? "");
    } else {
      const mb = m as ModbusMapping;
      setDeviceAddress(mb.device_address != null ? String(mb.device_address) : "");
      setRegisterType(mb.register_type ?? "holding_register");
      setRegisterAddress(mb.register_address != null ? String(mb.register_address) : "");
      setDataType(mb.data_type ?? "uint16");
    }
    setFormError(null);
  }

  function parseIntField(raw: string, label: string, min: number, max?: number): number | undefined {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    if (!Number.isInteger(n) || n < min || (max !== undefined && n > max)) {
      throw new Error(
        max === undefined
          ? `${label} must be an integer >= ${min}.`
          : `${label} must be an integer between ${min} and ${max}.`,
      );
    }
    return n;
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    let payload: Record<string, unknown>;
    try {
      payload =
        kind === "bacnet"
          ? {
              device_instance: parseIntField(deviceInstance, "Device instance", 0),
              io_point_id: ioPointId || undefined,
              object_instance: parseIntField(objectInstance, "Object instance", 0),
              object_name: objectName.trim() || undefined,
              object_type: objectType,
            }
          : {
              data_type: dataType,
              device_address: parseIntField(deviceAddress, "Device address", 0, 247),
              io_point_id: ioPointId || undefined,
              register_address: parseIntField(registerAddress, "Register address", 0),
              register_type: registerType,
            };
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Invalid number.");
      return;
    }
    setBusy(true);
    try {
      if (kind === "bacnet") {
        if (editingId) {
          await updateBacnetMapping(projectId, editingId, payload as Parameters<typeof updateBacnetMapping>[2], orgId);
        } else {
          await createBacnetMapping(projectId, payload as Parameters<typeof createBacnetMapping>[1], orgId);
        }
      } else if (editingId) {
        await updateModbusMapping(projectId, editingId, payload as Parameters<typeof updateModbusMapping>[2], orgId);
      } else {
        await createModbusMapping(projectId, payload as Parameters<typeof createModbusMapping>[1], orgId);
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: [`${kind}-mappings`, projectId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(m: Mapping) {
    setActionError(null);
    try {
      if (kind === "bacnet") await deleteBacnetMapping(projectId, m.id, orgId);
      else await deleteModbusMapping(projectId, m.id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: [`${kind}-mappings`, projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  // ---- import / validate ----
  const importInputRef = useRef<HTMLInputElement>(null);
  const validateInputRef = useRef<HTMLInputElement>(null);
  const [importSummary, setImportSummary] = useState<ProtocolImportSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [validateResult, setValidateResult] = useState<ValidateResponse | null>(null);
  const [validateClientIssues, setValidateClientIssues] = useState<{ errors: string[]; row: number }[] | null>(null);
  const [validateError, setValidateError] = useState<string | null>(null);
  const [validateBusy, setValidateBusy] = useState(false);

  async function onImportFile(file: File) {
    setImportError(null);
    setImportSummary(null);
    setImportBusy(true);
    try {
      const summary = await importProtocolMappings(kind, projectId, file, orgId);
      setImportSummary(summary);
      await queryClient.invalidateQueries({ queryKey: [`${kind}-mappings`, projectId] });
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
    setValidateClientIssues(null);
    setValidateBusy(true);
    try {
      const text = await file.text();
      const { issues, rows } = protocolCsvRows(kind, text);
      setValidateClientIssues(issues.length > 0 ? issues : null);
      const res = await validateProtocolMappings(kind, projectId, rows as Record<string, unknown>[], orgId);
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
  const kindLabel = kind === "bacnet" ? "BACnet" : "Modbus";

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">BACnet / Modbus — offline tools</h1>
      <p className="mt-1 text-sm text-slate-400">
        Offline point mappings for {project.name}: import, export and validate mapping files.
      </p>
      <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200" role="note">
        <strong>Offline tools only — no live BACnet/Modbus connection.</strong> No device is
        scanned or contacted from this page. Mappings are file data only.
      </p>

      <div className="mt-6 flex gap-2" role="tablist" aria-label="Protocol">
        {(["bacnet", "modbus"] as ProtocolKind[]).map((k) => (
          <Button
            key={k}
            onClick={() => {
              setKind(k);
              setPage(1);
              setEditingId(null);
              setImportSummary(null);
              setValidateResult(null);
              setValidateClientIssues(null);
            }}
            role="tab"
            aria-selected={kind === k}
            type="button"
            variant={kind === k ? "default" : "outline"}
          >
            {k === "bacnet" ? "BACnet" : "Modbus"}
          </Button>
        ))}
      </div>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{kindLabel} mappings ({listData?.total_items ?? "…"})</CardTitle>
          <CardDescription>
            {kind === "bacnet"
              ? "Device instance + object type / instance / name, linked to an IO point."
              : "Device address (0–247) + register type / address / data type, linked to an IO point."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Input
            aria-label="Search mappings"
            className="w-56"
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search object name…"
            value={search}
          />
          {listError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load mappings: {errorText(listError)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {listIsSuccess && mappings.length === 0 && (
            <p className="text-sm text-slate-400">No {kindLabel} mappings yet in this project.</p>
          )}
          {mappings.map((m) => (
            <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={m.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {kind === "bacnet" ? (
                    <>
                      <span className="font-medium text-slate-100">
                        {(m as BacnetMapping).object_name ?? "—"} · {(m as BacnetMapping).object_type ?? "—"}
                      </span>
                      <span className="block text-xs text-slate-500">
                        device {(m as BacnetMapping).device_instance ?? "—"} · object instance{" "}
                        {(m as BacnetMapping).object_instance ?? "—"} · IO point: {ioLabel(m.io_point_id)}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="font-medium text-slate-100">
                        {(m as ModbusMapping).register_type ?? "—"} @ {(m as ModbusMapping).register_address ?? "—"}
                      </span>
                      <span className="block text-xs text-slate-500">
                        device address {(m as ModbusMapping).device_address ?? "—"} · data type{" "}
                        {(m as ModbusMapping).data_type ?? "—"} · IO point: {ioLabel(m.io_point_id)}
                      </span>
                    </>
                  )}
                </span>
                {(m as BacnetMapping).source_file_storage_key && (
                  <Badge variant="secondary">imported</Badge>
                )}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {canWrite && (
                  <Button onClick={() => startEdit(m)} size="sm" type="button" variant="outline">Edit</Button>
                )}
                {canDelete &&
                  (confirmDeleteId === m.id ? (
                    <Button onClick={() => void onDelete(m)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                  ) : (
                    <Button onClick={() => setConfirmDeleteId(m.id)} size="sm" type="button" variant="destructive">Delete</Button>
                  ))}
              </div>
            </div>
          ))}
          {listIsSuccess && listData && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={listData.page}
              pageSize={listData.page_size}
              totalItems={listData.total_items}
              totalPages={listData.total_pages}
            />
          )}

          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? `Edit ${kindLabel} mapping` : `Add a ${kindLabel} mapping`}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="proto-io">IO point (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="proto-io"
                    onChange={(e) => setIoPointId(e.target.value)}
                    value={ioPointId}
                  >
                    <option value="">— none —</option>
                    {(ioQuery.data?.items ?? []).map((p) => (
                      <option key={p.id} value={p.id}>{p.name}{p.tag ? ` (${p.tag})` : ""}</option>
                    ))}
                  </select>
                </div>
                {kind === "bacnet" ? (
                  <>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="proto-device-instance">Device instance (optional)</label>
                      <Input id="proto-device-instance" inputMode="numeric" onChange={(e) => setDeviceInstance(e.target.value)} placeholder="e.g. 1" value={deviceInstance} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="proto-object-type">Object type</label>
                      <select
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                        id="proto-object-type"
                        onChange={(e) => setObjectType(e.target.value)}
                        value={objectType}
                      >
                        {BACNET_OBJECT_TYPES.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="proto-object-instance">Object instance (optional)</label>
                      <Input id="proto-object-instance" inputMode="numeric" onChange={(e) => setObjectInstance(e.target.value)} placeholder="e.g. 1" value={objectInstance} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="proto-object-name">Object name (optional)</label>
                      <Input id="proto-object-name" onChange={(e) => setObjectName(e.target.value)} value={objectName} />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="proto-device-address">Device address (0–247, optional)</label>
                      <Input id="proto-device-address" inputMode="numeric" onChange={(e) => setDeviceAddress(e.target.value)} placeholder="e.g. 1" value={deviceAddress} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="proto-register-type">Register type</label>
                      <select
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                        id="proto-register-type"
                        onChange={(e) => setRegisterType(e.target.value)}
                        value={registerType}
                      >
                        {MODBUS_REGISTER_TYPES.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="proto-register-address">Register address (optional)</label>
                      <Input id="proto-register-address" inputMode="numeric" onChange={(e) => setRegisterAddress(e.target.value)} placeholder="e.g. 40001" value={registerAddress} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="proto-data-type">Data type</label>
                      <select
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                        id="proto-data-type"
                        onChange={(e) => setDataType(e.target.value)}
                        value={dataType}
                      >
                        {MODBUS_DATA_TYPES.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                  </>
                )}
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : `Add ${kindLabel} mapping`}</Button>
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
          <CardDescription>File tools only. No device is contacted.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => downloadTextFile(`${kind}-mappings-template.csv`, protocolCsvTemplate(kind))}
              size="sm"
              type="button"
              variant="outline"
            >
              Download CSV template
            </Button>
            <a
              className="inline-flex items-center rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800"
              href={getProtocolExportUrl(kind, projectId)}
            >
              Export mappings as CSV
            </a>
          </div>

          {canWrite && (
            <>
              <div className="space-y-2 border-t border-slate-800 pt-4">
                <label className="text-sm font-medium" htmlFor="proto-import-file">Import CSV file</label>
                <input
                  accept=".csv"
                  className="block text-sm text-slate-300"
                  id="proto-import-file"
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
                      Imported {importSummary.created} · skipped {importSummary.skipped} ·{" "}
                      {importSummary.errors.length} row error{importSummary.errors.length === 1 ? "" : "s"}
                    </p>
                    {importSummary.errors.length > 0 && (
                      <table className="mt-2 w-full border-collapse text-xs">
                        <thead>
                          <tr className="text-left text-slate-400">
                            <th className="border border-slate-800 px-2 py-1">Row</th>
                            <th className="border border-slate-800 px-2 py-1">Issue</th>
                          </tr>
                        </thead>
                        <tbody>
                          {importSummary.errors.map((err, i) => (
                            <tr key={i}>
                              <td className="border border-slate-800 px-2 py-1">
                                {typeof err === "object" && err !== null && typeof (err as Record<string, unknown>).row === "number"
                                  ? String((err as Record<string, unknown>).row)
                                  : "—"}
                              </td>
                              <td className="border border-slate-800 px-2 py-1">{formatProtocolImportError(err)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-2 border-t border-slate-800 pt-4">
                <label className="text-sm font-medium" htmlFor="proto-validate-file">Validate a CSV file (no import)</label>
                <input
                  accept=".csv"
                  className="block text-sm text-slate-300"
                  id="proto-validate-file"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void onValidateFile(f);
                  }}
                  ref={validateInputRef}
                  type="file"
                />
                {validateBusy && <p className="text-sm text-slate-400">Validating…</p>}
                {validateError && <p className="text-sm text-red-300" role="alert">{validateError}</p>}
                {validateClientIssues && (
                  <p className="text-sm text-amber-300" role="alert">
                    Client-side check found {validateClientIssues.length} row issue
                    {validateClientIssues.length === 1 ? "" : "s"} before upload — see the table below.
                  </p>
                )}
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
