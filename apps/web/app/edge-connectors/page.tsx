"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PaginationControls } from "@/components/pagination-controls";
import { ApiError, listEdgeConnectors, registerEdgeConnector } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import {
  EDGE_CONNECTOR_REGISTER_ROLES,
  connectorHealthLabel,
  isNotFoundError,
  timeAgo,
} from "@/lib/phase6";

/**
 * Edge Connectors (Phase 6 foundations only, FINAL_ARCHITECTURE.md §13,
 * IMPLEMENTATION_ROADMAP.md §8, apps/api/app/api/v1/deployment.py).
 *
 * FOUNDATIONS ONLY — no live device connection exists: no Edge Connector
 * software is released, no device is scanned or contacted, and there is
 * no control/write path. Registration below records a connector identity
 * for the future connector; a registered connector has never connected
 * until it reports health, and the page says so.
 *
 * Real contract: POST /edge-connectors {name, outbound_only, read_only,
 * allowlist} (owner/admin/engineer). Allowlist entries are plain
 * "domain:action" tokens (e.g. "bacnet:read"); an invalid entry is a
 * 400. Connectors are outbound-only and read-only by default. Commands
 * are stored as `pending` and never executed; read-only connectors
 * refuse every command. The audit actor_type 'edge_connector' is
 * reserved for the future connector and is not emitted by anything yet.
 *
 * When GET /edge-connectors 404s (route not deployed), the page shows
 * the foundations design note and no registration form — nothing is
 * faked.
 */

function parseAllowlist(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export default function EdgeConnectorsPage() {
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const org = auth.activeOrganisation;
  const orgId = org?.id;
  const role = auth.activeRole;
  const canRegister =
    role !== null && EDGE_CONNECTOR_REGISTER_ROLES.includes(role as (typeof EDGE_CONNECTOR_REGISTER_ROLES)[number]);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [statusFilter, setStatusFilter] = useState("");

  const connectorsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => listEdgeConnectors(orgId as string, page, pageSize),
    queryKey: ["edge-connectors", orgId, page, pageSize],
    retry: false,
  });

  const [name, setName] = useState("");
  const [allowlist, setAllowlist] = useState("");
  const [readOnly, setReadOnly] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }
  if (!org) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Edge Connectors</h1>
        <p className="mt-2 text-sm text-slate-400">
          You do not belong to any organisation yet. Connectors are registered per organisation —
          join or create one first.
        </p>
      </div>
    );
  }

  const apiMissing = isNotFoundError(connectorsQuery.error);
  const connectorsPage = connectorsQuery.data ?? null;
  const connectors = (connectorsPage?.items ?? []).filter((c) =>
    statusFilter === "" ? true : c.status === statusFilter,
  );

  async function onRegister(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const created = await registerEdgeConnector(
        {
          allowlist: parseAllowlist(allowlist),
          name: name.trim(),
          outbound_only: true,
          read_only: readOnly,
        },
        orgId as string,
      );
      setMessage(`Connector “${created.name}” registered. It has never connected — it reports health only when the future connector runs.`);
      setName("");
      setAllowlist("");
      setReadOnly(true);
      await queryClient.invalidateQueries({ queryKey: ["edge-connectors", orgId] });
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not register the connector.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Edge Connectors</h1>
      <p className="mt-1 text-sm text-slate-400">
        Connector identities for {org.name}. Foundations only — see below.
      </p>

      <div className="mt-4 max-w-2xl rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200" role="note">
        Edge Connector foundations only (Phase 6). No live device connection exists: no connector
        software is released, no device is scanned or contacted, and there is no control/write path.
        A registered connector is an identity for the future connector — it collects nothing until
        that connector exists and connects.
      </div>

      {error && <p className="mt-4 max-w-2xl rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">{error}</p>}
      {message && <p className="mt-4 max-w-2xl rounded-md bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200" role="status">{message}</p>}

      <div className="mt-6 grid max-w-2xl gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Intended design (future only)</CardTitle>
            <CardDescription>FINAL_ARCHITECTURE.md §13 — design purposes only, not a specification to build against yet.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-slate-400">
            <p>· A future Windows service installed on a customer site network.</p>
            <p>· Outbound-only TLS to this backend (the connector initiates; no inbound port is opened on the customer network).</p>
            <p>· Read-only by default (collection of point/trend/alarm data for analysis); any write/control capability would require a separate, explicit design and approval.</p>
            <p>· Allowlists (which hosts/points/protocols are in scope) configured per deployment.</p>
            <p>· Audit of every collection / connection event (audit actor_type &apos;edge_connector&apos; is reserved for this and is not emitted by anything yet).</p>
            <p>
              Explicitly out of scope: live network operations against BACnet/Modbus/Siemens/Desigo
              equipment, device discovery on a live network, and any control/write path.
            </p>
          </CardContent>
        </Card>

        {apiMissing ? (
          <Card>
            <CardHeader>
              <CardTitle>Connector registration not available yet</CardTitle>
              <CardDescription>
                This deployment does not expose the Edge Connector API yet (GET /edge-connectors
                returned 404). No connector can be registered and no health is reported until the
                Phase 6 connector API is deployed. The design above is all that exists for now.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <>
            <Card>
              <CardHeader>
                <CardTitle>Register a connector</CardTitle>
                <CardDescription>
                  Records a connector identity. Outbound-only, read-only by default. Registration
                  alone connects nothing.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {!canRegister ? (
                  <p className="text-sm text-slate-400">
                    Your role ({role}) cannot register a connector. Only owner, admin and engineer can.
                  </p>
                ) : (
                  <form className="space-y-3" onSubmit={onRegister}>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="connector-name">Connector name</label>
                      <Input id="connector-name" onChange={(e) => setName(e.target.value)} placeholder="e.g. Riverside site gateway" required value={name} />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium" htmlFor="connector-allowlist">
                        Allowlist (optional, comma-separated &ldquo;domain:action&rdquo; tokens)
                      </label>
                      <Input
                        id="connector-allowlist"
                        onChange={(e) => setAllowlist(e.target.value)}
                        placeholder="e.g. bacnet:read, trend:read"
                        value={allowlist}
                      />
                      <p className="text-xs text-slate-500">
                        Commands must be in the allowlist or they are refused (403). Empty means no
                        commands are permitted.
                      </p>
                    </div>
                    <p className="text-sm text-slate-400">Outbound-only: yes (fixed — the connector initiates all connections).</p>
                    <label className="flex items-center gap-2 text-sm">
                      <input checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} type="checkbox" />
                      Read-only (commands are refused while this is on)
                    </label>
                    <Button disabled={busy} type="submit">{busy ? "Registering…" : "Register connector"}</Button>
                  </form>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Registered connectors</CardTitle>
                <CardDescription>Last-seen / health comes from the connector&apos;s own health reports — none has reported yet unless listed.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-slate-400" htmlFor="connector-status-filter">Status</label>
                  <select
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-sm"
                    id="connector-status-filter"
                    onChange={(e) => setStatusFilter(e.target.value)}
                    value={statusFilter}
                  >
                    <option value="">Any status</option>
                    <option value="registered">registered</option>
                    <option value="active">active</option>
                    <option value="offline">offline</option>
                    <option value="revoked">revoked</option>
                  </select>
                </div>
                {connectorsQuery.isPending && <p className="text-slate-400">Loading connectors…</p>}
                {connectorsQuery.isError && !apiMissing && (
                  <p className="text-amber-300">Could not load connectors — the API may be unreachable.</p>
                )}
                {connectorsQuery.isSuccess && connectors.length === 0 && (
                  <p className="text-slate-400">No connectors registered for this organisation yet.</p>
                )}
                {connectors.map((c) => (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-3 py-2" key={c.id}>
                    <span>
                      <Link className="font-medium text-sky-400 hover:underline" href={`/edge-connectors/${c.id}`}>
                        {c.name}
                      </Link>
                      <span className="block text-xs text-slate-500">
                        Last seen: {timeAgo(c.last_seen_at)}
                        {c.allowlist && c.allowlist.length > 0 ? ` · allowlist: ${c.allowlist.join(", ")}` : " · no allowlist"}
                        {c.read_only ? " · read-only" : " · NOT read-only"}
                      </span>
                    </span>
                    <Badge variant="secondary">{connectorHealthLabel(c.status)}</Badge>
                  </div>
                ))}
                {connectorsPage && connectorsPage.total_pages > 1 && (
                  <PaginationControls
                    onPageChange={setPage}
                    onPageSizeChange={(size) => {
                      setPageSize(size);
                      setPage(1);
                    }}
                    page={connectorsPage.page}
                    pageSize={connectorsPage.page_size}
                    totalItems={connectorsPage.total_items}
                    totalPages={connectorsPage.total_pages}
                  />
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
