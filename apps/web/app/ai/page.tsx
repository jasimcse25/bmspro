"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { AiDisclaimer, AiGeneratedBadge, UnverifiedNotice } from "@/components/ai-labels";
import { PaginationControls } from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AI_DISCLAIMER,
  AI_PROVIDER_PREFERENCES,
  AI_TASK_TYPES,
  formatCostEstimate,
  formatTokens,
  isAuthorisationRequiredError,
  isFallbackUsage,
  isLocalExtraction,
  sessionOutputLabel,
  usageTotals,
} from "@/lib/ai";
import {
  ApiError,
  cancelAiSession,
  createAiSession,
  getAiSessionUsage,
  getLegacyAiHealth,
  getProjects,
  legacyProviderHealthy,
  listAiProviders,
  listAiSessions,
  listDocuments,
  type AiProvider,
  type AiSession,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_START = ["owner", "admin", "engineer"];
const CAN_SEE_USAGE = ["owner", "admin"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

function statusBadge(status: string) {
  if (status === "completed") return <Badge variant="success">completed</Badge>;
  if (status === "failed") return <Badge variant="destructive">failed</Badge>;
  if (status === "cancelled") return <Badge variant="secondary">cancelled</Badge>;
  return <Badge variant="warning">running</Badge>;
}

/**
 * AI Gateway (Phase 3): provider health from the real gateway API,
 * session creation + list + detail, per-session and per-organisation
 * usage. Provider configuration state is whatever the API reports —
 * the page never assumes a provider is (or is not) configured and
 * never fakes a live AI response. "Configured" means a key is present
 * server-side; it does NOT mean generation works — generation can
 * still fail (e.g. the provider returns 402 when billing credits are
 * depleted), and that failure is shown from the session, not hidden.
 * Local extraction is labelled "local extraction, no AI provider",
 * never as AI output.
 */
export default function AiPage() {
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const orgConsent = auth.activeOrganisation?.ai_consent_external_providers ?? false;
  const canStart = auth.activeRole !== null && CAN_START.includes(auth.activeRole);
  const canSeeUsage = auth.activeRole !== null && CAN_SEE_USAGE.includes(auth.activeRole);

  const providersQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: listAiProviders,
    queryKey: ["ai-providers"],
    retry: false,
  });
  // The gateway health endpoint is fetched always (not only as a
  // fallback): it reports every provider's configured/not_configured
  // status AND the configured default provider (Phase 4: Gemini, per
  // Md — reported by the server, never assumed here) and default
  // model (unset in Phase 4). The page shows Gemini as "not
  // configured" until a key exists; it never invents a configured
  // state, a key, or a model the API does not report.
  const legacyHealthQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: getLegacyAiHealth,
    queryKey: ["ai-health"],
    retry: false,
  });

  const [sessionPage, setSessionPage] = useState(1);
  const [sessionPageSize, setSessionPageSize] = useState(10);
  const sessionsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listAiSessions(orgId, sessionPage, sessionPageSize),
    queryKey: ["ai-sessions", orgId, sessionPage, sessionPageSize],
    // Keep polling while any listed session is still running.
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return false;
      return data.items.some((s) => s.status === "running") ? 3000 : false;
    },
  });

  // Per-organisation usage summary: aggregates the usage rows of the
  // sessions listed on this page (owner/admin only). Costs are
  // estimates, never bills.
  const usageSummaryQuery = useQuery({
    enabled: auth.isAuthenticated && canSeeUsage && sessionsQuery.isSuccess,
    queryFn: async () => {
      const settled = await Promise.allSettled(
        (sessionsQuery.data?.items ?? []).map((s) => getAiSessionUsage(s.id, orgId)),
      );
      return settled.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    },
    queryKey: ["ai-usage-summary", orgId, sessionsQuery.data?.items.map((s) => s.id).join(",")],
  });

  const [taskType, setTaskType] = useState("analyse_document");
  const [projectId, setProjectId] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [input, setInput] = useState("");
  const [providerPref, setProviderPref] = useState("");
  const [authorised, setAuthorised] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [needsConsent, setNeedsConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createdSessionId, setCreatedSessionId] = useState<string | null>(null);

  const projectsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => getProjects(orgId, 1, 100),
    queryKey: ["projects", orgId, 1, 100],
  });
  const documentsQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => listDocuments(orgId, 1, 100, projectId ? { project_id: projectId } : {}),
    queryKey: ["documents", orgId, projectId],
  });

  async function onStartSession(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    setNeedsConsent(false);
    setCreatedSessionId(null);
    // The backend validates these too (400); catching them here gives
    // the user the requirement before the round-trip.
    if (taskType === "analyse_document" && !documentId) {
      setSubmitError("Pick a document for document analysis — the task needs one.");
      return;
    }
    if (taskType === "review_requirements" && !projectId) {
      setSubmitError("Pick a project to review its requirements — the task needs one.");
      return;
    }
    setBusy(true);
    try {
      const res = await createAiSession(
        {
          authorised_to_send_externally: authorised,
          document_id: documentId || undefined,
          input: input.trim(),
          project_id: projectId || undefined,
          provider: providerPref || undefined,
          task_type: taskType,
        },
        orgId,
      );
      setCreatedSessionId(res.ai_session_id);
      await queryClient.invalidateQueries({ queryKey: ["ai-sessions"] });
    } catch (cause) {
      if (isAuthorisationRequiredError(cause)) {
        // Privacy gate: no provider call was made. Do NOT auto-retry —
        // the user must explicitly authorise this request (or enable
        // the organisation consent in Settings).
        setNeedsConsent(true);
        setSubmitError(null);
      } else {
        setSubmitError(errorText(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  async function onRetryWithAuthorisation() {
    setNeedsConsent(false);
    setAuthorised(true);
    setSubmitError(null);
    setBusy(true);
    try {
      const res = await createAiSession(
        {
          authorised_to_send_externally: true,
          document_id: documentId || undefined,
          input: input.trim(),
          project_id: projectId || undefined,
          provider: providerPref || undefined,
          task_type: taskType,
        },
        orgId,
      );
      setCreatedSessionId(res.ai_session_id);
      await queryClient.invalidateQueries({ queryKey: ["ai-sessions"] });
    } catch (cause) {
      setSubmitError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function onCancel(sessionId: string) {
    try {
      await cancelAiSession(sessionId, orgId);
      await queryClient.invalidateQueries({ queryKey: ["ai-sessions"] });
    } catch (cause) {
      setSubmitError(errorText(cause));
    }
  }

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  // Providers: prefer the Phase 3 endpoint; fall back to the Phase 2
  // health endpoint when the gateway endpoint is not live yet.
  let providers: AiProvider[] | null = null;
  let providersUnknown = false;
  if (providersQuery.isSuccess) {
    providers = providersQuery.data;
  } else if (legacyHealthQuery.isSuccess) {
    const legacy = legacyHealthQuery.data.providers ?? {};
    providers = Object.entries(legacy).map(([name, info]) => ({
      healthy: legacyProviderHealthy(info),
      model: info.model ?? null,
      provider: name,
    }));
  } else if (providersQuery.isError && legacyHealthQuery.isError) {
    providersUnknown = true;
  }
  const noneConfigured = providers !== null && providers.every((p) => !p.healthy);
  const sessions = sessionsQuery.data?.items ?? [];
  const usage = usageSummaryQuery.data ?? [];
  const totals = usageTotals(usage);
  // Default provider/model — only what the gateway health response
  // reports. `default_provider` is "gemini" in Phase 4 (Md, 2026-12-09);
  // `default_model` is not reported, so the model shows as unset.
  const defaultProvider = legacyHealthQuery.data?.default_provider ?? null;
  const defaultModel = legacyHealthQuery.data?.default_model ?? null;
  const defaultProviderInfo = defaultProvider
    ? legacyHealthQuery.data?.providers?.[defaultProvider]
    : undefined;
  const defaultProviderConfigured = defaultProviderInfo
    ? legacyProviderHealthy(defaultProviderInfo)
    : false;

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">AI Gateway</h1>
      <p className="mt-1 text-sm text-slate-400">
        Governed access to AI providers for engineering assistance. Every AI result is unverified
        until a human reviews it.
      </p>

      <div className="mt-6 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200" role="note">
        <strong>Disclaimer:</strong> {AI_DISCLAIMER}
      </div>

      <h2 className="mt-8 text-lg font-semibold text-slate-100">Providers</h2>
      {legacyHealthQuery.isSuccess && (
        <p className="mt-2 text-sm text-slate-300" data-testid="ai-default-provider">
          Default provider:{" "}
          <strong>
            {defaultProvider
              ? defaultProvider.charAt(0).toUpperCase() + defaultProvider.slice(1)
              : "not set by the server"}
          </strong>
          {defaultProvider &&
            (defaultProviderConfigured
              ? " · configured"
              : " · not configured — no API key, so no AI call is made")}
          {" · "}Default model: <strong>{defaultModel ?? "not set"}</strong>
          {defaultProvider && !defaultProviderConfigured && (
            <span className="text-slate-400">
              {" "}— the default provider is set, but it has no key configured yet.
            </span>
          )}
        </p>
      )}
      {providersQuery.isPending && legacyHealthQuery.isPending && (
        <p className="mt-2 text-sm text-slate-400">Checking provider health…</p>
      )}
      {providersUnknown && (
        <p className="mt-2 text-sm text-amber-300" role="alert">
          Could not load provider health: {errorText(providersQuery.error)} The gateway may not be
          live yet — no AI call is made from this page until the gateway answers.
        </p>
      )}
      {providers !== null && providers.length === 0 && (
        <p className="mt-2 text-sm text-slate-400">
          No AI providers are configured for this organisation. No requests are sent to any provider.
        </p>
      )}
      {providers !== null && providers.length > 0 && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {providers.map((p) => (
            <Card key={p.provider}>
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <CardTitle className="capitalize">{p.provider}</CardTitle>
                  {p.healthy ? (
                    <Badge variant="success">Healthy</Badge>
                  ) : (
                    <Badge variant="warning">Not configured</Badge>
                  )}
                </div>
                <CardDescription>
                  {p.healthy
                    ? `Configured${p.model ? ` · model ${p.model}` : ""}.`
                    : "No API key configured. No requests are sent."}
                </CardDescription>
              </CardHeader>
              <CardContent className="text-sm text-slate-500">
                {p.healthy && p.latency_ms != null && <p>Last check latency: {p.latency_ms} ms.</p>}
                {p.healthy && p.last_checked_at && <p>Last checked: {p.last_checked_at}</p>}
                {!p.healthy && (
                  <p>Provider keys are configured server-side only, never in this frontend.</p>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {noneConfigured && (
        <p className="mt-3 text-sm text-slate-400">
          No provider is configured, so external AI tasks cannot run yet. Local extraction (no AI
          provider) may still be available for document analysis — it is always labelled as local
          extraction, never as AI output.
        </p>
      )}

      {canStart && (
        <Card className="mt-8">
          <CardHeader>
            <CardTitle>Start an AI session</CardTitle>
            <CardDescription>
              The request runs through the gateway; the session starts as “running” and you can
              follow it below. Organisation consent for external providers is currently{" "}
              <strong>{orgConsent ? "ON" : "OFF"}</strong> — change it in{" "}
              <Link className="text-sky-400 hover:underline" href="/settings">Settings</Link>{" "}
              (owner/admin only).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={onStartSession}>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ai-task-type">Task type</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="ai-task-type"
                    onChange={(e) => setTaskType(e.target.value)}
                    value={taskType}
                  >
                    {AI_TASK_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ai-provider-pref">Provider preference (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="ai-provider-pref"
                    onChange={(e) => setProviderPref(e.target.value)}
                    value={providerPref}
                  >
                    {AI_PROVIDER_PREFERENCES.map((t) => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ai-project">Project (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="ai-project"
                    onChange={(e) => {
                      setProjectId(e.target.value);
                      setDocumentId("");
                    }}
                    value={projectId}
                  >
                    <option value="">— none —</option>
                    {(projectsQuery.data?.items ?? []).map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="ai-document">Document (optional)</label>
                  <select
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                    id="ai-document"
                    onChange={(e) => setDocumentId(e.target.value)}
                    value={documentId}
                  >
                    <option value="">— none —</option>
                    {(documentsQuery.data?.items ?? []).map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="ai-input">Input</label>
                <textarea
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                  id="ai-input"
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="What should the AI do? For document analysis, name the document above and describe what to extract."
                  required
                  rows={4}
                  value={input}
                />
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input
                  checked={authorised}
                  className="mt-0.5"
                  onChange={(e) => setAuthorised(e.target.checked)}
                  type="checkbox"
                />
                <span>
                  I authorise sending this content to an external AI provider for this request.
                  Only tick this if you understand the document or text above may leave this
                  organisation&apos;s systems. If organisation consent is off and this is unticked,
                  the gateway will refuse the request rather than send anything.
                </span>
              </label>
              {submitError && <p className="text-sm text-red-300" role="alert">{submitError}</p>}
              {needsConsent && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200" role="alert">
                  <p>
                    <strong>Authorisation required.</strong> This request would send content to an
                    external AI provider, and neither the organisation consent nor this
                    request&apos;s authorisation allows it. <strong>No provider call was made.</strong>
                  </p>
                  <p className="mt-2">
                    You can authorise just this one request, or an owner/admin can turn on
                    organisation-wide consent in Settings.
                  </p>
                  <Button className="mt-3" onClick={() => void onRetryWithAuthorisation()} type="button">
                    Authorise this one request and retry
                  </Button>
                </div>
              )}
              {createdSessionId && (
                <p className="text-sm text-slate-300" role="status">
                  Session started:{" "}
                  <Link className="text-sky-400 hover:underline" href={`/ai/sessions/${createdSessionId}`}>
                    {createdSessionId}
                  </Link>{" "}
                  (running — follow it below or on its detail page).
                </p>
              )}
              <Button disabled={busy} type="submit">{busy ? "Starting…" : "Start session"}</Button>
            </form>
          </CardContent>
        </Card>
      )}
      {!canStart && (
        <p className="mt-6 text-sm text-slate-500">
          Your role ({auth.activeRole ?? "—"}) cannot start AI sessions — owner, admin or engineer can.
        </p>
      )}

      <Card className="mt-8">
        <CardHeader>
          <CardTitle>AI sessions ({sessionsQuery.data?.total_items ?? "…"})</CardTitle>
          <CardDescription>
            Sessions in this organisation. Running sessions refresh automatically. Results are
            labelled unverified until a human reviews them.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {sessionsQuery.isError && (
            <p className="text-sm text-amber-300" role="alert">
              Could not load sessions: {errorText(sessionsQuery.error)}
              {sessionsQuery.error instanceof ApiError && sessionsQuery.error.status === 404
                ? " (the Phase 3 sessions endpoint may not be live yet)"
                : ""}
            </p>
          )}
          {sessionsQuery.isSuccess && sessions.length === 0 && (
            <p className="text-sm text-slate-400">No AI sessions yet in this organisation.</p>
          )}
          {sessions.map((s: AiSession) => (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-3 py-2 text-sm" key={s.id}>
              <span>
                <span className="block font-medium text-slate-100">
                  {s.task_type} · {s.provider ?? "not routed yet"}
                  {s.model ? ` · ${s.model}` : ""}
                </span>
                <span className="text-xs text-slate-500">
                  {s.created_at ?? ""} · {sessionOutputLabel(s)}
                </span>
                {s.error_message && <span className="block text-xs text-red-300">{s.error_message}</span>}
              </span>
              <span className="flex items-center gap-2">
                {statusBadge(s.status)}
                {isLocalExtraction(s) ? (
                  <Badge variant="secondary">local extraction</Badge>
                ) : (
                  <AiGeneratedBadge />
                )}
                <Link className="text-sky-400 hover:underline" href={`/ai/sessions/${s.id}`}>Details</Link>
                {s.status === "running" && canStart && (
                  <Button onClick={() => void onCancel(s.id)} size="sm" type="button" variant="outline">
                    Cancel
                  </Button>
                )}
              </span>
            </div>
          ))}
          {sessionsQuery.isSuccess && (
            <PaginationControls
              onPageChange={setSessionPage}
              onPageSizeChange={(size) => {
                setSessionPageSize(size);
                setSessionPage(1);
              }}
              page={sessionsQuery.data.page}
              pageSize={sessionsQuery.data.page_size}
              totalItems={sessionsQuery.data.total_items}
              totalPages={sessionsQuery.data.total_pages}
            />
          )}
        </CardContent>
      </Card>

      {canSeeUsage && (
        <Card className="mt-8">
          <CardHeader>
            <CardTitle>Usage &amp; cost — this organisation</CardTitle>
            <CardDescription>
              Aggregated from the usage records of the sessions listed above. Token counts are
              recorded by the gateway; costs are <strong>estimates</strong>, never bills.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-slate-300">
            {usageSummaryQuery.isError && (
              <p className="text-amber-300" role="alert">
                Could not load usage: {errorText(usageSummaryQuery.error)}
              </p>
            )}
            {usageSummaryQuery.isSuccess && usage.length === 0 && (
              <p className="text-slate-400">
                No usage records for the sessions listed above — no provider call has been recorded yet.
              </p>
            )}
            {usageSummaryQuery.isSuccess && usage.length > 0 && (
              <div className="space-y-2">
                <p data-testid="usage-total-tokens">Total tokens: {totals.totalTokens} (prompt {totals.promptTokens} · completion {totals.completionTokens})</p>
                <p data-testid="usage-total-cost">
                  Estimated cost: {formatCostEstimate(totals.costEstimate, totals.currency)}
                </p>
                <p>Usage records: {usage.length} · fallback calls: {totals.sessionsWithFallback}</p>
                <ul className="space-y-1">
                  {usage.map((u, i) => (
                    <li className="text-xs text-slate-500" key={`${u.ai_session_id ?? "usage"}-${i}`}>
                      {u.provider} · {u.model} · {formatTokens(u.total_tokens)} tokens ·{" "}
                      {formatCostEstimate(u.cost_estimate, u.currency)} · {u.status}
                      {isFallbackUsage(u) ? " · fallback used" : ""}
                      {u.latency_ms != null ? ` · ${u.latency_ms} ms` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      {!canSeeUsage && (
        <p className="mt-6 text-sm text-slate-500">
          Usage and cost are visible to owners and admins only.
        </p>
      )}

      <div className="mt-8">
        <AiDisclaimer />
        <UnverifiedNotice />
      </div>
    </div>
  );
}
