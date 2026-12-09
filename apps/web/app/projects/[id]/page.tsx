"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from "@tanstack/react-table";
import Link from "next/link";
import { use, useMemo, useState } from "react";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  ApiError,
  createBuilding,
  createController,
  createEquipment,
  createSystem,
  deleteBuilding,
  deleteController,
  deleteEquipment,
  deleteSystem,
  getIoPointsForProject,
  getProject,
  listBuildings,
  listControllers,
  listEquipment,
  listSystems,
  updateBuilding,
  updateController,
  updateEquipment,
  updateSystem,
  type Building,
  type BuildingInput,
  type Controller,
  type ControllerInput,
  type Equipment,
  type EquipmentInput,
  type System,
  type SystemInput,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_WRITE = ["owner", "admin", "engineer"];
const CAN_DELETE = ["owner", "admin"];

const SYSTEM_TYPES = ["hvac", "electrical", "plumbing", "fire_alarm", "security", "bms", "other"];
const EQUIPMENT_TYPES = ["ahu", "chiller", "boiler", "pump", "fan", "vav", "sensor", "valve", "damper", "other"];
const CONTROLLER_TYPES = ["ddc", "plc", "bms_controller", "gateway", "other"];

type PointRow = {
  address: string;
  description: string;
  name: string;
  pointType: string;
  unit: string | null;
};

const columnHelper = createColumnHelper<PointRow>();

const columns = [
  columnHelper.accessor("name", { header: "Point" }),
  columnHelper.accessor("pointType", { header: "Type" }),
  columnHelper.accessor("address", { header: "Tag / Address" }),
  columnHelper.accessor("unit", { header: "Unit", cell: (info) => info.getValue() ?? "—" }),
  columnHelper.accessor("description", { header: "Description" }),
];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

function Select({
  id,
  label,
  onChange,
  options,
  required,
  value,
}: {
  id: string;
  label: string;
  onChange: (value: string) => void;
  options: { label: string; value: string }[];
  required?: boolean;
  value: string;
}) {
  return (
    <div className="space-y-2">
      <label className="text-sm font-medium" htmlFor={id}>{label}</label>
      <select
        className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
        id={id}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        value={value}
      >
        <option value="">— none —</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </div>
  );
}

// ---------------------------------------------------------------- buildings
function BuildingsSection({
  canDelete,
  canWrite,
  orgId,
  projectId,
}: {
  canDelete: boolean;
  canWrite: boolean;
  orgId: string | undefined;
  projectId: string;
}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const q = useQuery({
    queryFn: () => listBuildings(projectId, orgId, page, pageSize),
    queryKey: ["buildings", projectId, orgId, page, pageSize],
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [floors, setFloors] = useState("");
  const [floorArea, setFloorArea] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setName("");
    setCode("");
    setAddress("");
    setFloors("");
    setFloorArea("");
    setDescription("");
  }

  function startEdit(b: Building) {
    setEditingId(b.id);
    setName(b.name);
    setCode(b.code ?? "");
    setAddress(b.address ?? "");
    setFloors(b.floors == null ? "" : String(b.floors));
    setFloorArea(b.floor_area_m2 == null ? "" : String(b.floor_area_m2));
    setDescription(b.description ?? "");
    setError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const input: BuildingInput = {
      address: address.trim() || undefined,
      code: code.trim() || undefined,
      description: description.trim() || undefined,
      floor_area_m2: floorArea.trim() === "" ? undefined : Number(floorArea),
      floors: floors.trim() === "" ? undefined : Number(floors),
      name: name.trim(),
    };
    try {
      if (editingId) {
        await updateBuilding(editingId, input, orgId);
      } else {
        await createBuilding(projectId, input, orgId);
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["buildings", projectId] });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string) {
    setError(null);
    try {
      await deleteBuilding(id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["buildings", projectId] });
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  const items = q.data?.items ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Buildings ({q.data?.total_items ?? "…"})</CardTitle>
        <CardDescription>Buildings in this project. Create, edit (owner/admin/engineer) and delete (owner/admin).</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isError && <p className="text-sm text-amber-300" role="alert">Could not load buildings: {errorText(q.error)}</p>}
        {q.isSuccess && items.length === 0 && <p className="text-sm text-slate-400">No buildings yet in this project.</p>}
        {items.map((b) => (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-3 py-2 text-sm" key={b.id}>
            <span>
              <span className="block font-medium text-slate-100">{b.name}</span>
              <span className="text-xs text-slate-500">
                {b.code ?? "No code"}{b.address ? ` · ${b.address}` : ""}{b.floors != null ? ` · ${b.floors} floors` : ""}
              </span>
            </span>
            <span className="flex gap-2">
              {canWrite && (
                <Button onClick={() => startEdit(b)} size="sm" type="button" variant="outline">Edit</Button>
              )}
              {canDelete &&
                (confirmDeleteId === b.id ? (
                  <Button onClick={() => void onDelete(b.id)} size="sm" type="button" variant="destructive">
                    Confirm delete
                  </Button>
                ) : (
                  <Button onClick={() => setConfirmDeleteId(b.id)} size="sm" type="button" variant="destructive">
                    Delete
                  </Button>
                ))}
            </span>
          </div>
        ))}
        {q.isSuccess && (
          <PaginationControls
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            page={q.data.page}
            pageSize={q.data.page_size}
            totalItems={q.data.total_items}
            totalPages={q.data.total_pages}
          />
        )}
        {canWrite && (
          <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
            <p className="font-medium text-slate-200">{editingId ? "Edit building" : "Add a building"}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="building-name">Building name</label>
                <Input id="building-name" onChange={(e) => setName(e.target.value)} required value={name} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="building-code">Building code (optional)</label>
                <Input id="building-code" onChange={(e) => setCode(e.target.value)} value={code} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="building-address">Address (optional)</label>
                <Input id="building-address" onChange={(e) => setAddress(e.target.value)} value={address} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="building-floors">Floors (optional)</label>
                <Input id="building-floors" inputMode="numeric" onChange={(e) => setFloors(e.target.value)} type="number" value={floors} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="building-area">Floor area m² (optional)</label>
                <Input id="building-area" inputMode="decimal" onChange={(e) => setFloorArea(e.target.value)} type="number" value={floorArea} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="building-description">Description (optional)</label>
                <Input id="building-description" onChange={(e) => setDescription(e.target.value)} value={description} />
              </div>
            </div>
            {error && <p className="text-sm text-red-300" role="alert">{error}</p>}
            <div className="flex gap-2">
              <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add building"}</Button>
              {editingId && (
                <Button onClick={resetForm} type="button" variant="ghost">Cancel edit</Button>
              )}
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ systems
function SystemsSection({
  canDelete,
  canWrite,
  orgId,
  projectId,
}: {
  canDelete: boolean;
  canWrite: boolean;
  orgId: string | undefined;
  projectId: string;
}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const q = useQuery({
    queryFn: () => listSystems(projectId, orgId, page, pageSize),
    queryKey: ["systems", projectId, orgId, page, pageSize],
  });
  const buildingsQuery = useQuery({
    queryFn: () => listBuildings(projectId, orgId, 1, 100),
    queryKey: ["buildings", projectId, orgId, 1, 100],
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [systemType, setSystemType] = useState("hvac");
  const [buildingId, setBuildingId] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setName("");
    setCode("");
    setSystemType("hvac");
    setBuildingId("");
    setDescription("");
  }

  function startEdit(s: System) {
    setEditingId(s.id);
    setName(s.name);
    setCode(s.code ?? "");
    setSystemType(s.system_type);
    setBuildingId(s.building_id ?? "");
    setDescription(s.description ?? "");
    setError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const input: SystemInput = {
      building_id: buildingId || null,
      code: code.trim() || undefined,
      description: description.trim() || undefined,
      name: name.trim(),
      system_type: systemType,
    };
    try {
      if (editingId) {
        await updateSystem(editingId, input, orgId);
      } else {
        await createSystem(projectId, input, orgId);
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["systems", projectId] });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string) {
    setError(null);
    try {
      await deleteSystem(id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["systems", projectId] });
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  const items = q.data?.items ?? [];
  const buildingOptions = (buildingsQuery.data?.items ?? []).map((b) => ({ label: b.name, value: b.id }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Systems ({q.data?.total_items ?? "…"})</CardTitle>
        <CardDescription>Systems in this project, optionally in a building.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isError && <p className="text-sm text-amber-300" role="alert">Could not load systems: {errorText(q.error)}</p>}
        {q.isSuccess && items.length === 0 && <p className="text-sm text-slate-400">No systems yet in this project.</p>}
        {items.map((s) => (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-3 py-2 text-sm" key={s.id}>
            <span>
              <span className="block font-medium text-slate-100">{s.name}</span>
              <span className="text-xs text-slate-500">{s.system_type}{s.code ? ` · ${s.code}` : ""}</span>
            </span>
            <span className="flex gap-2">
              {canWrite && (
                <Button onClick={() => startEdit(s)} size="sm" type="button" variant="outline">Edit</Button>
              )}
              {canDelete &&
                (confirmDeleteId === s.id ? (
                  <Button onClick={() => void onDelete(s.id)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                ) : (
                  <Button onClick={() => setConfirmDeleteId(s.id)} size="sm" type="button" variant="destructive">Delete</Button>
                ))}
            </span>
          </div>
        ))}
        {q.isSuccess && (
          <PaginationControls
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            page={q.data.page}
            pageSize={q.data.page_size}
            totalItems={q.data.total_items}
            totalPages={q.data.total_pages}
          />
        )}
        {canWrite && (
          <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
            <p className="font-medium text-slate-200">{editingId ? "Edit system" : "Add a system"}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="system-name">System name</label>
                <Input id="system-name" onChange={(e) => setName(e.target.value)} required value={name} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="system-code">System code (optional)</label>
                <Input id="system-code" onChange={(e) => setCode(e.target.value)} value={code} />
              </div>
              <Select
                id="system-type"
                label="System type"
                onChange={setSystemType}
                options={SYSTEM_TYPES.map((t) => ({ label: t, value: t }))}
                value={systemType}
              />
              <Select
                id="system-building"
                label="Building (optional)"
                onChange={setBuildingId}
                options={buildingOptions}
                value={buildingId}
              />
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="system-description">Description (optional)</label>
                <Input id="system-description" onChange={(e) => setDescription(e.target.value)} value={description} />
              </div>
            </div>
            {error && <p className="text-sm text-red-300" role="alert">{error}</p>}
            <div className="flex gap-2">
              <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add system"}</Button>
              {editingId && (
                <Button onClick={resetForm} type="button" variant="ghost">Cancel edit</Button>
              )}
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- equipment
function EquipmentSection({
  canDelete,
  canWrite,
  orgId,
  projectId,
}: {
  canDelete: boolean;
  canWrite: boolean;
  orgId: string | undefined;
  projectId: string;
}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const q = useQuery({
    queryFn: () => listEquipment(projectId, orgId, page, pageSize),
    queryKey: ["equipment", projectId, orgId, page, pageSize],
  });
  const systemsQuery = useQuery({
    queryFn: () => listSystems(projectId, orgId, 1, 100),
    queryKey: ["systems", projectId, orgId, 1, 100],
  });
  const buildingsQuery = useQuery({
    queryFn: () => listBuildings(projectId, orgId, 1, 100),
    queryKey: ["buildings", projectId, orgId, 1, 100],
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [tag, setTag] = useState("");
  const [equipmentType, setEquipmentType] = useState("ahu");
  const [systemId, setSystemId] = useState("");
  const [buildingId, setBuildingId] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [model, setModel] = useState("");
  const [location, setLocation] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setName("");
    setCode("");
    setTag("");
    setEquipmentType("ahu");
    setSystemId("");
    setBuildingId("");
    setManufacturer("");
    setModel("");
    setLocation("");
    setDescription("");
  }

  function startEdit(eq: Equipment) {
    setEditingId(eq.id);
    setName(eq.name);
    setCode(eq.code ?? "");
    setTag(eq.tag ?? "");
    setEquipmentType(eq.equipment_type);
    setSystemId(eq.system_id ?? "");
    setBuildingId(eq.building_id ?? "");
    setManufacturer(eq.manufacturer ?? "");
    setModel(eq.model ?? "");
    setLocation(eq.location ?? "");
    setDescription(eq.description ?? "");
    setError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!systemId) {
      setError("Equipment belongs to a system — pick a system first.");
      return;
    }
    setBusy(true);
    const input: EquipmentInput = {
      building_id: buildingId || null,
      code: code.trim() || undefined,
      description: description.trim() || undefined,
      equipment_type: equipmentType,
      location: location.trim() || undefined,
      manufacturer: manufacturer.trim() || undefined,
      model: model.trim() || undefined,
      name: name.trim(),
      system_id: systemId,
      tag: tag.trim() || undefined,
    };
    try {
      if (editingId) {
        await updateEquipment(editingId, input, orgId);
      } else {
        await createEquipment(projectId, input, orgId);
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["equipment", projectId] });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string) {
    setError(null);
    try {
      await deleteEquipment(id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["equipment", projectId] });
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  const items = q.data?.items ?? [];
  const systemOptions = (systemsQuery.data?.items ?? []).map((s) => ({ label: s.name, value: s.id }));
  const buildingOptions = (buildingsQuery.data?.items ?? []).map((b) => ({ label: b.name, value: b.id }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Equipment ({q.data?.total_items ?? "…"})</CardTitle>
        <CardDescription>Equipment belongs to a system (required) and optionally a building.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isError && <p className="text-sm text-amber-300" role="alert">Could not load equipment: {errorText(q.error)}</p>}
        {q.isSuccess && items.length === 0 && <p className="text-sm text-slate-400">No equipment yet in this project.</p>}
        {items.map((eq) => (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-3 py-2 text-sm" key={eq.id}>
            <span>
              <span className="block font-medium text-slate-100">{eq.name}</span>
              <span className="text-xs text-slate-500">{eq.equipment_type}{eq.tag ? ` · ${eq.tag}` : ""}{eq.manufacturer ? ` · ${eq.manufacturer}` : ""}</span>
            </span>
            <span className="flex gap-2">
              {canWrite && (
                <Button onClick={() => startEdit(eq)} size="sm" type="button" variant="outline">Edit</Button>
              )}
              {canDelete &&
                (confirmDeleteId === eq.id ? (
                  <Button onClick={() => void onDelete(eq.id)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                ) : (
                  <Button onClick={() => setConfirmDeleteId(eq.id)} size="sm" type="button" variant="destructive">Delete</Button>
                ))}
            </span>
          </div>
        ))}
        {q.isSuccess && (
          <PaginationControls
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            page={q.data.page}
            pageSize={q.data.page_size}
            totalItems={q.data.total_items}
            totalPages={q.data.total_pages}
          />
        )}
        {canWrite && (
          <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
            <p className="font-medium text-slate-200">{editingId ? "Edit equipment" : "Add equipment"}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="equipment-name">Equipment name</label>
                <Input id="equipment-name" onChange={(e) => setName(e.target.value)} required value={name} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="equipment-tag">Tag (optional)</label>
                <Input id="equipment-tag" onChange={(e) => setTag(e.target.value)} placeholder="AHU-01" value={tag} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="equipment-code">Equipment code (optional)</label>
                <Input id="equipment-code" onChange={(e) => setCode(e.target.value)} value={code} />
              </div>
              <Select
                id="equipment-type"
                label="Equipment type"
                onChange={setEquipmentType}
                options={EQUIPMENT_TYPES.map((t) => ({ label: t, value: t }))}
                value={equipmentType}
              />
              <Select
                id="equipment-system"
                label="System (required)"
                onChange={setSystemId}
                options={systemOptions}
                required
                value={systemId}
              />
              <Select
                id="equipment-building"
                label="Building (optional)"
                onChange={setBuildingId}
                options={buildingOptions}
                value={buildingId}
              />
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="equipment-manufacturer">Manufacturer (optional)</label>
                <Input id="equipment-manufacturer" onChange={(e) => setManufacturer(e.target.value)} value={manufacturer} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="equipment-model">Model (optional)</label>
                <Input id="equipment-model" onChange={(e) => setModel(e.target.value)} value={model} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="equipment-location">Location (optional)</label>
                <Input id="equipment-location" onChange={(e) => setLocation(e.target.value)} value={location} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="equipment-description">Description (optional)</label>
                <Input id="equipment-description" onChange={(e) => setDescription(e.target.value)} value={description} />
              </div>
            </div>
            {error && <p className="text-sm text-red-300" role="alert">{error}</p>}
            <div className="flex gap-2">
              <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add equipment"}</Button>
              {editingId && (
                <Button onClick={resetForm} type="button" variant="ghost">Cancel edit</Button>
              )}
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

// --------------------------------------------------------------- controllers
function ControllersSection({
  canDelete,
  canWrite,
  orgId,
  projectId,
}: {
  canDelete: boolean;
  canWrite: boolean;
  orgId: string | undefined;
  projectId: string;
}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const q = useQuery({
    queryFn: () => listControllers(projectId, orgId, page, pageSize),
    queryKey: ["controllers", projectId, orgId, page, pageSize],
  });
  const buildingsQuery = useQuery({
    queryFn: () => listBuildings(projectId, orgId, 1, 100),
    queryKey: ["buildings", projectId, orgId, 1, 100],
  });
  const systemsQuery = useQuery({
    queryFn: () => listSystems(projectId, orgId, 1, 100),
    queryKey: ["systems", projectId, orgId, 1, 100],
  });
  const equipmentQuery = useQuery({
    queryFn: () => listEquipment(projectId, orgId, 1, 100),
    queryKey: ["equipment", projectId, orgId, 1, 100],
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [controllerType, setControllerType] = useState("ddc");
  const [buildingId, setBuildingId] = useState("");
  const [systemId, setSystemId] = useState("");
  const [equipmentId, setEquipmentId] = useState("");
  const [vendor, setVendor] = useState("");
  const [model, setModel] = useState("");
  const [firmware, setFirmware] = useState("");
  const [networkAddress, setNetworkAddress] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setName("");
    setCode("");
    setControllerType("ddc");
    setBuildingId("");
    setSystemId("");
    setEquipmentId("");
    setVendor("");
    setModel("");
    setFirmware("");
    setNetworkAddress("");
    setDescription("");
  }

  function startEdit(c: Controller) {
    setEditingId(c.id);
    setName(c.name);
    setCode(c.code ?? "");
    setControllerType(c.controller_type);
    setBuildingId(c.building_id ?? "");
    setSystemId(c.system_id ?? "");
    setEquipmentId(c.equipment_id ?? "");
    setVendor(c.vendor ?? "");
    setModel(c.model ?? "");
    setFirmware(c.firmware_version ?? "");
    setNetworkAddress(c.network_address ?? "");
    setDescription(c.description ?? "");
    setError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!buildingId && !systemId && !equipmentId) {
      setError("A controller must belong to a building, a system or an equipment item — pick at least one.");
      return;
    }
    setBusy(true);
    const input: ControllerInput = {
      building_id: buildingId || null,
      code: code.trim() || undefined,
      controller_type: controllerType,
      description: description.trim() || undefined,
      equipment_id: equipmentId || null,
      firmware_version: firmware.trim() || undefined,
      model: model.trim() || undefined,
      name: name.trim(),
      network_address: networkAddress.trim() || undefined,
      system_id: systemId || null,
      vendor: vendor.trim() || undefined,
    };
    try {
      if (editingId) {
        await updateController(editingId, input, orgId);
      } else {
        await createController(projectId, input, orgId);
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["controllers", projectId] });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string) {
    setError(null);
    try {
      await deleteController(id, orgId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["controllers", projectId] });
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  const items = q.data?.items ?? [];
  const buildingOptions = (buildingsQuery.data?.items ?? []).map((b) => ({ label: b.name, value: b.id }));
  const systemOptions = (systemsQuery.data?.items ?? []).map((s) => ({ label: s.name, value: s.id }));
  const equipmentOptions = (equipmentQuery.data?.items ?? []).map((e) => ({ label: e.name, value: e.id }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Controllers ({q.data?.total_items ?? "…"})</CardTitle>
        <CardDescription>
          A controller must belong to a building, a system or an equipment item (at least one).
          The network address is informational only — no endpoint opens a live connection.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {q.isError && <p className="text-sm text-amber-300" role="alert">Could not load controllers: {errorText(q.error)}</p>}
        {q.isSuccess && items.length === 0 && <p className="text-sm text-slate-400">No controllers yet in this project.</p>}
        {items.map((c) => (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-3 py-2 text-sm" key={c.id}>
            <span>
              <span className="block font-medium text-slate-100">{c.name}</span>
              <span className="text-xs text-slate-500">{c.controller_type}{c.vendor ? ` · ${c.vendor}` : ""}{c.network_address ? ` · ${c.network_address}` : ""}</span>
            </span>
            <span className="flex gap-2">
              {canWrite && (
                <Button onClick={() => startEdit(c)} size="sm" type="button" variant="outline">Edit</Button>
              )}
              {canDelete &&
                (confirmDeleteId === c.id ? (
                  <Button onClick={() => void onDelete(c.id)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                ) : (
                  <Button onClick={() => setConfirmDeleteId(c.id)} size="sm" type="button" variant="destructive">Delete</Button>
                ))}
            </span>
          </div>
        ))}
        {q.isSuccess && (
          <PaginationControls
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            page={q.data.page}
            pageSize={q.data.page_size}
            totalItems={q.data.total_items}
            totalPages={q.data.total_pages}
          />
        )}
        {canWrite && (
          <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
            <p className="font-medium text-slate-200">{editingId ? "Edit controller" : "Add a controller"}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="controller-name">Controller name</label>
                <Input id="controller-name" onChange={(e) => setName(e.target.value)} required value={name} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="controller-code">Controller code (optional)</label>
                <Input id="controller-code" onChange={(e) => setCode(e.target.value)} value={code} />
              </div>
              <Select
                id="controller-type"
                label="Controller type"
                onChange={setControllerType}
                options={CONTROLLER_TYPES.map((t) => ({ label: t, value: t }))}
                value={controllerType}
              />
              <Select
                id="controller-building"
                label="Building (at least one parent required)"
                onChange={setBuildingId}
                options={buildingOptions}
                value={buildingId}
              />
              <Select
                id="controller-system"
                label="System"
                onChange={setSystemId}
                options={systemOptions}
                value={systemId}
              />
              <Select
                id="controller-equipment"
                label="Equipment"
                onChange={setEquipmentId}
                options={equipmentOptions}
                value={equipmentId}
              />
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="controller-vendor">Vendor (optional)</label>
                <Input id="controller-vendor" onChange={(e) => setVendor(e.target.value)} value={vendor} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="controller-model">Model (optional)</label>
                <Input id="controller-model" onChange={(e) => setModel(e.target.value)} value={model} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="controller-firmware">Firmware version (optional)</label>
                <Input id="controller-firmware" onChange={(e) => setFirmware(e.target.value)} value={firmware} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="controller-network">Network address (optional, informational only)</label>
                <Input id="controller-network" onChange={(e) => setNetworkAddress(e.target.value)} value={networkAddress} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="controller-description">Description (optional)</label>
                <Input id="controller-description" onChange={(e) => setDescription(e.target.value)} value={description} />
              </div>
            </div>
            {error && <p className="text-sm text-red-300" role="alert">{error}</p>}
            <div className="flex gap-2">
              <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add controller"}</Button>
              {editingId && (
                <Button onClick={resetForm} type="button" variant="ghost">Cancel edit</Button>
              )}
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

// --------------------------------------------------------------------- page
/**
 * Project detail (Phase 2): protected route. Live project + IO points
 * from the API, plus full buildings / systems / equipment / controllers
 * management wired to the real endpoints. No demo fallback: an unknown
 * or cross-organisation id is an honest "not found".
 */
export default function ProjectDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const auth = useRequireAuth();
  const orgId = auth.activeOrganisation?.id;
  const projectQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProject(id, orgId),
    queryKey: ["project", id, orgId],
  });
  const [ioPage, setIoPage] = useState(1);
  const [ioPageSize, setIoPageSize] = useState(20);
  const pointsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getIoPointsForProject(id, orgId, ioPage, ioPageSize),
    queryKey: ["io-points", id, orgId, ioPage, ioPageSize],
  });
  const [sorting, setSorting] = useState<SortingState>([]);
  const [filter, setFilter] = useState("");

  const live = projectQuery.isSuccess && pointsQuery.isSuccess;
  const rows: PointRow[] = useMemo(() => {
    if (!live) return [];
    return pointsQuery.data.items.map((p) => ({
      address: p.tag ?? p.signal_type ?? "—",
      description: p.description ?? "",
      name: p.name,
      pointType: p.point_type,
      unit: p.engineering_unit ?? p.unit ?? null,
    }));
  }, [live, pointsQuery.data]);

  const table = useReactTable({
    columns,
    data: rows,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    onSortingChange: setSorting,
    state: { globalFilter: filter, sorting },
  });

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  if (projectQuery.isError) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Project not found</h1>
        <p className="mt-2 text-sm text-slate-400">
          No project with id <code className="font-mono">{id}</code> exists in this organisation
          (the API returned an error — it may belong to another organisation).
        </p>
        <Link className="mt-4 inline-block text-sky-400 hover:underline" href="/projects">← Back to projects</Link>
      </div>
    );
  }

  const project = projectQuery.data;
  if (!project) return null;
  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);
  const canDelete = auth.activeRole !== null && CAN_DELETE.includes(auth.activeRole);
  const counts: Record<string, number> = rows.reduce<Record<string, number>>((acc, r) => {
    acc[r.pointType] = (acc[r.pointType] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href="/projects">← All projects</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">{project.name}</h1>
      <p className="mt-1 text-sm text-slate-400">
        {project.client_name ?? "No client"} · {project.code ?? "No code"} · {project.status}
      </p>
      {project.description && <p className="mt-2 text-sm text-slate-400">{project.description}</p>}

      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader><CardTitle>Requirements</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Extracted requirements, human review (verify / reject) and advisory AI review.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/requirements`}>Open requirements →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Control sequences — SDS / SOO</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Sequences with versions, AI drafts (labelled DRAFT) and human approval.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/sequences`}>Open sequences →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Hot Loop Check (HLC)</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Hot Loop Checks — live-loop verification of sensor → controller → actuator, with outcome, tester and date.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/hlc`}>Open Hot Loop Checks →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Test cases — FAT / SFAT / SAT</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Acceptance test cases with ordered steps, execution history and witness/approver sign-off.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/tests`}>Open test cases →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>HVAC profiles &amp; templates</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Schedule, setpoint and operating-mode profiles, plus the built-in AHU/FCU/VAV template library.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/hvac`}>Open HVAC →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>BACnet / Modbus — offline tools</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Offline point mappings: import, export and validation. No live device connection.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/protocols`}>Open protocols →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Reports</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Project summary, IO list and test summary reports, generated asynchronously.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/reports`}>Open reports →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Siemens workspace</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Offline workspace for Siemens project data — imports and manual entry. No live ABT Site connection.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/siemens`}>Open Siemens →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Desigo CC workspace</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Offline workspace for Desigo CC project data — imports and manual entry. No live Desigo CC connection.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/desigo`}>Open Desigo →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Graphics</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Graphic definitions: elements with positions, bound to IO points. The viewer lists stored mappings; no live rendering.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/graphics`}>Open graphics →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Alarms</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Alarm definitions with acknowledge / resolve and state history.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/alarms`}>Open alarms →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Trends</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Trend definitions, series ingest and analysis (min / max / mean, gaps, anomaly flags).</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/trends`}>Open trends →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>QA / QC issues</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Quality issues with the open → verified → closed lifecycle, comments and AI explanation (advisory only).</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/qa-qc`}>Open QA / QC →</Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Handover</CardTitle></CardHeader>
          <CardContent className="text-sm text-slate-400">
            <p>Handover packages: checklists, linked documents, backend readiness and sign-off.</p>
            <Link className="mt-2 inline-block text-sky-400 hover:underline" href={`/projects/${id}/handover`}>Open handover →</Link>
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-4">
        {(Object.keys(counts).length > 0 ? Object.keys(counts) : ["AI", "AO", "DI", "DO"]).map((type) => (
          <Card key={type}><CardHeader><CardTitle className="text-sm font-medium text-slate-400">{type} points</CardTitle></CardHeader><CardContent><p className="text-3xl font-bold">{counts[type] ?? 0}</p></CardContent></Card>
        ))}
      </div>

      <div className="mt-6 grid gap-4">
        <BuildingsSection canDelete={canDelete} canWrite={canWrite} orgId={orgId} projectId={id} />
        <SystemsSection canDelete={canDelete} canWrite={canWrite} orgId={orgId} projectId={id} />
        <EquipmentSection canDelete={canDelete} canWrite={canWrite} orgId={orgId} projectId={id} />
        <ControllersSection canDelete={canDelete} canWrite={canWrite} orgId={orgId} projectId={id} />
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>IO list</CardTitle>
          <CardDescription>
            {pointsQuery.data ? `${pointsQuery.data.total_items} live IO points` : "Live IO points"} — click a
            column header to sort, type to filter the current page.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Input
            className="mb-4 max-w-sm"
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter points…"
            value={filter}
          />
          {pointsQuery.isError && (
            <p className="mb-4 text-sm text-amber-300" role="alert">
              Could not load IO points: {errorText(pointsQuery.error)}
            </p>
          )}
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((hg) => (
                <TableRow key={hg.id}>
                  {hg.headers.map((header) => (
                    <TableHead key={header.id}>
                      <button
                        className="font-medium text-slate-400 hover:text-slate-100"
                        onClick={header.column.getToggleSortingHandler()}
                        type="button"
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {header.column.getIsSorted() === "asc" ? " ↑" : header.column.getIsSorted() === "desc" ? " ↓" : ""}
                      </button>
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>
                  ))}
                </TableRow>
              ))}
              {table.getRowModel().rows.length === 0 && (
                <TableRow><TableCell colSpan={columns.length}>No points match the filter.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
          {pointsQuery.isSuccess && (
            <div className="mt-4">
              <PaginationControls
                onPageChange={setIoPage}
                onPageSizeChange={(size) => {
                  setIoPageSize(size);
                  setIoPage(1);
                }}
                page={pointsQuery.data.page}
                pageSize={pointsQuery.data.page_size}
                totalItems={pointsQuery.data.total_items}
                totalPages={pointsQuery.data.total_pages}
              />
            </div>
          )}
          <p className="mt-4 text-xs text-slate-500">
            Live data from GET /api/v1/projects/:id/io-points, scoped to the active organisation.
            Bulk import, export and validation live on the IO List page.
          </p>
        </CardContent>
      </Card>
      <div className="mt-4"><Badge variant="outline">Status: {project.status}</Badge></div>
    </div>
  );
}
