"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ApiError, createProject, getProjects } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_WRITE = ["owner", "admin", "engineer"];

/**
 * Projects (Phase 2): protected route. Live paginated list from
 * GET /api/v1/projects in the active organisation (Phase 2 envelope);
 * project creation via POST /api/v1/projects (owner/admin/engineer
 * only — the backend enforces this; the form is hidden for other
 * roles). No demo fallback: when the API cannot be reached the page
 * says so instead of showing fictional projects.
 */
export default function ProjectsPage() {
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const projectsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProjects(orgId, page, pageSize),
    queryKey: ["projects", orgId, page, pageSize],
  });
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  const live = projectsQuery.isSuccess;
  const projects = live ? projectsQuery.data.items : [];
  const canWrite = auth.activeRole !== null && CAN_WRITE.includes(auth.activeRole);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await createProject({ code: code.trim() || undefined, description: description.trim() || undefined, name: name.trim() }, orgId);
      setName("");
      setCode("");
      setDescription("");
      setPage(1);
      await queryClient.invalidateQueries({ queryKey: ["projects", orgId] });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.friendlyMessage() : "Could not create the project.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Projects</h1>
      <p className="mt-1 text-sm text-slate-400">HVAC, BACnet and Modbus engineering projects.</p>
      {projectsQuery.isError && (
        <p className="mt-6 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">
          Could not load projects:{" "}
          {projectsQuery.error instanceof ApiError
            ? projectsQuery.error.friendlyMessage()
            : "the API could not be reached."}
        </p>
      )}
      {live && projects.length === 0 && (
        <p className="mt-6 text-sm text-slate-400">No projects yet in {auth.activeOrganisation?.name}.</p>
      )}
      {canWrite && live && (
        <Card className="mt-6 max-w-2xl">
          <CardHeader><CardTitle>New project</CardTitle><CardDescription>Create a project in {auth.activeOrganisation?.name}.</CardDescription></CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={onCreate}>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="project-name">Name</label>
                <Input id="project-name" onChange={(e) => setName(e.target.value)} placeholder="Riverside Office — HVAC Controls" required value={name} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="project-code">Code (optional)</label>
                <Input id="project-code" onChange={(e) => setCode(e.target.value)} placeholder="RIV-001" value={code} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="project-description">Description (optional)</label>
                <Input id="project-description" onChange={(e) => setDescription(e.target.value)} placeholder="AHU + chilled water controls" value={description} />
              </div>
              {error && <p className="text-sm text-red-300" role="alert">{error}</p>}
              <Button disabled={busy} type="submit">{busy ? "Creating…" : "Create project"}</Button>
            </form>
          </CardContent>
        </Card>
      )}
      <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {projects.map((p) => (
          <Card key={p.id}>
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <CardTitle className="text-base">{p.name}</CardTitle>
                <Badge variant="secondary">{p.status}</Badge>
              </div>
              <CardDescription>{p.client_name ?? p.code ?? "No client / code set"}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p className="text-slate-400">{p.description ?? "No description."}</p>
              <Link className="inline-block font-medium text-sky-400 hover:underline" href={`/projects/${p.id}`}>Open project →</Link>
            </CardContent>
          </Card>
        ))}
      </div>
      {live && (
        <div className="mt-6">
          <PaginationControls
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            page={projectsQuery.data.page}
            pageSize={projectsQuery.data.page_size}
            totalItems={projectsQuery.data.total_items}
            totalPages={projectsQuery.data.total_pages}
          />
        </div>
      )}
    </div>
  );
}
