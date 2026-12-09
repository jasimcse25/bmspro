"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, getEdgeConnector, listAudit, listEdgeConnectorCommands, reportEdgeConnectorHealth } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import {
  AUDIT_READ_ROLES,
  EDGE_CONNECTOR_HEALTH_ROLES,
  connectorHealthLabel,
  isHealthReportAudit,
  isNotFoundError,
  timeAgo,
} from "@/lib/phase6";

/**
 * Edge Connector detail + health history (Phase 6 foundations only).
 *
 * Health history: there is no GET health-history endpoint. The history
 * is the audit trail — every POST .../health writes an audit record
 * (action=update, resource_type=edge_connector,
 * details.event="health_report"). The page lists those records
 * (owner/admin only — the audit API enforces it).
 *
 * "Report health" records a health report made by an authenticated
 * user (owner/admin/engineer). In Phase 6 the connector itself does
 * not exist, so this is a manual report; a future connector would call
 * the same endpoint. It sets last_seen_at + last_health.
 *
 * Queued commands are listed read-only: commands are stored as
 * `pending` and nothing executes them in Phase 6; read-only
 * connectors refuse every command.
 */

export default function EdgeConnectorDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const orgId = auth.activeOrganisation?.id;
  const role = auth.activeRole;
  const canReportHealth =
    role !== null && EDGE_CONNECTOR_HEALTH_ROLES.includes(role as (typeof EDGE_CONNECTOR_HEALTH_ROLES)[number]);
  const canReadAudit = role !== null && AUDIT_READ_ROLES.includes(role as (typeof AUDIT_READ_ROLES)[number]);

  const connectorQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getEdgeConnector(id, orgId as string),
    queryKey: ["edge-connector", id, orgId],
    retry: false,
  });
  const healthHistoryQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId) && canReadAudit && connectorQuery.isSuccess,
    queryFn: () =>
      listAudit({ action: "update", page: 1, pageSize: 20, resource_id: id, resource_type: "edge_connector" }, orgId as string),
    queryKey: ["edge-connector-health-history", id, orgId],
    retry: false,
  });
  const commandsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId) && connectorQuery.isSuccess,
    queryFn: () => listEdgeConnectorCommands(id, orgId as string),
    queryKey: ["edge-connector-commands", id, orgId],
    retry: false,
  });

  const [healthStatus, setHealthStatus] = useState<"active" | "offline">("active");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }

  const apiMissing = isNotFoundError(connectorQuery.error);
  const connector = connectorQuery.data ?? null;
  const healthReports = (healthHistoryQuery.data?.items ?? []).filter(isHealthReportAudit);
  const commands = commandsQuery.data?.items ?? [];

  async function onReportHealth(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await reportEdgeConnectorHealth(id, healthStatus, orgId as string);
      setMessage(`Health report recorded: ${healthStatus}. (Manual report — the connector itself does not exist yet.)`);
      await queryClient.invalidateQueries({ queryKey: ["edge-connector", id, orgId] });
      await queryClient.invalidateQueries({ queryKey: ["edge-connector-health-history", id, orgId] });
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not record the health report.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p className="text-sm text-slate-500">
        <Link className="text-sky-400 hover:underline" href="/edge-connectors">← Edge Connectors</Link>
      </p>
      {error && <p className="mt-4 max-w-2xl rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">{error}</p>}
      {message && <p className="mt-4 max-w-2xl rounded-md bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200" role="status">{message}</p>}
      {apiMissing ? (
        <>
          <h1 className="mt-2 text-2xl font-bold text-slate-50">Edge Connector</h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-400">
            The Edge Connector API is not available in this deployment yet (GET /edge-connectors
            returned 404), so this connector cannot be shown. Edge Connector work is foundations
            only in Phase 6 — no live device connection exists.
          </p>
        </>
      ) : connectorQuery.isPending ? (
        <p className="mt-2 text-sm text-slate-400">Loading connector…</p>
      ) : connectorQuery.isError ? (
        <>
          <h1 className="mt-2 text-2xl font-bold text-slate-50">Edge Connector</h1>
          <p className="mt-2 max-w-2xl text-sm text-amber-300">
            Could not load this connector — it may belong to another organisation or the API may be
            unreachable.
          </p>
        </>
      ) : connector ? (
        <>
          <h1 className="mt-2 text-2xl font-bold text-slate-50">{connector.name}</h1>
          <p className="mt-1 text-sm text-slate-400">
            <Badge variant="secondary">{connectorHealthLabel(connector.status)}</Badge>{" "}
            Last seen: {timeAgo(connector.last_seen_at)}
          </p>
          <div className="mt-6 grid max-w-2xl gap-4">
            <Card>
              <CardHeader>
                <CardTitle>Connector</CardTitle>
                <CardDescription>Registered identity — outbound-only, read-only by default.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p>Outbound-only: <span className="text-slate-100">{connector.outbound_only ? "Yes" : "No"}</span></p>
                <p>Read-only: <span className="text-slate-100">{connector.read_only ? "Yes" : "No"}</span></p>
                <p>
                  Allowlist:{" "}
                  <span className="text-slate-100">
                    {connector.allowlist && connector.allowlist.length > 0 ? connector.allowlist.join(", ") : "none — no commands permitted"}
                  </span>
                </p>
                {connector.last_health && (
                  <p>
                    Latest health report:{" "}
                    <span className="text-slate-100">{JSON.stringify(connector.last_health)}</span>
                  </p>
                )}
                {connector.created_at && <p className="text-slate-400">Registered: {new Date(connector.created_at).toLocaleString()}</p>}
                <p className="text-slate-400">
                  A registered connector collects nothing until the future connector software runs
                  and connects outbound to this backend.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Report health</CardTitle>
                <CardDescription>
                  Records a health report for this connector. Manual in Phase 6 — the connector
                  itself does not exist yet.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {!canReportHealth ? (
                  <p className="text-sm text-slate-400">
                    Your role ({role}) cannot report health. Only owner, admin and engineer can.
                  </p>
                ) : (
                  <form className="flex flex-wrap items-end gap-2" onSubmit={onReportHealth}>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-slate-400" htmlFor="health-status">Status</label>
                      <select
                        className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm"
                        id="health-status"
                        onChange={(e) => setHealthStatus(e.target.value as "active" | "offline")}
                        value={healthStatus}
                      >
                        <option value="active">active</option>
                        <option value="offline">offline</option>
                      </select>
                    </div>
                    <Button disabled={busy} type="submit">{busy ? "Recording…" : "Record health report"}</Button>
                  </form>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Health history</CardTitle>
                <CardDescription>Health reports from the audit log (newest first). Owner/admin only.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {!canReadAudit && (
                  <p className="text-slate-400">
                    Health history lives in the audit log, which only owner and admin can read.
                  </p>
                )}
                {canReadAudit && healthHistoryQuery.isPending && <p className="text-slate-400">Loading health history…</p>}
                {canReadAudit && healthHistoryQuery.isError && (
                  <p className="text-amber-300">Could not load health history — the API may be unreachable.</p>
                )}
                {canReadAudit && healthHistoryQuery.isSuccess && healthReports.length === 0 && (
                  <p className="text-slate-400">
                    No health reports yet — this connector has never reported health. Reports appear
                    here only when health is reported.
                  </p>
                )}
                {healthReports.map((record) => (
                  <div className="rounded-md border border-slate-800 px-3 py-2" key={record.id}>
                    <span className="font-medium text-slate-100">
                      {typeof record.details?.status === "string" ? record.details.status : "health report"}
                    </span>{" "}
                    <span className="text-slate-400">· {new Date(record.created_at).toLocaleString()}</span>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Queued commands</CardTitle>
                <CardDescription>
                  Commands are stored as pending — nothing executes them in Phase 6. Read-only
                  connectors refuse every command.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {commandsQuery.isPending && <p className="text-slate-400">Loading commands…</p>}
                {commandsQuery.isError && <p className="text-amber-300">Could not load commands — the API may be unreachable.</p>}
                {commandsQuery.isSuccess && commands.length === 0 && (
                  <p className="text-slate-400">No commands queued for this connector.</p>
                )}
                {commands.map((cmd) => (
                  <div className="rounded-md border border-slate-800 px-3 py-2" key={cmd.id}>
                    <span className="font-medium text-slate-100">{cmd.command}</span>{" "}
                    <Badge variant="secondary">{cmd.status}</Badge>{" "}
                    <span className="text-slate-400">· {new Date(cmd.created_at).toLocaleString()}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
