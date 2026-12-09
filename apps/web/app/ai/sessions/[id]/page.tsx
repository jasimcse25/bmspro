"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use } from "react";
import { AiDisclaimer, AiGeneratedBadge, UnverifiedNotice } from "@/components/ai-labels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  aiTaskTypeLabel,
  extractFindings,
  extractionSummary,
  formatCostEstimate,
  formatTokens,
  isFallbackUsage,
  isLocalExtraction,
  resultToText,
  sessionPollIntervalMs,
} from "@/lib/ai";
import {
  ApiError,
  cancelAiSession,
  getAiSession,
  getAiSessionUsage,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const CAN_START = ["owner", "admin", "engineer"];
const CAN_SEE_USAGE = ["owner", "admin"];

function errorText(cause: unknown): string {
  return cause instanceof ApiError ? cause.friendlyMessage() : "Request failed.";
}

/**
 * AI session detail (Phase 3): polls while the session is running,
 * shows the labelled result once completed, per-session usage/cost
 * (owner/admin only) and a cancel button for running sessions.
 */
export default function AiSessionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const canStart = auth.activeRole !== null && CAN_START.includes(auth.activeRole);
  const canSeeUsage = auth.activeRole !== null && CAN_SEE_USAGE.includes(auth.activeRole);

  const sessionQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: () => getAiSession(id, orgId),
    queryKey: ["ai-session", id, orgId],
    refetchInterval: (query) => sessionPollIntervalMs(query.state.data?.status),
  });
  const usageQuery = useQuery({
    enabled: auth.isAuthenticated && canSeeUsage,
    queryFn: () => getAiSessionUsage(id, orgId),
    queryKey: ["ai-session-usage", id, orgId],
    retry: false,
  });

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  if (sessionQuery.isError) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Session not found</h1>
        <p className="mt-2 text-sm text-slate-400">
          No AI session with id <code className="font-mono">{id}</code> exists in this organisation
          ({errorText(sessionQuery.error)}).
        </p>
        <Link className="mt-4 inline-block text-sky-400 hover:underline" href="/ai">← Back to AI Gateway</Link>
      </div>
    );
  }

  const session = sessionQuery.data;
  if (!session) return null;
  const local = isLocalExtraction(session);
  const resultText = resultToText(session.result);
  const findings = extractFindings(session.result);
  const summary = extractionSummary(session.result);
  const usage = usageQuery.data ?? [];

  return (
    <div>
      <Link className="text-sm text-sky-400 hover:underline" href="/ai">← AI Gateway</Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-50">{aiTaskTypeLabel(session.task_type)}</h1>
      <p className="mt-1 text-sm text-slate-400">
        Session <code className="font-mono">{session.id}</code> · started {session.started_at ?? session.created_at ?? "—"}
      </p>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Status</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>
              Status:{" "}
              {session.status === "completed" ? <Badge variant="success">completed</Badge>
                : session.status === "failed" ? <Badge variant="destructive">failed</Badge>
                : session.status === "cancelled" ? <Badge variant="secondary">cancelled</Badge>
                : <Badge variant="warning">running</Badge>}
            </p>
            <p className="text-slate-400">Provider: {session.provider ?? "not routed yet"}{session.model ? ` · ${session.model}` : ""}</p>
            <p className="text-slate-400">
              Authorised to send externally: {session.authorised_to_send_externally ? "yes" : "no"}
            </p>
            {session.input_summary && <p className="text-slate-400">Input: {session.input_summary}</p>}
            {session.output_summary && <p className="text-slate-400">Output: {session.output_summary}</p>}
            {session.error_message && <p className="text-red-300" role="alert">{session.error_message}</p>}
            {session.status === "running" && canStart && (
              <Button
                onClick={async () => {
                  await cancelAiSession(id, orgId);
                  await queryClient.invalidateQueries({ queryKey: ["ai-session", id] });
                }}
                type="button"
                variant="outline"
              >
                Cancel session
              </Button>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Provenance</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {local ? (
              <Badge variant="secondary">local extraction, no AI provider</Badge>
            ) : (
              <AiGeneratedBadge />
            )}
            <UnverifiedNotice local={local} />
            {session.completed_at && <p className="text-slate-400">Completed: {session.completed_at}</p>}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Result</CardTitle>
          <CardDescription>
            {session.status === "running"
              ? "Still running — this page refreshes automatically."
              : session.status === "completed"
                ? "Completed. The result below is unverified until a human reviews it."
                : "No result — the session did not complete."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {session.status === "running" && <p className="text-sm text-slate-400">Running…</p>}
          {summary.count !== undefined && (
            <p className="text-sm text-slate-300">
              Extraction created {summary.count} draft requirement(s)
              {summary.extractionMode === "local" ? " by local extraction (no AI provider)" : " via the AI provider"}.
            </p>
          )}
          {session.fallback_used && (
            <p className="text-sm text-slate-300">
              <Badge variant="warning">fallback used</Badge> The gateway used an approved
              fallback provider instead of the first choice for this session.
            </p>
          )}
          {findings.length > 0 && (
            <div>
              <p className="text-sm font-medium text-slate-200">Advisory findings</p>
              <p className="text-xs text-slate-500">
                Findings are advisory only — they do not change any requirement&apos;s status.
              </p>
              <ul className="mt-2 space-y-2">
                {findings.map((f, i) => (
                  <li className="rounded-md border border-slate-800 px-3 py-2 text-sm" key={i}>
                    {f.severity && <Badge className="mr-2" variant="outline">{f.severity}</Badge>}
                    {f.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {resultText !== null && session.status === "completed" && (
            <pre className="whitespace-pre-wrap break-words rounded-md bg-slate-900 px-3 py-2 text-sm text-slate-200">{resultText}</pre>
          )}
          {session.status === "completed" && resultText === null && (
            <p className="text-sm text-slate-400">
              The session completed but returned no result text. Check the project&apos;s
              requirements or sequences — the gateway may have created records directly.
            </p>
          )}
          <AiDisclaimer />
        </CardContent>
      </Card>

      {canSeeUsage && (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Usage &amp; cost for this session</CardTitle>
            <CardDescription>
              One row per provider call. Costs are estimates, never bills. A “fallback” row means
              the gateway used an approved fallback provider instead of the first choice.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm">
            {usageQuery.isError && (
              <p className="text-amber-300" role="alert">
                Could not load usage: {errorText(usageQuery.error)}
              </p>
            )}
            {usageQuery.isSuccess && usage.length === 0 && (
              <p className="text-slate-400">No usage records yet for this session.</p>
            )}
            {usage.map((u, i) => (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-3 py-2" key={`${u.id ?? "usage"}-${i}`}>
                <span>
                  <span className="block font-medium text-slate-100">{u.provider} · {u.model}</span>
                  <span className="text-xs text-slate-500">
                    {formatTokens(u.prompt_tokens)} prompt · {formatTokens(u.completion_tokens)} completion ·{" "}
                    {formatTokens(u.total_tokens)} total tokens
                    {u.latency_ms != null ? ` · ${u.latency_ms} ms` : ""}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="text-slate-300">{formatCostEstimate(u.cost_estimate, u.currency)}</span>
                  <Badge variant={u.status === "success" ? "success" : u.status === "fallback" ? "warning" : "destructive"}>
                    {u.status}
                  </Badge>
                  {isFallbackUsage(u) && <Badge variant="warning">fallback used</Badge>}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      {!canSeeUsage && (
        <p className="mt-6 text-sm text-slate-500">Usage and cost are visible to owners and admins only.</p>
      )}
    </div>
  );
}
