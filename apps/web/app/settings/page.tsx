"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  API_BASE_URL,
  changeMemberRole,
  inviteMember,
  listInvitations,
  listMemberships,
  removeMember,
  updateOrganisation,
} from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

const ROLES = ["owner", "admin", "engineer", "qa", "viewer", "billing_admin"];
const CAN_MANAGE_MEMBERS = ["owner", "admin"];

/**
 * Settings (Phase 1): protected route. Organisation settings and the member
 * list come from the real API (PATCH /organisations/:id, GET/POST/PATCH/
 * DELETE .../memberships, GET .../invitations). Invites are recorded only —
 * no email is sent in Phase 1 (the backend labels them as such). The
 * backend enforces every role rule; this page also hides member-management
 * controls from roles that cannot use them.
 */
export default function SettingsPage() {
  const auth = useRequireAuth();
  const queryClient = useQueryClient();
  const org = auth.activeOrganisation;
  const orgId = org?.id;

  const membersQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => listMemberships(orgId as string),
    queryKey: ["memberships", orgId],
  });
  const invitationsQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId) && auth.activeRole !== null && CAN_MANAGE_MEMBERS.includes(auth.activeRole),
    queryFn: () => listInvitations(orgId as string),
    queryKey: ["invitations", orgId],
  });

  const [name, setName] = useState("");
  const [aiConsent, setAiConsent] = useState(false);
  const [retention, setRetention] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("viewer");
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (org) {
      setName(org.name);
      setAiConsent(org.ai_consent_external_providers ?? false);
      setRetention(org.data_retention_days == null ? "" : String(org.data_retention_days));
    }
  }, [org]);

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }
  if (!org) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Settings</h1>
        <p className="mt-2 text-sm text-slate-400">
          You do not belong to any organisation yet. Create one from the registration page
          (organisation name) or ask an organisation owner to invite you.
        </p>
      </div>
    );
  }

  const canManage = auth.activeRole !== null && CAN_MANAGE_MEMBERS.includes(auth.activeRole);
  const canEditOrg = canManage;

  async function onSaveOrg(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    setBusy(true);
    try {
      await updateOrganisation(orgId as string, {
        ai_consent_external_providers: aiConsent,
        data_retention_days: retention.trim() === "" ? null : Number(retention),
        name: name.trim(),
      });
      setSaved("Organisation settings saved.");
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not save settings.");
    } finally {
      setBusy(false);
    }
  }

  async function onInvite(e: React.FormEvent) {
    e.preventDefault();
    setInviteMsg(null);
    setError(null);
    try {
      await inviteMember(orgId as string, inviteEmail.trim(), inviteRole);
      setInviteMsg(`Invitation recorded for ${inviteEmail.trim()} (${inviteRole}). No email is sent in Phase 1 — the invitee registers with that email to join.`);
      setInviteEmail("");
      await queryClient.invalidateQueries({ queryKey: ["memberships", orgId] });
      await queryClient.invalidateQueries({ queryKey: ["invitations", orgId] });
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not invite the member.");
    }
  }

  async function onRoleChange(membershipId: string, role: string) {
    setError(null);
    try {
      await changeMemberRole(orgId as string, membershipId, role);
      await queryClient.invalidateQueries({ queryKey: ["memberships", orgId] });
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not change the role.");
    }
  }

  async function onRemove(membershipId: string) {
    setError(null);
    try {
      await removeMember(orgId as string, membershipId);
      await queryClient.invalidateQueries({ queryKey: ["memberships", orgId] });
    } catch (cause) {
      setError(cause instanceof ApiError ? (cause.detail() ?? cause.message) : "Could not remove the member.");
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Settings</h1>
      <p className="mt-1 text-sm text-slate-400">
        Organisation settings for {org.name} — your role here is {auth.activeRole ?? "—"}.
      </p>
      {error && <p className="mt-4 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">{error}</p>}

      <div className="mt-6 grid max-w-2xl gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Organisation</CardTitle>
            <CardDescription>Saved to the API (owner/admin only).</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={onSaveOrg}>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="org-name">Organisation name</label>
                <Input disabled={!canEditOrg} id="org-name" onChange={(e) => setName(e.target.value)} value={name} />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="org-plan">Plan / edition</label>
                <Input disabled id="org-plan" value={org.edition ?? "saas"} />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input checked={aiConsent} disabled={!canEditOrg} onChange={(e) => setAiConsent(e.target.checked)} type="checkbox" />
                Allow sending content to external AI providers (privacy gate)
              </label>
              <p className="text-xs text-slate-500">
                When off, the AI gateway refuses any request that would send document or project
                content to an external provider (422 — no provider call is made) unless the user
                authorises that single request. Local extraction (no AI provider) is not affected.
                See the <Link className="text-sky-400 hover:underline" href="/ai">AI Gateway</Link> page
                for provider health and usage.
              </p>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="org-retention">Data retention (days, blank = platform default)</label>
                <Input disabled={!canEditOrg} id="org-retention" inputMode="numeric" onChange={(e) => setRetention(e.target.value)} value={retention} />
              </div>
              <Button disabled={!canEditOrg || busy} type="submit">{busy ? "Saving…" : "Save settings"}</Button>
              {saved && <p className="text-sm text-slate-400" role="status">{saved}</p>}
              {!canEditOrg && <p className="text-sm text-slate-500">Only an owner or admin can edit organisation settings.</p>}
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Members</CardTitle><CardDescription>Live membership list for this organisation.</CardDescription></CardHeader>
          <CardContent className="space-y-3 text-sm">
            {membersQuery.isPending && <p className="text-slate-400">Loading members…</p>}
            {membersQuery.isError && <p className="text-amber-300">Could not load members — the API may be unreachable.</p>}
            {membersQuery.isSuccess && membersQuery.data.items.length === 0 && <p className="text-slate-400">No members found.</p>}
            {membersQuery.data?.items.map((m) => (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 px-3 py-2" key={m.id}>
                <span>
                  <span className="block font-medium text-slate-100">{m.user?.full_name || m.user?.email || m.user_id}</span>
                  <span className="text-xs text-slate-500">{m.user?.email}</span>
                </span>
                {canManage ? (
                  <span className="flex items-center gap-2">
                    <select
                      aria-label={`Role for ${m.user?.email ?? m.user_id}`}
                      className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-sm"
                      onChange={(e) => void onRoleChange(m.id, e.target.value)}
                      value={m.role}
                    >
                      {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                    <Button onClick={() => void onRemove(m.id)} size="sm" variant="destructive">Remove</Button>
                  </span>
                ) : (
                  <Badge variant="secondary">{m.role}</Badge>
                )}
              </div>
            ))}
            {canManage && (
              <form className="space-y-2 border-t border-slate-800 pt-4" onSubmit={onInvite}>
                <p className="font-medium text-slate-200">Invite a member</p>
                <div className="flex flex-wrap gap-2">
                  <Input className="min-w-0 flex-1" onChange={(e) => setInviteEmail(e.target.value)} placeholder="teammate@example.com" required type="email" value={inviteEmail} />
                  <select
                    aria-label="Role for the new member"
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-sm"
                    onChange={(e) => setInviteRole(e.target.value)}
                    value={inviteRole}
                  >
                    {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                  <Button type="submit">Invite</Button>
                </div>
                {inviteMsg && <p className="text-slate-400" role="status">{inviteMsg}</p>}
              </form>
            )}
            {canManage && invitationsQuery.data && invitationsQuery.data.items.length > 0 && (
              <div className="border-t border-slate-800 pt-4">
                <p className="font-medium text-slate-200">Pending invitations (recorded, no email sent)</p>
                {invitationsQuery.data.items.filter((i) => i.status === "pending").map((i) => (
                  <p className="text-slate-400" key={i.id}>{i.email} · {i.role}</p>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>API connection</CardTitle><CardDescription>Where this frontend expects the backend.</CardDescription></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>Base URL: <code className="font-mono text-slate-200">{API_BASE_URL}</code></p>
            <p className="text-slate-400">Set <code className="font-mono">NEXT_PUBLIC_API_URL</code> in <code className="font-mono">.env.local</code> to point at a different API. See README.md.</p>
            <p className="text-slate-400">Tenant context comes from your signed-in session (httpOnly-cookie session via the Next.js proxy — the browser holds no token). <code className="font-mono">X-Organisation-Id</code> is only an organisation selection within that session — never authentication.</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
