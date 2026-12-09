"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PaginationControls } from "@/components/pagination-controls";
import { listAudit } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import {
  AUDIT_ACTIONS,
  AUDIT_READ_ROLES,
  AUTH_HARDENING_ITEMS,
  RLS_DOCUMENTED_STATEMENT,
} from "@/lib/phase6";

/**
 * Admin security overview (Phase 6, TENANT_SECURITY_DESIGN.md §4/§13,
 * API_SPECIFICATION.md §31, IMPLEMENTATION_ROADMAP.md §8).
 *
 * Three sections, each labelled for what it is:
 * - RLS status: there is NO security-status endpoint in the Phase 6
 *   backend, so the page shows the documented statement of what Phase 6
 *   verified (38 policies on PostgreSQL 16, +4 in migration 0008,
 *   FORCE RLS off by deliberate decision, enforcement by a non-owner
 *   role NOT verified here). No demo data is rendered as real — the
 *   section is explicitly the documented state.
 * - Auth hardening: configuration facts from the docs/spec
 *   (JWT lifetimes, httpOnly cookies, rate limits incl. the
 *   per-process caveat). Labelled as documented configuration, not a
 *   live probe.
 * - Audit log: the real read-only API (GET /audit, owner/admin only),
 *   paginated, filterable by action / resource type / user id — the
 *   filters the API supports. Audit records are append-only; there is
 *   no edit or delete UI.
 */

export default function SecurityPage() {
  const auth = useRequireAuth();
  const org = auth.activeOrganisation;
  const orgId = org?.id;
  const role = auth.activeRole;
  const canReadAudit = role !== null && AUDIT_READ_ROLES.includes(role as (typeof AUDIT_READ_ROLES)[number]);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [action, setAction] = useState("");
  const [resourceType, setResourceType] = useState("");
  const [userId, setUserId] = useState("");
  const [applied, setApplied] = useState({ action: "", resource_type: "", user_id: "" });
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const auditQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId) && canReadAudit,
    queryFn: () =>
      listAudit(
        {
          action: applied.action || undefined,
          page,
          pageSize,
          resource_type: applied.resource_type || undefined,
          user_id: applied.user_id || undefined,
        },
        orgId as string,
      ),
    queryKey: ["audit", orgId, page, pageSize, applied],
  });

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }
  if (!org) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Security</h1>
        <p className="mt-2 text-sm text-slate-400">
          You do not belong to any organisation yet. Security overview is per organisation — join or
          create one first.
        </p>
      </div>
    );
  }

  const audit = auditQuery.data ?? null;

  function onApplyFilters(e: React.FormEvent) {
    e.preventDefault();
    setPage(1);
    setApplied({ action, resource_type: resourceType, user_id: userId });
  }

  function onClearFilters() {
    setAction("");
    setResourceType("");
    setUserId("");
    setPage(1);
    setApplied({ action: "", resource_type: "", user_id: "" });
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Security</h1>
      <p className="mt-1 text-sm text-slate-400">
        Tenant isolation, auth hardening and the audit log for {org.name} — your role here is {role ?? "—"}.
      </p>

      <div className="mt-6 grid max-w-3xl gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Row-level security (RLS)</CardTitle>
            <CardDescription>
              No security-status endpoint exists in the Phase 6 backend — the state below is the
              documented verification (IMPLEMENTATION_STATUS.md, migration 0008), not a live probe.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {RLS_DOCUMENTED_STATEMENT.map((item) => (
              <div key={item.label}>
                <p className="font-medium text-slate-100">{item.label}</p>
                <p className="text-slate-400">{item.detail}</p>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Auth hardening</CardTitle>
            <CardDescription>
              Documented configuration (API_SPECIFICATION.md §33, TENANT_SECURITY_DESIGN.md §5.3) —
              configuration facts, not a live probe.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {AUTH_HARDENING_ITEMS.map((item) => (
              <div key={item.label}>
                <p className="font-medium text-slate-100">{item.label}</p>
                <p className="text-slate-400">{item.detail}</p>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Audit log</CardTitle>
            <CardDescription>
              Append-only audit records for this organisation (newest first). Read-only — there is
              no edit or delete. Owner/admin only.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {!canReadAudit && (
              <p className="text-slate-400">
                Your role ({role}) cannot read the audit log. Only owner and admin can — the backend
                enforces this (403 otherwise).
              </p>
            )}
            {canReadAudit && (
              <>
                <form className="flex flex-wrap items-end gap-2" onSubmit={onApplyFilters}>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-400" htmlFor="audit-action">Action</label>
                    <select
                      className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm"
                      id="audit-action"
                      onChange={(e) => setAction(e.target.value)}
                      value={action}
                    >
                      <option value="">Any action</option>
                      {AUDIT_ACTIONS.map((a) => (
                        <option key={a} value={a}>{a}</option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-400" htmlFor="audit-resource-type">Resource type</label>
                    <Input
                      className="w-40"
                      id="audit-resource-type"
                      onChange={(e) => setResourceType(e.target.value)}
                      placeholder="e.g. project"
                      value={resourceType}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-400" htmlFor="audit-user">User id</label>
                    <Input
                      className="w-56"
                      id="audit-user"
                      onChange={(e) => setUserId(e.target.value)}
                      placeholder="UUID of the actor"
                      value={userId}
                    />
                  </div>
                  <Button type="submit">Apply filters</Button>
                  <Button onClick={onClearFilters} type="button" variant="outline">Clear</Button>
                </form>
                {auditQuery.isPending && <p className="text-slate-400">Loading audit records…</p>}
                {auditQuery.isError && (
                  <p className="text-amber-300">Could not load the audit log — the API may be unreachable.</p>
                )}
                {audit && audit.items.length === 0 && <p className="text-slate-400">No audit records match these filters.</p>}
                {audit && audit.items.length > 0 && (
                  <div className="space-y-2">
                    {audit.items.map((record) => (
                      <div className="rounded-md border border-slate-800 px-3 py-2" key={record.id}>
                        <button
                          className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                          onClick={() => setExpandedId(expandedId === record.id ? null : record.id)}
                          type="button"
                        >
                          <span>
                            <Badge variant="secondary">{record.action}</Badge>{" "}
                            <span className="font-medium text-slate-100">{record.resource_type}</span>{" "}
                            <span className="text-slate-400">{record.actor_type}</span>
                          </span>
                          <span className="text-xs text-slate-500">
                            {new Date(record.created_at).toLocaleString()}
                          </span>
                        </button>
                        {expandedId === record.id && (
                          <div className="mt-2 space-y-1 text-xs text-slate-400">
                            <p>Record: <code className="font-mono">{record.id}</code></p>
                            {record.user_id && <p>User: <code className="font-mono">{record.user_id}</code></p>}
                            {record.resource_id && <p>Resource: <code className="font-mono">{record.resource_id}</code></p>}
                            {record.ip_address && <p>IP: {record.ip_address}</p>}
                            {record.details && Object.keys(record.details).length > 0 && (
                              <pre className="overflow-x-auto rounded bg-slate-900 p-2 text-slate-300">
                                {JSON.stringify(record.details, null, 2)}
                              </pre>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                    <PaginationControls
                      onPageChange={setPage}
                      onPageSizeChange={(size) => {
                        setPageSize(size);
                        setPage(1);
                      }}
                      page={audit.page}
                      pageSize={audit.page_size}
                      totalItems={audit.total_items}
                      totalPages={audit.total_pages}
                    />
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
