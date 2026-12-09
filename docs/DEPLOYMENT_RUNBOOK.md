# BMS Engineering Pro AI — Deployment Runbook (Phase 6)

| Field | Value |
|---|---|
| **Date** | 2026-12-09 |
| **Status** | Phase 6 — backend |
| **Companion docs** | `DEPLOYMENT_ARCHITECTURE.md` (topologies, env vars), `TENANT_SECURITY_DESIGN.md` (isolation, incident outline), `DATABASE_SCHEMA.md` (§15.7 migration 0008), `API_SPECIFICATION.md` (§§5, 29, 30) |

> This runbook is the operational companion to `DEPLOYMENT_ARCHITECTURE.md`.
> It is written for a human operator on a Docker host. Nothing in this
> runbook has been executed end-to-end in the dev VM (no Docker there);
> steps that were verified locally are marked **verified locally**, the
> rest are marked **needs a Docker host**. Never run a restore against
> production without first restoring to staging (see §4.3).

---

## 1. Provisioning a deployment

### 1.1 SaaS (shared)

1. Clone the repo at the release tag/commit; copy `.env.example` to `.env` and fill in every required variable (see `DEPLOYMENT_ARCHITECTURE.md` §4). Secrets come from the secret store — never commit `.env`.
2. `docker compose -f docker-compose.yml -f docker-compose.prod.yml config` — **needs a Docker host** (the file parses as YAML locally, but `docker compose config` was never run in this VM).
3. `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`
4. The `api` service runs `alembic upgrade head` before serving (see `docker-compose.prod.yml`). Confirm the head: `docker compose exec api alembic heads` → `0008 (head)`.
5. Smoke: `curl localhost:8000/health` → `{"status":"ok"}`, `curl localhost:8000/api/v1/health` → `{"status":"ok","database":"ok","storage":"ok"}`.
6. Register the first owner organisation via the API; its subscription defaults to the 14-day `trial` plan (created lazily by `GET /api/v1/billing/subscriptions`).

### 1.2 Enterprise Private Cloud (one deployment per customer)

Same images, separate deployment (see `DEPLOYMENT_ARCHITECTURE.md` §1.2):

1. Provision dedicated resources **by name** and record them in the organisation's deployment config (`POST /api/v1/deployment-configs`, owner/admin only):
   - dedicated Postgres database (`database_ref` — the database *name* only, never a connection string),
   - dedicated S3 bucket / prefix (`storage_bucket_ref`),
   - dedicated Redis (`redis_ref`),
   - dedicated AI credentials reference (`ai_credentials_ref` — the *name* in the secret store, never the key).
   The API rejects any ref that looks like a URL, connection string, password, token or key (400).
2. Deploy with the same compose files, with customer-specific `.env` (own `POSTGRES_DB`, `S3_BUCKET`, `SECRET_KEY`, `GOOGLE_API_KEY` / other provider keys, `EDITION=enterprise`).
3. Run the isolation suite against the deployment before go-live (see §6).
4. Set the backup schedule/retention in the deployment config (`backup_schedule_cron`, `backup_retention_days` — daily minimum, retention per customer contract).

### 1.3 What is NOT provisioned here

- **On-premises** is future only (roadmap §8). Do not provision it from this runbook.
- **No live billing provider** is configured (`BILLING_PROVIDER=stub`, test mode). A customer subscription is a record in `subscriptions` via the stub provider; no money moves and no card data is stored. Choosing a live provider is Md's decision and a separate implementation task.

---

## 2. First run / upgrade checklist

- [ ] `docker compose config` passes on the Docker host.
- [ ] `alembic upgrade head` → `0008 (head)`; `alembic downgrade -1` + `upgrade head` verified on a staging copy before production (verified locally on SQLite and on real PostgreSQL 16 — see `IMPLEMENTATION_STATUS.md`).
- [ ] `/api/v1/health` returns `database: ok, storage: ok`.
- [ ] `GET /api/v1/billing/plans` lists trial/starter/professional/enterprise.
- [ ] Celery worker is running (`docker compose ps worker`) and the `reports`/`trends` queues are consumed; if no worker runs, report/trend endpoints fall back to in-process generation (slower, but functional) — check the API logs for the fallback path.
- [ ] No secret appears in `docker compose config` output or in logs (grep before go-live).

---

## 3. Backup

Run `scripts/backup.sh` (from the repo root; `alembic` must be on PATH — run it from `apps/api` or with the venv activated):

```
scripts/backup.sh <db-name> [backup-dir] [storage-path]
# e.g. scripts/backup.sh bmspro ./backups ./storage
```

It produces `<dir>/bmspro-<db>-<timestamp>.dump` (`pg_dump -Fc`), a storage tarball, and a `.manifest.json` (database, timestamp, dump SHA-256, Alembic head). The dump contains data only — no credentials.

- **Frequency:** daily full (minimum); point-in-time recovery where the hoster supports it.
- **Retention:** platform default 30 days (SaaS); per deployment config for Enterprise.
- **What backup does NOT cover:** secrets/credentials (they live in the secret store, which has its own backup/rotation — see §5), provider-side AI data.

**Verified locally:** `pg_dump`/`pg_restore` round-trip on real PostgreSQL 16 in this VM (see `IMPLEMENTATION_STATUS.md` for the exact commands and counts).

---

## 4. Restore

### 4.1 Procedure

```
scripts/restore.sh <dump-file> <target-db> [storage-archive] [storage-path]
# e.g. scripts/restore.sh ./backups/bmspro-bmspro-20261209T000000Z.dump bmspro_restore \
#        ./backups/bmspro-bmspro-20261209T000000Z.storage.tar.gz
```

The script refuses to restore into a database that already contains BMS data (unless `--force` is passed). Storage is extracted to a **staging** directory only — move it into place manually after verification.

### 4.2 Restore verification procedure (mandatory)

After every restore, before the restored database serves traffic:

1. `alembic heads` → `0008 (head)`; `alembic current` shows the restored DB at head (run `alembic upgrade head` if it is behind — never downgrade a restored DB to match old code).
2. Row counts: `SELECT count(*) FROM organisations / projects / users / subscriptions` — compare against the backup manifest / source counts.
3. Start the API against the restored DB (staging) and run:
   - `GET /health` and `GET /api/v1/health` → 200, `database: ok`.
   - Register/login smoke + `GET /api/v1/billing/subscriptions` returns the restored subscription.
   - RLS smoke: `scripts/rls_smoke_test.sql` against the restored DB (see §6) — cross-org rows must stay invisible.
4. Only then point production at the restored database (or promote the staging restore).

### 4.3 Restore test cadence

Restore to staging at least quarterly (SaaS) and per deployment for Enterprise, including one Enterprise restore. Record the date, the dump used, and the verification results in `IMPLEMENTATION_STATUS.md`.

---

## 5. Rotating secrets

Secrets are rotatable without a code deploy (restart/reload only):

| Secret | How to rotate |
|---|---|
| `SECRET_KEY` / JWT signing key | Set the new value in the secret store, restart `api` + `worker`. All existing sessions are invalidated (refresh tokens are stored hashed and verified against the key — users sign in again). |
| Database password | Change in Postgres (`ALTER ROLE ... PASSWORD`), update the secret store, restart `api` + `worker`. |
| S3 keys | Rotate in the object-storage provider, update the secret store, restart `api` + `worker`. |
| AI provider keys (`GOOGLE_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) | Rotate at the provider, update the secret store, restart `api` + `worker`. Verify with `GET /api/v1/ai/health` (provider shows `configured`). |
| Redis password | Change in Redis config, update `REDIS_PASSWORD`, restart all services. |

After any rotation: check `/api/v1/health`, run one AI health check, and confirm no secret appears in logs.

---

## 6. Security verification

- **Isolation suite:** `DATABASE_URL=sqlite:// pytest` (HTTP isolation, all resource types) + `tests/test_rls_postgres.py` against a real Postgres scratch DB with `BMSPRO_PG_URL` set (see that file's docstring). RLS enforcement (T-11/T-12) was **verified locally on real PostgreSQL 16.16** in Phase 6 — see `IMPLEMENTATION_STATUS.md` for the exact SQL and results.
- **RLS smoke script:** `scripts/rls_smoke_test.sql` (superuser psql session, `SET ROLE bmspro`). Expected: Org A sees only Org A rows; cross-org insert blocked; unset variable sees nothing.
- **FORCE RLS decision (Phase 6): NOT enabled.** The app connects as the table owner today; enabling `FORCE ROW LEVEL SECURITY` for the owner would break bootstrap flows (registration inserts an organisation before any tenant context exists) and every unauthenticated/system path that touches tenant tables. Enabling it requires a separate application role (non-owner) + a migration/seed role + exemptions for bootstrap — recorded in `IMPLEMENTATION_STATUS.md` and `TENANT_SECURITY_DESIGN.md` §4.2 as future work. Compensating controls: application-level `organisation_id` filtering on every query + RLS as defence-in-depth for non-owner roles.
- **Dependency audit:** run `pip-audit` (see `IMPLEMENTATION_STATUS.md` for the Phase 6 result) and `pip list --outdated` before each release; fix critical/high findings or record an accepted risk with owner + date.
- **Secret grep:** `grep -RInE '(sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})' --exclude-dir=.venv --exclude-dir=node_modules .` must return nothing; `git check-ignore apps/api/.env` must confirm `.env` is ignored.

---

## 7. Incident steps

1. **Detect:** audit-log anomalies, isolation-test failures, provider alerts, user reports.
2. **Contain:** revoke the affected tokens/keys (logout-all via `POST /api/v1/auth/logout` without a token revokes all refresh tokens for the user; rotate the compromised provider key per §5); disable the affected account or deployment.
3. **Assess:** use `audit_records` (append-only; `GET /api/v1/audit`, owner/admin) to determine scope — which organisations, which records, which time window.
4. **Notify:** affected organisation owners per the applicable legal/contractual duty. Do not notify via a channel that leaks the incident to other tenants.
5. **Remediate:** fix, add a regression isolation test for the exact failure, rotate credentials, re-run the full isolation suite + RLS smoke.
6. **Review:** post-incident review recorded; `TENANT_SECURITY_DESIGN.md` updated if a control was missing.

---

## 8. Performance smoke

`scripts/perf_smoke.py --base-url http://127.0.0.1:8000 --n 20` records p50/p95 latency for the biggest list endpoints + a pagination sanity check against a running local API. The numbers are **local smoke numbers only** — never production benchmarks. Phase 6 numbers are recorded in `IMPLEMENTATION_STATUS.md`. A staging load test (list endpoints, document upload, AI session creation) against real staging hardware is still open — see the Phase 6 exit-criteria table there.
