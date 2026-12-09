"use client";

import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { API_BASE_URL, getDeploymentConfig, getHealth, getLegacyAiHealth, legacyProviderHealthy } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { deploymentDisplayValue, isNotFoundError } from "@/lib/phase6";

/**
 * Deployment config view (Phase 6, DEPLOYMENT_ARCHITECTURE.md §4/§7,
 * FINAL_ARCHITECTURE.md §7, apps/api/app/api/v1/deployment.py).
 *
 * READ-ONLY. This page shows deployment configuration — never secrets:
 * the config stores REFERENCES BY NAME ONLY (database_ref,
 * storage_bucket_ref, redis_ref, ai_credentials_ref) and the API
 * rejects anything that looks like a secret, a URL or a connection
 * string, so those names are safe to display. Any other secret-like
 * value is shown as "Configured via environment — value never shown"
 * (see lib/phase6.ts deploymentDisplayValue). Creating or changing a
 * config is an owner/admin operator action outside this UI.
 *
 * Sources, labelled on the page:
 * - Live: GET /deployment-configs/current (404 = no config recorded
 *   yet for this organisation — not "API missing"), the
 *   organisation's edition + data-retention days (from the signed-in
 *   session), the API health endpoint, and the AI gateway health
 *   endpoint (default provider/model + per-provider configured state).
 * - Documented deployment facts (storage is the backend's local
 *   filesystem — S3 is NOT live, Phase 2; backup method/schedule is a
 *   per-deployment setting) are labelled as documented, not live.
 */

export default function DeploymentPage() {
  const auth = useRequireAuth();
  const org = auth.activeOrganisation;
  const orgId = org?.id;

  const configQuery = useQuery({
    enabled: auth.isAuthenticated && Boolean(orgId),
    queryFn: () => getDeploymentConfig(orgId as string),
    queryKey: ["deployment-config", orgId],
    retry: false,
  });
  const healthQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: getHealth,
    queryKey: ["api-health"],
  });
  const aiHealthQuery = useQuery({
    enabled: auth.isAuthenticated,
    queryFn: getLegacyAiHealth,
    queryKey: ["ai-health"],
  });

  if (auth.isLoading || !auth.isAuthenticated) {
    return <p className="text-sm text-slate-400">Checking sign-in…</p>;
  }
  if (!org) {
    return (
      <div>
        <h1 className="text-2xl font-bold text-slate-50">Deployment</h1>
        <p className="mt-2 text-sm text-slate-400">
          You do not belong to any organisation yet. Deployment configuration is shown per
          organisation — join or create one first.
        </p>
      </div>
    );
  }

  const config = configQuery.data ?? null;
  const noConfigRecorded = isNotFoundError(configQuery.error);
  const aiHealth = aiHealthQuery.data ?? null;
  const providers = aiHealth?.providers ? Object.entries(aiHealth.providers) : [];

  return (
    <div>
      <h1 className="text-2xl font-bold text-slate-50">Deployment</h1>
      <p className="mt-1 text-sm text-slate-400">
        Read-only deployment configuration for {org.name}. Secrets and credentials are never
        displayed on this page.
      </p>

      <div className="mt-4 max-w-2xl rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-sm text-sky-200" role="note">
        This deployment is not a live production claim: there is no live hosting, no Docker run and
        no payment provider in this environment. Values below come from the API where the backend
        exposes them; anything the API does not expose is labelled as configured via environment or
        as a documented default — never guessed.
      </div>

      <div className="mt-6 grid max-w-2xl gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Deployment config</CardTitle>
            <CardDescription>
              The organisation&apos;s recorded deployment config (GET /deployment-configs/current).
              Values are references by name only — never secrets, URLs or connection strings.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {configQuery.isPending && <p className="text-slate-400">Loading deployment config…</p>}
            {noConfigRecorded && (
              <p className="text-slate-400">
                No deployment config recorded for this organisation yet. An owner or admin records
                one via the API (POST /deployment-configs); until then the deployment runs on the
                platform defaults shown below.
              </p>
            )}
            {configQuery.isError && !noConfigRecorded && (
              <p className="text-amber-300">Could not load the deployment config — the API may be unreachable.</p>
            )}
            {config && (
              <>
                <p>
                  Edition: <span className="font-medium text-slate-100">{config.edition}</span>
                </p>
                <p>
                  Database:{" "}
                  <span className="font-medium text-slate-100">{deploymentDisplayValue("database_ref", config.database_ref)}</span>
                </p>
                <p>
                  Storage bucket:{" "}
                  <span className="font-medium text-slate-100">{deploymentDisplayValue("storage_bucket_ref", config.storage_bucket_ref)}</span>
                </p>
                <p>
                  Redis:{" "}
                  <span className="font-medium text-slate-100">{deploymentDisplayValue("redis_ref", config.redis_ref)}</span>
                </p>
                <p>
                  AI credentials:{" "}
                  <span className="font-medium text-slate-100">{deploymentDisplayValue("ai_credentials_ref", config.ai_credentials_ref)}</span>
                </p>
                <p>
                  Backup schedule:{" "}
                  <span className="font-medium text-slate-100">{deploymentDisplayValue("backup_schedule_cron", config.backup_schedule_cron)}</span>
                </p>
                <p>
                  Backup retention:{" "}
                  <span className="font-medium text-slate-100">
                    {config.backup_retention_days == null ? "Not set" : `${config.backup_retention_days} days`}
                  </span>
                </p>
                {config.notes && <p className="text-slate-400">Notes: {config.notes}</p>}
                <p className="text-slate-500">
                  Recorded {new Date(config.created_at).toLocaleDateString()}
                  {config.updated_at !== config.created_at ? ` · updated ${new Date(config.updated_at).toLocaleDateString()}` : ""}
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Edition &amp; environment</CardTitle>
            <CardDescription>Live values from the signed-in session and the API health endpoint.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>
              Organisation edition: <span className="font-medium text-slate-100">{org.edition ?? "saas"}</span>{" "}
              <span className="text-slate-500">(the deployment itself is selected by config)</span>
            </p>
            <p>
              API: <span className="font-medium text-slate-100">{API_BASE_URL}</span>
            </p>
            {healthQuery.isSuccess && (
              <p>
                API health: <span className="font-medium text-slate-100">{healthQuery.data.status}</span>
                {healthQuery.data.service ? ` · ${healthQuery.data.service}` : ""}
                {healthQuery.data.version ? ` · v${healthQuery.data.version}` : ""}
              </p>
            )}
            {healthQuery.isError && <p className="text-amber-300">API health could not be read — the API may be unreachable.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Backup &amp; retention</CardTitle>
            <CardDescription>DEPLOYMENT_ARCHITECTURE.md §7 — per-deployment settings.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>
              Data retention (this organisation):{" "}
              <span className="font-medium text-slate-100">
                {org.data_retention_days == null ? "Platform default (no per-organisation override set)" : `${org.data_retention_days} days`}
              </span>
            </p>
            <p className="text-slate-400">
              Backup method (documented): automated daily snapshot / pg_dump + WAL archiving where
              the hoster supports it; the exact method is fixed per hoster in Phase 6. Backup/restore
              has NOT been tested in this environment — no backup run is claimed here.
            </p>
            <p className="text-slate-400">
              Audit records are retained per the same retention policy; purging audit is a privileged
              operational task, not an API operation.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Storage</CardTitle>
            <CardDescription>Document / report / evidence storage for this deployment.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p className="text-slate-400">
              Documented (Phase 2): storage is the backend&apos;s local filesystem. S3-compatible
              object storage is NOT live — no bucket, endpoint or credentials are configured in this
              deployment.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>AI configuration</CardTitle>
            <CardDescription>Live values from the AI gateway health endpoint.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {aiHealthQuery.isPending && <p className="text-slate-400">Loading AI health…</p>}
            {aiHealthQuery.isError && <p className="text-amber-300">AI health could not be read — the API may be unreachable.</p>}
            {aiHealth && (
              <>
                <p>
                  Default provider:{" "}
                  <span className="font-medium text-slate-100">{aiHealth.default_provider ?? "not set"}</span>
                </p>
                <p>
                  Default model:{" "}
                  <span className="font-medium text-slate-100">{aiHealth.default_model ?? "not set (adapter default applies)"}</span>
                </p>
                {providers.length > 0 && (
                  <ul className="space-y-1">
                    {providers.map(([name, info]) => (
                      <li key={name}>
                        {name}:{" "}
                        <span className="text-slate-200">
                          {legacyProviderHealthy(info) ? "configured" : "not configured"}
                          {info.model ? ` · model ${info.model}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-slate-400">
                  &ldquo;Configured&rdquo; means a credential is present in the deployment — it does
                  not mean a live generation call works from this environment (see the AI Gateway page).
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Secrets</CardTitle>
            <CardDescription>What this page deliberately never shows.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-slate-400">
            <p>
              Database credentials, storage credentials, AI provider keys, JWT signing keys and
              backup credentials are held in the deployment secret store / environment only. No secret
              value, key, token or password appears on this page or in any API response the frontend
              renders.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
