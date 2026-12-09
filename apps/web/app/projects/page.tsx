"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { DemoBanner } from "@/components/demo-banner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ApiError, createProject, getProjects, type Project } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { demoProjects, type DemoProject } from "@/lib/demo-data";

const CAN_WRITE = ["owner", "admin", "engineer"];

/** Narrows the live/demo project union for rendering. */
function isLiveProject(p: Project | DemoProject): p is Project {
  return "organisation_id" in p;
}

/**
 * Projects (Phase 1): protected route. Live list from GET /api/v1/projects
 * in the active organisation; project creation via POST /api/v1/projects
 * (owner/admin/engineer only — the backend enforces this; the form is
 * hidden for other roles). Demo data is shown ONLY as a labelled fallback
 * when the API is unreachable.
 */
export default function ProjectsPage() {
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const projectsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getProjects(orgId),
    queryKey: ["projects", orgId],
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
  const projects: Project[] = live ? projectsQuery.data : [];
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
      await queryClient.invalidateQueries({ queryKey: ["projects", orgId] });
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not create the project.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Projects</h1>
      <p className="mt-1 text-sm text-slate-400">HVAC, BACnet and Modbus engineering projects.</p>
      {!live && (
        <div className="mt-6">
          <DemoBanner context="The API could not be reached, so all projects listed here are demo data" />
        </div>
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
        {(live ? projects : demoProjects).map((p) => (
          <Card key={p.id}>
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <CardTitle className="text-base">{p.name}</CardTitle>
                <Badge variant="secondary">{p.status}</Badge>
              </div>
              <CardDescription>
                {isLiveProject(p) ? (p.client_name ?? p.code ?? "No client / code set") : p.site}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {isLiveProject(p) ? (
                <p className="text-slate-400">{p.description ?? "No description."}</p>
              ) : (
                <p className="text-slate-400">Type: <span className="text-slate-200">{p.type}</span> · IO points: <span className="text-slate-200">{p.points}</span></p>
              )}
              <Link className="inline-block font-medium text-sky-400 hover:underline" href={`/projects/${p.id}`}>Open project →</Link>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
