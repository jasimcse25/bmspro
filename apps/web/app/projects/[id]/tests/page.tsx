"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useEffect, useState } from "react";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  createTestCase,
  createTestExecution,
  deleteTestCase,
  getIoPointsForProject,
  getProject,
  getTestCase,
  listRequirements,
  listTestCases,
  listTestExecutions,
  signOffTestExecution,
  updateTestCase,
  type TestCase,
  type TestExecution,
  type TestStep,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { TEST_TYPE_LABELS, buildStepResults } from "@/lib/phase4";

const CAN_WRITE = ["owner", "admin", "engineer", "qa"];
const CAN_DELETE = ["owner", "admin"];
const TEST_TYPES = ["fat", "sfat", "sat"];
const CASE_STATUSES = ["draft", "ready", "deprecated"];
// Real backend execution statuses (app/models/testing.py): passed /
// failed — not pass / fail. Step results are still pass/fail/skip/blocked.
const EXECUTION_STATUSES = ["passed", "failed", "blocked", "skipped"];
const EXECUTION_FILTER_STATUSES = ["not_run", "in_progress", "passed", "failed", "blocked", "skipped"];
const STEP_RESULT_OPTIONS = ["pass", "fail", "skip", "blocked"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

function typeBadge(testType: string) {
  return <Badge variant="secondary">{TEST_TYPE_LABELS[testType] ?? testType}</Badge>;
}

function caseStatusBadge(status: string) {
  if (status === "ready") return <Badge variant="success">ready</Badge>;
  if (status === "deprecated") return <Badge variant="secondary">deprecated</Badge>;
  return <Badge variant="outline">draft</Badge>;
}

function executionBadge(status: string) {
  if (status === "passed") return <Badge variant="success">passed</Badge>;
  if (status === "failed") return <Badge variant="destructive">failed</Badge>;
  if (status === "blocked") return <Badge variant="warning">blocked</Badge>;
  if (status === "in_progress") return <Badge variant="warning">in progress</Badge>;
  if (status === "not_run") return <Badge variant="outline">not run</Badge>;
  return <Badge variant="secondary">skipped</Badge>;
}

/**
 * Test cases and executions — FAT / SFAT (Site Factory Acceptance Test)
 * / SAT (API_SPECIFICATION §19, DATABASE_SCHEMA §8). A case has
 * ordered steps, an expected result, and links to requirements and IO
 * points. Executions are immutable history: there is no edit UI for
 * an execution — a failed run is re-run as a new execution. Each
 * execution can be signed off once as witness and once as approver.
 */
export default function TestsPage({ params }: { params: Promise<{ id: string }> }) {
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

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const casesQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () =>
      listTestCases(projectId, orgId, page, pageSize, {
        search: search.trim() || undefined,
        status: statusFilter || undefined,
        test_type: typeFilter || undefined,
      }),
    queryKey: ["test-cases", projectId, orgId, page, pageSize, typeFilter, statusFilter, search],
  });

  const requirementsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listRequirements(projectId, orgId, 1, 100),
    queryKey: ["requirements", projectId, orgId, 1, 100],
  });
  const ioQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => getIoPointsForProject(projectId, orgId, 1, 100),
    queryKey: ["io-points", projectId, orgId, 1, 100],
  });

  // ---- selected case + detail ----
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const caseQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(selectedId),
    queryFn: () => getTestCase(projectId, selectedId as string, orgId),
    queryKey: ["test-case", projectId, selectedId, orgId],
  });
  const [execStatusFilter, setExecStatusFilter] = useState("");
  const executionsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(selectedId),
    queryFn: () => listTestExecutions(projectId, selectedId as string, orgId, undefined, execStatusFilter || undefined),
    queryKey: ["test-executions", projectId, selectedId, orgId, execStatusFilter],
  });
  // Extra pages loaded via "Load more" (cursor pagination).
  const [execExtra, setExecExtra] = useState<TestExecution[]>([]);
  const [execCursor, setExecCursor] = useState<string | null>(null);
  const [execLoadingMore, setExecLoadingMore] = useState(false);
  const [execMoreError, setExecMoreError] = useState<string | null>(null);
  useEffect(() => {
    setExecExtra([]);
    setExecCursor(null);
    setExecMoreError(null);
  }, [selectedId, execStatusFilter]);
  useEffect(() => {
    setExecCursor(executionsQuery.data?.next_cursor ?? null);
  }, [executionsQuery.data?.next_cursor]);

  async function loadMoreExecutions() {
    if (!selectedId || !execCursor) return;
    setExecLoadingMore(true);
    setExecMoreError(null);
    try {
      const pageData = await listTestExecutions(projectId, selectedId, orgId, execCursor, execStatusFilter || undefined);
      setExecExtra((prev) => [...prev, ...pageData.items]);
      setExecCursor(pageData.next_cursor ?? null);
    } catch (cause) {
      setExecMoreError(errorText(cause));
    } finally {
      setExecLoadingMore(false);
    }
  }

  // ---- create / edit form ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [title, setTitle] = useState("");
  const [testType, setTestType] = useState("fat");
  const [caseStatus, setCaseStatus] = useState("draft");
  const [description, setDescription] = useState("");
  const [preconditions, setPreconditions] = useState("");
  const [expectedResult, setExpectedResult] = useState("");
  const [steps, setSteps] = useState<TestStep[]>([{ action: "", expected: "" }]);
  const [selectedReqIds, setSelectedReqIds] = useState<string[]>([]);
  const [selectedIoIds, setSelectedIoIds] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setReference("");
    setTitle("");
    setTestType("fat");
    setCaseStatus("draft");
    setDescription("");
    setPreconditions("");
    setExpectedResult("");
    setSteps([{ action: "", expected: "" }]);
    setSelectedReqIds([]);
    setSelectedIoIds([]);
    setFormError(null);
  }

  function startEdit(c: TestCase) {
    setEditingId(c.id);
    setReference(c.reference);
    setTitle(c.title);
    setTestType(c.test_type);
    setCaseStatus(c.status);
    setDescription(c.description ?? "");
    setPreconditions(c.preconditions ?? "");
    setExpectedResult(c.expected_result ?? "");
    setSteps((c.steps ?? []).length > 0 ? [...(c.steps ?? [])] : [{ action: "", expected: "" }]);
    setSelectedReqIds(c.requirement_ids ?? []);
    setSelectedIoIds(c.io_point_ids ?? []);
    setFormError(null);
  }

  function toggleId(list: string[], id: string, set: (v: string[]) => void) {
    set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }

  function setStep(idx: number, patch: Partial<TestStep>) {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  }

  function moveStep(idx: number, dir: -1 | 1) {
    setSteps((prev) => {
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item as TestStep);
      return next;
    });
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const cleanSteps = steps
      .map((s) => ({ action: (s.action ?? "").trim(), expected: (s.expected ?? "").trim() }))
      .filter((s) => s.action !== "" || s.expected !== "");
    if (cleanSteps.length === 0) {
      setFormError("Add at least one step — a test case needs ordered steps.");
      return;
    }
    setBusy(true);
    try {
      // Real backend (app/schemas/testing.py, extra=forbid): create
      // accepts no `status` (a case is always created as draft) and
      // PATCH accepts no `test_type`/`reference`.
      const shared = {
        description: description.trim() || undefined,
        expected_result: expectedResult.trim() || undefined,
        io_point_ids: selectedIoIds,
        preconditions: preconditions.trim() || undefined,
        requirement_ids: selectedReqIds,
        steps: cleanSteps.map((s, i) => ({ action: s.action, expected: s.expected, step: i + 1 })),
        title: title.trim(),
      };
      if (editingId) {
        await updateTestCase(projectId, editingId, { ...shared, status: caseStatus }, orgId);
      } else {
        await createTestCase(
          projectId,
          { ...shared, reference: reference.trim(), test_type: testType },
          orgId,
        );
      }
      resetForm();
      await queryClient.invalidateQueries({ queryKey: ["test-cases", projectId] });
      if (editingId) await queryClient.invalidateQueries({ queryKey: ["test-case", projectId, editingId] });
    } catch (cause) {
      setFormError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(c: TestCase) {
    setActionError(null);
    try {
      await deleteTestCase(projectId, c.id, orgId);
      setConfirmDeleteId(null);
      if (selectedId === c.id) setSelectedId(null);
      await queryClient.invalidateQueries({ queryKey: ["test-cases", projectId] });
    } catch (cause) {
      setActionError(errorText(cause));
    }
  }

  // ---- record execution ----
  const [execStatus, setExecStatus] = useState("passed");
  const [execStepResults, setExecStepResults] = useState<Record<number, { notes?: string; result: string }>>({});
  const [execNotes, setExecNotes] = useState("");
  const [execAt, setExecAt] = useState("");
  const [execError, setExecError] = useState<string | null>(null);
  const [execBusy, setExecBusy] = useState(false);
  const [signOffError, setSignOffError] = useState<string | null>(null);
  const [signOffBusyId, setSignOffBusyId] = useState<string | null>(null);

  useEffect(() => {
    setExecStepResults({});
    setExecNotes("");
    setExecAt("");
    setExecError(null);
    setSignOffError(null);
  }, [selectedId]);

  async function onRecordExecution(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId) return;
    setExecError(null);
    const detail = caseQuery.data;
    const stepCount = (detail?.steps ?? []).length;
    const stepResults = buildStepResults(stepCount, execStepResults);
    setExecBusy(true);
    try {
      await createTestExecution(
        projectId,
        selectedId,
        {
          executed_at: execAt ? new Date(execAt).toISOString() : undefined,
          result_notes: execNotes.trim() || undefined,
          status: execStatus,
          step_results: stepResults.length > 0 ? stepResults : undefined,
        },
        orgId,
      );
      setExecStepResults({});
      setExecNotes("");
      setExecAt("");
      await queryClient.invalidateQueries({ queryKey: ["test-executions", projectId, selectedId] });
      await queryClient.invalidateQueries({ queryKey: ["test-case", projectId, selectedId] });
      await queryClient.invalidateQueries({ queryKey: ["test-cases", projectId] });
    } catch (cause) {
      setExecError(errorText(cause));
    } finally {
      setExecBusy(false);
    }
  }

  async function onSignOff(execution: TestExecution, role: "witness" | "approver") {
    if (!selectedId) return;
    setSignOffError(null);
    setSignOffBusyId(`${execution.id}:${role}`);
    try {
      await signOffTestExecution(projectId, selectedId, execution.id, role, orgId);
      await queryClient.invalidateQueries({ queryKey: ["test-executions", projectId, selectedId] });
      await queryClient.invalidateQueries({ queryKey: ["test-case", projectId, selectedId] });
    } catch (cause) {
      const msg = errorText(cause);
      setSignOffError(
        cause instanceof ApiError && cause.status === 409
          ? `Already signed off as ${role} — one ${role} sign-off per execution. (${msg})`
          : cause instanceof ApiError && cause.status === 422
            ? `Only a passed execution can be signed off. (${msg})`
            : msg,
      );
    } finally {
      setSignOffBusyId(null);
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
  const items = casesQuery.data?.items ?? [];
  const grouped = TEST_TYPES.map((t) => ({
    items: items.filter((c) => c.test_type === t),
    type: t,
  })).filter((g) => g.items.length > 0 || typeFilter === g.type);
  const detail = caseQuery.data;
  const executions = [...(executionsQuery.data?.items ?? []), ...execExtra];
  const reqLabel = (reqId: string) => {
    const r = (requirementsQuery.data?.items ?? []).find((x) => x.id === reqId);
    return r ? `${r.reference} — ${r.title}` : reqId;
  };
  const ioLabel = (ioId: string) => {
    const p = (ioQuery.data?.items ?? []).find((x) => x.id === ioId);
    return p ? `${p.name}${p.tag ? ` (${p.tag})` : ""}` : ioId;
  };

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href={`/projects/${projectId}`}>← {project.name}</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">Test cases — FAT / SFAT / SAT</h1>
      <p className="mt-1 text-sm text-slate-400">
        Factory, Site Factory and Site Acceptance test cases for {project.name}, with ordered steps,
        linked requirements and IO points. Executions are immutable history — a run cannot be
        edited after the fact; a failed run is re-run as a new execution.
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Test cases ({casesQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>Grouped by type. Select a case to see its detail and execution history.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Filter by test type"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
              value={typeFilter}
            >
              <option value="">All types</option>
              {TEST_TYPES.map((t) => (
                <option key={t} value={t}>{TEST_TYPE_LABELS[t]}</option>
              ))}
            </select>
            <select
              aria-label="Filter by status"
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              value={statusFilter}
            >
              <option value="">All statuses</option>
              {CASE_STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <Input
              aria-label="Search test cases"
              className="w-56"
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search reference / title…"
              value={search}
            />
          </div>
          {casesQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load test cases: {errorText(casesQuery.error)}
            </p>
          )}
          {actionError && <p className="text-sm text-red-300" role="alert">{actionError}</p>}
          {casesQuery.isSuccess && items.length === 0 && (
            <p className="text-sm text-slate-400">No test cases yet in this project.</p>
          )}
          {grouped.map((g) => (
            <div key={g.type}>
              <h3 className="mt-2 text-sm font-semibold text-slate-200">{TEST_TYPE_LABELS[g.type]}</h3>
              <div className="mt-2 space-y-2">
                {g.items.map((c) => (
                  <div
                    className={`rounded-md border px-3 py-2 text-sm ${selectedId === c.id ? "border-sky-500/60 bg-sky-500/5" : "border-slate-800"}`}
                    key={c.id}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <span className="font-medium text-slate-100">{c.reference} — {c.title}</span>
                        <span className="block text-xs text-slate-500">
                          {(c.steps ?? []).length} step{(c.steps ?? []).length === 1 ? "" : "s"}
                          {c.latest_execution
                            ? ` · latest execution: ${c.latest_execution.status ?? "—"}${c.latest_execution.executed_at ? ` (${c.latest_execution.executed_at.slice(0, 10)})` : ""}`
                            : " · never executed"}
                        </span>
                      </span>
                      <span className="flex items-center gap-2">
                        {typeBadge(c.test_type)}
                        {caseStatusBadge(c.status)}
                      </span>
                    </div>
                    {c.description && <p className="mt-1 text-slate-400">{c.description}</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button onClick={() => setSelectedId(selectedId === c.id ? null : c.id)} size="sm" type="button" variant="outline">
                        {selectedId === c.id ? "Hide detail" : "Detail & executions"}
                      </Button>
                      {canWrite && (
                        <Button onClick={() => startEdit(c)} size="sm" type="button" variant="outline">Edit</Button>
                      )}
                      {canDelete &&
                        (confirmDeleteId === c.id ? (
                          <Button onClick={() => void onDelete(c)} size="sm" type="button" variant="destructive">Confirm delete</Button>
                        ) : (
                          <Button onClick={() => setConfirmDeleteId(c.id)} size="sm" type="button" variant="destructive">Delete</Button>
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {casesQuery.isSuccess && (
            <PaginationControls
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              page={casesQuery.data.page}
              pageSize={casesQuery.data.page_size}
              totalItems={casesQuery.data.total_items}
              totalPages={casesQuery.data.total_pages}
            />
          )}

          {selectedId && detail && (
            <div className="space-y-4 rounded-md border border-sky-500/40 p-4">
              <h3 className="font-medium text-slate-100">
                {detail.reference} — {detail.title} {typeBadge(detail.test_type)} {caseStatusBadge(detail.status)}
              </h3>
              {detail.preconditions && <p className="text-sm text-slate-400">Preconditions: {detail.preconditions}</p>}
              {detail.expected_result && <p className="text-sm text-slate-400">Expected result: {detail.expected_result}</p>}
              <div>
                <p className="text-sm font-medium text-slate-200">Steps</p>
                <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-slate-300">
                  {(detail.steps ?? []).map((s, i) => (
                    <li key={i}>
                      {s.action ?? ""}
                      {s.expected ? <span className="text-slate-500"> — expected: {s.expected}</span> : ""}
                    </li>
                  ))}
                </ol>
              </div>
              {(detail.requirement_ids?.length ?? 0) > 0 && (
                <p className="text-sm text-slate-400">
                  Requirements: {(detail.requirement_ids ?? []).map(reqLabel).join(", ")}
                </p>
              )}
              {(detail.io_point_ids?.length ?? 0) > 0 && (
                <p className="text-sm text-slate-400">
                  IO points: {(detail.io_point_ids ?? []).map(ioLabel).join(", ")}
                </p>
              )}

              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-sm font-medium text-slate-200">Execution history ({executions.length})</h4>
                  <select
                    aria-label="Filter executions by status"
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                    onChange={(e) => setExecStatusFilter(e.target.value)}
                    value={execStatusFilter}
                  >
                    <option value="">All statuses</option>
                    {EXECUTION_FILTER_STATUSES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
                <p className="mt-1 text-xs text-slate-500">Executions are immutable — they cannot be edited, only re-run.</p>
                {executionsQuery.isError && (
                  <p className="mt-2 text-sm text-amber-300" role="alert">
                    Could not load executions: {errorText(executionsQuery.error)}
                  </p>
                )}
                {executionsQuery.isSuccess && executions.length === 0 && (
                  <p className="mt-2 text-sm text-slate-400">No executions recorded for this case yet.</p>
                )}
                {signOffError && <p className="mt-2 text-sm text-red-300" role="alert">{signOffError}</p>}
                <div className="mt-2 space-y-2">
                  {executions.map((ex) => (
                    <div className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={ex.id}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          <span className="font-medium text-slate-100">Run {ex.executed_at ? ex.executed_at.slice(0, 16).replace("T", " ") : ex.created_at?.slice(0, 16).replace("T", " ") ?? "—"}</span>
                          <span className="block text-xs text-slate-500">
                            {ex.executed_by ? `executed by ${ex.executed_by} · ` : ""}
                            {ex.evidence_storage_key ? `evidence: ${ex.evidence_storage_key} · ` : ""}
                            witnessed: {ex.witnessed_by ? `${ex.witnessed_by}${ex.witnessed_at ? ` (${ex.witnessed_at.slice(0, 10)})` : ""}` : "—"}
                            {" · "}approved: {ex.approved_by ? `${ex.approved_by}${ex.approved_at ? ` (${ex.approved_at.slice(0, 10)})` : ""}` : "—"}
                          </span>
                        </span>
                        {executionBadge(ex.status)}
                      </div>
                      {(ex.step_results?.length ?? 0) > 0 && (
                        <ul className="mt-1 space-y-0.5 text-xs text-slate-400">
                          {ex.step_results?.map((sr, i) => (
                            <li key={i}>
                              Step {String(sr.step)}: <strong className="text-slate-200">{sr.result}</strong>
                              {sr.notes ? ` — ${sr.notes}` : ""}
                            </li>
                          ))}
                        </ul>
                      )}
                      {ex.result_notes && <p className="mt-1 text-slate-300">Notes: {ex.result_notes}</p>}
                      {canWrite && ex.status === "passed" && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Button
                            disabled={Boolean(ex.witnessed_by) || signOffBusyId === `${ex.id}:witness`}
                            onClick={() => void onSignOff(ex, "witness")}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            {ex.witnessed_by ? "Witnessed ✓" : "Sign as witness"}
                          </Button>
                          <Button
                            disabled={Boolean(ex.approved_by) || signOffBusyId === `${ex.id}:approver`}
                            onClick={() => void onSignOff(ex, "approver")}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            {ex.approved_by ? "Approved ✓" : "Sign as approver"}
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                {execCursor && (
                  <Button className="mt-2" disabled={execLoadingMore} onClick={() => void loadMoreExecutions()} size="sm" type="button" variant="outline">
                    {execLoadingMore ? "Loading…" : "Load more executions"}
                  </Button>
                )}
                {execMoreError && <p className="mt-2 text-sm text-red-300" role="alert">{execMoreError}</p>}
              </div>

              {canWrite && (
                <form className="space-y-3 border-t border-slate-800 pt-4" onSubmit={onRecordExecution}>
                  <p className="font-medium text-slate-200">Record an execution</p>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="exec-status">Result</label>
                      <select
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                        id="exec-status"
                        onChange={(e) => setExecStatus(e.target.value)}
                        value={execStatus}
                      >
                        {EXECUTION_STATUSES.map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="exec-at">Executed at (optional)</label>
                      <Input id="exec-at" onChange={(e) => setExecAt(e.target.value)} type="datetime-local" value={execAt} />
                    </div>
                  </div>
                  {(detail.steps ?? []).length > 0 && (
                    <div className="space-y-2">
                      <span className="text-sm font-medium">Per-step results</span>
                      {(detail.steps ?? []).map((s, i) => {
                        const n = i + 1;
                        return (
                          <div className="grid items-center gap-2 rounded-md border border-slate-800 p-2 sm:grid-cols-[2rem_1fr_10rem]" key={i}>
                            <span className="text-sm text-slate-400">{n}.</span>
                            <span className="text-sm text-slate-300">{s.action ?? ""}</span>
                            <div className="flex gap-2">
                              <select
                                aria-label={`Result for step ${n}`}
                                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100"
                                onChange={(e) =>
                                  setExecStepResults((prev) => ({
                                    ...prev,
                                    [n]: { notes: prev[n]?.notes, result: e.target.value },
                                  }))
                                }
                                value={execStepResults[n]?.result ?? ""}
                              >
                                <option value="">— no result —</option>
                                {STEP_RESULT_OPTIONS.map((r) => (
                                  <option key={r} value={r}>{r}</option>
                                ))}
                              </select>
                              <Input
                                aria-label={`Notes for step ${n}`}
                                onChange={(e) =>
                                  setExecStepResults((prev) => ({
                                    ...prev,
                                    [n]: { notes: e.target.value, result: prev[n]?.result ?? "" },
                                  }))
                                }
                                placeholder="Notes (optional)"
                                value={execStepResults[n]?.notes ?? ""}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div className="space-y-2">
                    <label className="text-sm font-medium" htmlFor="exec-notes">Result notes (optional)</label>
                    <Input id="exec-notes" onChange={(e) => setExecNotes(e.target.value)} value={execNotes} />
                  </div>
                  {execError && <p className="text-sm text-red-300" role="alert">{execError}</p>}
                  <Button disabled={execBusy} type="submit">{execBusy ? "Recording…" : "Record execution"}</Button>
                </form>
              )}
            </div>
          )}
          {selectedId && caseQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load the selected test case: {errorText(caseQuery.error)}
            </p>
          )}

          {canWrite && (
            <form className="space-y-4 border-t border-slate-800 pt-4" onSubmit={onSubmit}>
              <p className="font-medium text-slate-200">{editingId ? "Edit test case" : "Add a test case"}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="tc-reference">Reference</label>
                  <Input id="tc-reference" onChange={(e) => setReference(e.target.value)} placeholder="FAT-001" required value={reference} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="tc-title">Title</label>
                  <Input id="tc-title" onChange={(e) => setTitle(e.target.value)} required value={title} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="tc-type">Test type</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="tc-type"
                    onChange={(e) => setTestType(e.target.value)}
                    value={testType}
                  >
                    {TEST_TYPES.map((t) => (
                      <option key={t} value={t}>{TEST_TYPE_LABELS[t]}</option>
                    ))}
                  </select>
                </div>
                {editingId && (
                  <div className="space-y-2">
                    <label className="text-sm font-medium" htmlFor="tc-status">Status</label>
                    <select
                      className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                      id="tc-status"
                      onChange={(e) => setCaseStatus(e.target.value)}
                      value={caseStatus}
                    >
                      {CASE_STATUSES.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="tc-description">Description (optional)</label>
                  <Input id="tc-description" onChange={(e) => setDescription(e.target.value)} value={description} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="tc-preconditions">Preconditions (optional)</label>
                  <Input id="tc-preconditions" onChange={(e) => setPreconditions(e.target.value)} value={preconditions} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="tc-expected">Expected result (optional)</label>
                  <Input id="tc-expected" onChange={(e) => setExpectedResult(e.target.value)} value={expectedResult} />
                </div>
              </div>
              <div className="space-y-2">
                <span className="text-sm font-medium">Ordered steps</span>
                {steps.map((s, i) => (
                  <div className="grid items-center gap-2 sm:grid-cols-[2rem_1fr_1fr_auto]" key={i}>
                    <span className="text-sm text-slate-400">{i + 1}.</span>
                    <Input
                      aria-label={`Step ${i + 1} action`}
                      onChange={(e) => setStep(i, { action: e.target.value })}
                      placeholder="Action"
                      value={s.action ?? ""}
                    />
                    <Input
                      aria-label={`Step ${i + 1} expected`}
                      onChange={(e) => setStep(i, { expected: e.target.value })}
                      placeholder="Expected (optional)"
                      value={s.expected ?? ""}
                    />
                    <span className="flex gap-1">
                      <Button disabled={i === 0} onClick={() => moveStep(i, -1)} size="sm" type="button" variant="outline">↑</Button>
                      <Button disabled={i === steps.length - 1} onClick={() => moveStep(i, 1)} size="sm" type="button" variant="outline">↓</Button>
                      <Button
                        disabled={steps.length <= 1}
                        onClick={() => setSteps((prev) => prev.filter((_, j) => j !== i))}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Remove
                      </Button>
                    </span>
                  </div>
                ))}
                <Button onClick={() => setSteps((prev) => [...prev, { action: "", expected: "" }])} size="sm" type="button" variant="outline">
                  + Add step
                </Button>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <span className="text-sm font-medium" id="tc-req-label">Linked requirements (optional)</span>
                  <div aria-labelledby="tc-req-label" className="grid max-h-40 gap-1 overflow-y-auto rounded-md border border-slate-800 p-2">
                    {(requirementsQuery.data?.items ?? []).length === 0 && (
                      <p className="text-sm text-slate-500">No requirements in this project yet.</p>
                    )}
                    {(requirementsQuery.data?.items ?? []).map((r) => (
                      <label className="flex items-center gap-2 text-sm" key={r.id}>
                        <input
                          checked={selectedReqIds.includes(r.id)}
                          onChange={() => toggleId(selectedReqIds, r.id, setSelectedReqIds)}
                          type="checkbox"
                        />
                        {r.reference} — {r.title}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <span className="text-sm font-medium" id="tc-io-label">Linked IO points (optional)</span>
                  <div aria-labelledby="tc-io-label" className="grid max-h-40 gap-1 overflow-y-auto rounded-md border border-slate-800 p-2">
                    {(ioQuery.data?.items ?? []).length === 0 && (
                      <p className="text-sm text-slate-500">No IO points in this project yet.</p>
                    )}
                    {(ioQuery.data?.items ?? []).map((p) => (
                      <label className="flex items-center gap-2 text-sm" key={p.id}>
                        <input
                          checked={selectedIoIds.includes(p.id)}
                          onChange={() => toggleId(selectedIoIds, p.id, setSelectedIoIds)}
                          type="checkbox"
                        />
                        {p.name}{p.tag ? ` (${p.tag})` : ""}
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              {formError && <p className="text-sm text-red-300" role="alert">{formError}</p>}
              <div className="flex gap-2">
                <Button disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Add test case"}</Button>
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
