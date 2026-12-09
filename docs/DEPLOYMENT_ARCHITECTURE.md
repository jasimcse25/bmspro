# BMS Engineering Pro AI — Deployment Architecture

| Field | Value |
|---|---|
| **Date** | 2026-12-09 |
| **Status** | Phase 0 — Architecture |
| **Version** | 0.1.0 (Phase 0) |
| **Companion docs** | `FINAL_ARCHITECTURE.md` (product/editions/stack), `DATABASE_SCHEMA.md` (migrations), `API_SPECIFICATION.md` (health/version), `TENANT_SECURITY_DESIGN.md` (isolation, secrets), `AI_PROVIDER_ARCHITECTURE.md` (AI credentials) |

> One codebase, two editions, one reference topology. SaaS and Enterprise Private Cloud run the **same Docker images**; they differ in deployment (how many instances, which database/bucket/credentials, which config) — not in code. See `FINAL_ARCHITECTURE.md` §2 and §7.

---

## Table of Contents

1. [Topologies](#1-topologies)
2. [Reference Docker Compose Topology](#2-reference-docker-compose-topology)
3. [Services](#3-services)
4. [Environment Variables](#4-environment-variables)
5. [S3-Compatible Object Storage](#5-s3-compatible-object-storage)
6. [Networking and TLS](#6-networking-and-tls)
7. [Backup and Retention](#7-backup-and-retention)
8. [CI/CD (GitHub Actions)](#8-cicd-github-actions)
9. [Environments](#9-environments)
10. [Hosting Options](#10-hosting-options)
11. [Scaling Notes](#11-scaling-notes)
12. [Observability](#12-observability)
13. [Secrets and Rotation](#13-secrets-and-rotation)
14. [Disaster Recovery (Outline)](#14-disaster-recovery-outline)

---

## 1. Topologies

### 1.1 SaaS (multi-tenant shared cloud)

```
                          Internet
                             │ HTTPS
                             ▼
                 ┌───────────────────────┐
                 │ Nginx / managed       │
                 │ reverse proxy (TLS)   │
                 └────┬────────────┬─────┘
                      │            │
            ┌─────────▼─────┐ ┌────▼──────────┐
            │ web (Next.js) │ │ api (FastAPI) │  (scale api/web horizontally)
            │  (1+ replicas)│ │ (2+ replicas)│
            └───────────────┘ └────┬────┬─────┘
                                   │    │
                     ┌─────────────▼─┐  │  ┌──────────────────┐
                     │ Postgres 16   │  │  │ Celery workers   │
                     │ (shared DB,   │  │  │ (Redis 7 broker) │
                     │  tenant rows) │  │  └──────────────────┘
                     └───────────────┘  │
                     ┌─────────────▼──────────────┐
                     │ Redis 7 (cache + broker)   │
                     └────────────────────────────┘
                     ┌─────────────▼──────────────┐
                     │ S3-compatible bucket       │
                     │ (shared, org/<id>/ prefix) │
                     └────────────────────────────┘
                     ┌─────────────▼──────────────┐
                     │ AI providers (via gateway) │
                     │ platform credentials       │
                     └────────────────────────────┘
```

- One deployment serves many organisations. Isolation is by `organisation_id` + RLS + RBAC + tenant-prefixed storage (§2 of `TENANT_SECURITY_DESIGN.md`).
- Stateless services (`web`, `api`, `worker`) scale horizontally. Postgres, Redis, and object storage scale per §11.

### 1.2 Enterprise Private Cloud (dedicated per customer)

Same images, **separate deployment per customer**:

```
  Customer A deployment                     Customer B deployment
  ┌─────────────────────────┐               ┌─────────────────────────┐
  │ nginx / api / web /     │               │ nginx / api / web /     │
  │ worker (dedicated)      │               │ worker (dedicated)      │
  │ Postgres 16 (dedicated) │               │ Postgres 16 (dedicated) │
  │ Redis 7 (dedicated)     │               │ Redis 7 (dedicated)     │
  │ S3 bucket (dedicated)   │               │ S3 bucket (dedicated)   │
  │ AI creds (dedicated)    │               │ AI creds (dedicated)    │
  │ Backup/retention (own)  │               │ Backup/retention (own)  │
  └─────────────────────────┘               └─────────────────────────┘
```

- Each deployment has its own database, bucket, Redis, and AI credentials, and its own backup/retention policy (§7).
- Deployments may share the same hoster / cluster or be fully separate accounts — that is a hosting decision (§10), not an application difference. The application-level isolation controls are identical in both cases.
- Organisation-specific config (retention, AI allowlist, feature flags) is deployment config for that customer's deployment.

### 1.3 What is *not* a topology in Phase 0

- **On-premises** is future only. No on-premises topology is specified here.
- **Multi-region active-active** is not an MVP topology. Single-region per environment (§11).

---

## 2. Reference Docker Compose Topology

This is the **reference local / small-deployment topology**. It is the shape Phase 1 must produce as `docker-compose.yml` at the repository root. Service names and image tags below are binding for the reference file; production may use a managed equivalent (e.g. managed Postgres instead of a container) with the same version.

```yaml
# docker-compose.yml — reference topology (Phase 1 to implement exactly;
# values shown are illustrative except image tags and service names)
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_DB: ${POSTGRES_DB:-bmspro}
      POSTGRES_USER: ${POSTGRES_USER:-bmspro}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set in .env}
    volumes:
      - postgres_data:/var/lib/postgresql/data
    ports:
      - "5432:5432"   # local dev only; not exposed in production
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-bmspro}"]
      interval: 5s
      timeout: 5s
      retries: 5

  redis:
    image: redis:7
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - redis_data:/data
    ports:
      - "6379:6379"   # local dev only
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 5s
      retries: 5

  api:
    build:
      context: .
      dockerfile: docker/Dockerfile.api
    environment:
      DATABASE_URL: postgresql+psycopg://...   # see §4
      REDIS_URL: redis://redis:6379/0
      # ... all vars in §4
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
    ports:
      - "8000:8000"   # local dev only; via nginx in production

  worker:
    build:
      context: .
      dockerfile: docker/Dockerfile.api
    command: ["celery", "-A", "app.workers.celery_app", "worker", "--loglevel=info"]
    environment:
      DATABASE_URL: postgresql+psycopg://...
      REDIS_URL: redis://redis:6379/0
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy

  web:
    build:
      context: .
      dockerfile: docker/Dockerfile.web
    environment:
      NEXT_PUBLIC_API_URL: ${NEXT_PUBLIC_API_URL:-http://localhost:8000}
    ports:
      - "3000:3000"   # local dev only; via nginx in production
    depends_on:
      - api

  nginx:
    image: nginx:alpine
    volumes:
      - ./docker/nginx.conf:/etc/nginx/nginx.conf:ro
    ports:
      - "80:80"
      - "443:443"
    depends_on:
      - api
      - web

volumes:
  postgres_data:
  redis_data:
```

**Rules:**

- `postgres:16` and `redis:7` are pinned image tags (matching `FINAL_ARCHITECTURE.md` §3). Do not use `latest`.
- `api`, `web`, and `worker` are built from the repo's Dockerfiles. `worker` uses the same image as `api` with a different command.
- Local dev may expose ports directly; production exposes only `nginx` (80/443) — or the managed load balancer's ports.
- `docker-compose.override.yml` holds local-dev overrides (volume mounts for live reload, dev env vars). It is not used in staging/production.
- Healthchecks gate startup order (`depends_on: condition: service_healthy`). The API must also wait for migrations (`alembic upgrade head`) before serving — via an entrypoint script, not by assuming the database is migrated.

---

## 3. Services

| Service | Image / build | Role | State | Scaling |
|---|---|---|---|---|
| `postgres` | `postgres:16` | Relational store (all entities, RLS, audit) | Stateful (volume / managed disk) | Vertical + managed HA in production; read replicas only if a later phase justifies them |
| `redis` | `redis:7` | Cache, Celery broker + result backend, rate-limit store | Stateful (AOF volume / managed) | Vertical; cluster only if a later phase justifies it |
| `api` | `docker/Dockerfile.api` (FastAPI + Uvicorn) | HTTP API `/api/v1/` | Stateless | Horizontal (replicas behind nginx / load balancer) |
| `worker` | Same image as `api` | Celery workers (document processing, AI jobs, exports, reports) | Stateless (jobs carry tenant context) | Horizontal (more workers / queues) |
| `web` | `docker/Dockerfile.web` (Next.js 15) | Frontend (App Router) | Stateless | Horizontal |
| `nginx` | `nginx:alpine` (or managed reverse proxy) | TLS termination, routing, static assets, headers | Stateless (config) | Single in reference topology; managed LB / multiple replicas in production |

**Port assignments (local):** `web` 3000, `api` 8000, `postgres` 5432, `redis` 6379, `nginx` 80/443. Production ports are the hoster's / load balancer's.

---

## 4. Environment Variables

All configuration is via environment. **No secrets are committed.** `.env.example` lists every variable with a placeholder value and a comment; `.env` is git-ignored.

### 4.1 Required in every deployment

| Variable | Example / format | Notes |
|---|---|---|
| `EDITION` | `saas` \| `enterprise` | Selects the edition behaviour (see `FINAL_ARCHITECTURE.md` §7). |
| `ENVIRONMENT` | `dev` \| `staging` \| `production` | |
| `DATABASE_URL` | `postgresql+psycopg://user:pass@postgres:5432/bmspro` | Never committed with a real password. |
| `REDIS_URL` | `redis://redis:6379/0` | |
| `SECRET_KEY` | (random, ≥ 32 bytes, from secret store) | App secret (sessions / signing where applicable). Rotate per §13. |
| `JWT_SECRET` / `JWT_PRIVATE_KEY` | (from secret store) | JWT signing key. Algorithm and key type are a Phase 1 decision; the variable name is fixed here. |
| `AUTH_MODE` | `jwt` \| `interim` | `jwt` in staging/production. `interim` only in local dev (see `API_SPECIFICATION.md` §2.2). Defaults to `jwt`. |
| `S3_ENDPOINT` | `https://s3.<host>` (or provider default) | S3-compatible endpoint. |
| `S3_BUCKET` | `bmspro-saas` / customer-dedicated bucket | Enterprise: dedicated bucket per deployment. |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | (from secret store) | Object-storage credentials. |
| `S3_REGION` | e.g. `eu-west-1` | |
| `NEXT_PUBLIC_API_URL` | `https://api.<host>` / `http://localhost:8000` | Public API base URL for the frontend. |
| `CORS_ALLOWED_ORIGINS` | `https://app.<host>` (comma-separated) | Exact origins; no `*` with credentials. |

### 4.2 AI (see `AI_PROVIDER_ARCHITECTURE.md` §6)

| Variable | Notes |
|---|---|
| `AI_DEFAULT_PROVIDER` | e.g. `openai` |
| `AI_DEFAULT_MODEL` | e.g. provider model name (config value, Phase 3) |
| `AI_STRUCTURED_MODEL` | Model for structured output (Phase 3) |
| `AI_OPENAI_API_KEY` | From secret store; absent = provider not configured |
| `AI_ANTHROPIC_API_KEY` | From secret store; absent = not configured |
| `AI_GEMINI_API_KEY` | From secret store; absent = not configured |
| `AI_LOCAL_BASE_URL` / `AI_LOCAL_API_KEY` | Optional local adapter (Phase 3). Base URL is allowlisted config, never client-supplied. |
| `AI_FALLBACK_PROVIDER` / `AI_FALLBACK_MODEL` | Approved fallback (Phase 3); absent = no fallback |
| `AI_REQUEST_TIMEOUT_SECONDS` | Per-task timeouts (Phase 3) |
| `AI_MONTHLY_QUOTA_DEFAULT` | Default AI quota for new organisations (entitlement default) |

### 4.3 Operational

| Variable | Notes |
|---|---|
| `LOG_LEVEL` | `INFO` (production default) |
| `UPLOAD_MAX_MB` | e.g. `50` — max upload size |
| `UPLOAD_ALLOWED_MIME_TYPES` | Comma-separated allowlist |
| `DATA_RETENTION_DAYS` | Platform default (overridden per organisation) |
| `BACKUP_SCHEDULE` | e.g. `0 2 * * *` (cron expression for the backup job) |
| `CELERY_BROKER_URL` / `CELERY_RESULT_BACKEND` | Usually the same Redis as `REDIS_URL` (separate DB index) |
| `SENTRY_DSN` (optional) | Error reporting, if adopted (Phase 6 decision) |

Any variable added later must be added to `.env.example` in the same change, with a placeholder (never a real value).

---

## 5. S3-Compatible Object Storage

- **What lives here:** original document files (per revision), uploaded evidence files, generated reports/exports, graphic assets where applicable. **Never** database backups with credentials, and never secrets.
- **Key layout:** `org/<organisation_id>/projects/<project_id>/documents/<document_id>/<revision_id>/<filename>` (documents); `org/<organisation_id>/projects/<project_id>/reports/<report_id>/<filename>`; `org/<organisation_id>/…/evidence/<execution_id>/…`. The application builds keys from the resolved organisation — never from client input.
- **SaaS:** one bucket, tenant-prefixed keys. **Enterprise:** dedicated bucket (or dedicated prefix in a customer-owned bucket) per deployment.
- **Access:** backend only (signed/presigned URLs for downloads, short-lived). No public read. Bucket policy denies public access.
- **Versioning / lifecycle:** bucket versioning is a deployment decision; lifecycle rules (transition to cheaper storage, expiry of soft-deleted objects after the retention period) are set per deployment and recorded in the deployment runbook.
- **Duplicate detection:** SHA-256 hashes in Postgres (`DATABASE_SCHEMA.md` §5.3) — the storage layer does not deduplicate by itself.
- **Provider:** any S3-compatible store (managed cloud object storage or a self-hosted MinIO-compatible store). The choice is a hosting decision (§10); the application uses the S3 API only, so the provider is swappable.

---

## 6. Networking and TLS

- **Ingress:** only Nginx / the managed load balancer is internet-facing. `api`, `web` (in production), `postgres`, and `redis` are not directly internet-accessible.
- **TLS:** terminated at Nginx / the managed load balancer. TLS 1.2+ (1.3 preferred). Certificates via the hoster's managed certificates or Let's Encrypt; renewal is automated.
- **Internal traffic:** `api ↔ postgres`, `api ↔ redis`, `worker ↔ postgres/redis`, `web → api` (server-side) run on the private deployment network. In production, internal traffic should use TLS where the managed services support it (record the choice per environment).
- **Egress:** `api`/`worker` need egress to AI provider APIs (OpenAI/Anthropic/Google) and to the S3 endpoint. No other egress is required at runtime. The future Edge Connector is outbound-only from the customer site (see `FINAL_ARCHITECTURE.md` §13) — it does not change this deployment's ingress.
- **Headers (Nginx):** `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy` (frontend), `Referrer-Policy`. Exact values are deployment config; see `TENANT_SECURITY_DESIGN.md` §11.

---

## 7. Backup and Retention

**Phase 6 (2026-12-09):** backup/restore is implemented and tested
locally — see `docs/DEPLOYMENT_RUNBOOK.md` (§3 backup, §4 restore +
restore-verification procedure) and `scripts/backup.sh` /
`scripts/restore.sh`. The scripts were verified end-to-end on a
scratch PostgreSQL 16 database in this VM (dump → restore into a
staging DB → Alembic head `0008`, 4 seeded plans, storage archive
extracted to staging only). Production override:
`docker-compose.prod.yml` (only nginx exposes 80/443; api 2
replicas; `worker` service running Celery `-Q reports,trends`).
YAML parses; `docker compose config` / a real compose run was NOT
verified here (no Docker in this VM).

### 7.1 Postgres

| Item | SaaS | Enterprise Private Cloud |
|---|---|---|
| Backup method | Automated daily snapshot / `pg_dump` + WAL archiving where the hoster supports it (Phase 6 fixes the exact method per hoster) | Same method, **independent schedule and retention per deployment** |
| Frequency | Daily full (minimum); point-in-time recovery where available | Per customer contract (daily minimum) |
| Retention | Platform default (e.g. 30 days — Phase 6 to confirm) | Per deployment config (`DATA_RETENTION_DAYS` / customer contract) |
| Restore test | Restored to a staging database at least quarterly (Phase 6) | Same, per deployment |
| Encryption | At rest (hoster-managed) + in transit (TLS) | Same |

### 7.2 Object storage

- Bucket versioning / replication per deployment (§5). Deleted objects are retained until the retention/GC job removes them after the retention period.
- Backup of object storage is via the provider's versioning/replication, not by copying files into Postgres.

### 7.3 Retention / deletion

- Soft-deleted rows (`deleted_at`) are excluded from the API immediately and purged by a retention job after `data_retention_days` (organisation or deployment default). The purge job is organisation-aware and audited.
- Audit records are retained per the same retention policy; purging audit is a privileged operational task, not an API operation (see `TENANT_SECURITY_DESIGN.md` §7).
- AI usage records are retained for billing/audit; their retention follows the same policy.

### 7.4 What backup does *not* cover

- Secrets / credentials (they live in the secret store, which has its own backup/rotation — see §13).
- Provider-side AI data (prompts/responses sent to a provider are governed by the provider's terms; the platform does not back them up).

---

## 8. CI/CD (GitHub Actions)

Workflows live in `.github/workflows/`. The pipeline below is the Phase 0 baseline; Phase 1 implements it. **Phase 6 note (2026-12-09):** no CI step change was needed for Phase 6 — the backend job already installs `requirements.txt`, runs pytest (which now includes `test_phase6.py` and the gated `test_rls_postgres.py`, skipped without `BMSPRO_PG_URL`), and checks migrations on SQLite. The Postgres migration check (§8.1 step 4) and the RLS enforcement test still need a Postgres service container in CI — the `migration-check` job in `ci.yml` remains a placeholder. `ci.yml` still needs adding via the GitHub web UI.

### 8.1 Pull-request pipeline (`ci.yml` — on every PR)

1. Checkout.
2. Backend: install deps (locked), Ruff (lint), `mypy`/`pyright` (typecheck — per Phase 1 tooling decision), Pytest (unit + integration against Postgres 16 + Redis 7 service containers, migrations applied).
3. Frontend: install deps (locked), ESLint, Prettier check, `tsc --noEmit` (strict), Vitest.
4. Migration check: `alembic upgrade head` on a fresh Postgres 16, then `downgrade -1` + `upgrade head` for the latest migration.
5. OpenAPI contract check: generated schema diff / snapshot test.
6. Docker build: `api` and `web` images build successfully.
7. **Isolation tests** (see `TENANT_SECURITY_DESIGN.md` §9) — a failure blocks the merge.

### 8.2 Main-branch pipeline (`deploy.yml` — on merge to `main`)

1. All `ci.yml` steps.
2. Build and push Docker images (tagged by commit SHA + `latest` for the environment).
3. Deploy to **staging** (migrations run as a separate, prior step — never as part of the container startup in staging/production without a lock).
4. Smoke tests against staging (health, login, create project, upload document — Playwright smoke).
5. Manual approval gate → deploy to **production** (SaaS). Enterprise deployments deploy per customer on their own schedule/approval.

### 8.3 Rules

- No deployment without a green CI run. No direct pushes to `main` (branch protection).
- Migrations run before the new code serves traffic (expand-and-contract — see `DATABASE_SCHEMA.md` §16).
- Rollback is by redeploying the previous image + (if needed) the Alembic `downgrade` for that release — recorded in the release note.
- Secrets for CI/CD live in GitHub Actions secrets, never in workflow files.
- No secret is printed in CI logs.

---

## 9. Environments

| Environment | Purpose | Data | Auth |
|---|---|---|---|
| `dev` (local Docker Compose) | Development | Seed/demo data only | `AUTH_MODE=interim` allowed |
| `staging` | Pre-production verification, E2E, demo | Seed/demo data; no real customer data | JWT only |
| `production` (SaaS) | Live SaaS | Real customer data | JWT only |
| Enterprise deployment (per customer) | Live for that customer | That customer's real data | JWT only |

- Staging mirrors production topology (same images, same Compose/services shape or managed equivalents) so a staging pass is meaningful.
- Production data is never copied to dev/staging. If a production-like dataset is needed for testing, it is synthetic seed data.
- Environment promotion is by image tag, not by rebuilding.

---

## 10. Hosting Options

Phase 0 does **not** fix a hoster. The architecture is hoster-agnostic by design (Docker images + Postgres 16 + Redis 7 + S3-compatible storage + Nginx). Options that fit, to be decided at the Phase 0 gate or in Phase 6 (record the decision when made):

| Option | Fit |
|---|---|
| Managed cloud (e.g. AWS / GCP / Azure): managed Postgres, managed Redis, managed object storage, managed load balancer, container service | Best fit for SaaS scale and for Enterprise deployments that accept a public-cloud hoster. |
| VPS / single-host Docker Compose (reference topology as-is) | Fits early SaaS, staging, and small Enterprise deployments. |
| Kubernetes | Fits later scale; not required for the MVP. Do not introduce Kubernetes before the Compose topology is proven. |

**Decision criteria:** data-residency requirements (Enterprise), cost, operational burden, backup/HA capabilities, and the customer's own hosting constraints. The decision must be recorded with the chosen Postgres/Redis/object-storage equivalents and their versions (Postgres 16, Redis 7 — the versions do not change with the hoster).

---

## 11. Scaling Notes

| Layer | MVP | When to scale |
|---|---|---|
| `api` / `web` | 1–2 replicas | Add replicas behind the load balancer; stateless, so this is the first lever. |
| `worker` (Celery) | 1–2 workers | Add workers; split queues by task type (documents, AI, exports) when one queue backs up. |
| Postgres 16 | Single instance (vertical) | Vertical first; managed HA (standby) for production; read replicas only if read load justifies them (and only for explicitly read-only queries). |
| Redis 7 | Single instance | Vertical; cluster only if cache/broker load justifies it. |
| Object storage | Managed / single bucket | Scales with the provider; no application change. |
| AI | Gateway + provider quotas | Per-provider rate limits and quotas are the binding constraint; the gateway's retry/back-off and per-org quotas (§11 of `AI_PROVIDER_ARCHITECTURE.md`) manage it. |

**What is not scaled in the MVP:** multi-region, active-active, sharding by tenant (Enterprise already shards by deployment). If SaaS outgrows a single Postgres, the scaling design is a separate phase — do not shard in the MVP.

---

## 12. Observability

| Area | Standard |
|---|---|
| Health | `/health` (liveness) and `/api/v1/health` (readiness: DB, Redis) — see `API_SPECIFICATION.md` §5. AI provider health via `GET /api/v1/ai/providers`. |
| Logging | Structured JSON logs from `api`/`worker`/`web`; `X-Request-Id` on every request and every log line for that request. No secrets/tokens/provider keys in logs. Log retention per deployment config. |
| Metrics | Request latency / error rate per endpoint, Celery queue depth, DB connection count, AI calls/tokens/cost per org (from `ai_usage_records`). Exact metrics stack (e.g. Prometheus) is a Phase 6 decision; the application exposes the data, the stack is deployment config. |
| Alerting | Health-check failure, elevated 5xx rate, queue backup, backup failure, disk usage. Alerting tooling is a Phase 6 decision. |
| Tracing | Request id propagation (§12, logging). Distributed tracing is a later-phase option, not an MVP requirement. |

---

## 13. Secrets and Rotation

- Secrets live in environment variables (local) or the deployment's secret store (staging/production/Enterprise). The store is a deployment decision (cloud secret manager, Docker secrets, etc.) — record it per environment.
- **Rotation:** JWT signing keys, `SECRET_KEY`, DB passwords, S3 keys, and AI provider keys must be rotatable without a code deploy (restart/reload). The rotation procedure per secret is documented in the deployment runbook (Phase 6).
- **No secret in the repo, in CI logs, in application logs, or in a Docker image layer.** Build-time secrets use Docker build secrets, not `ENV` in the Dockerfile.
- **Enterprise:** dedicated AI credentials and dedicated DB/S3 credentials per deployment, stored in that deployment's secret store — never shared with the SaaS deployment's store.

---

## 14. Disaster Recovery (Outline)

Phase 0 states the outline; a tested runbook is a Phase 6 deliverable.

1. **Backup** per §7 (daily Postgres, versioned object storage).
2. **Restore** to a staging database first (validates the backup), then to production.
3. **RTO / RPO** are set per environment / per Enterprise contract in Phase 6 (not fixed in Phase 0 — do not promise numbers to customers on the basis of this document).
4. **Restore test** at least quarterly (Phase 6), including a restore of an Enterprise deployment's dedicated database.
5. **Failure modes to rehearse:** Postgres loss, Redis loss (cache/broker — jobs are requeueable; in-flight AI sessions are marked `failed` and can be retried by the user), object-storage loss (versioning/replication), and provider outage (AI fallback / graceful degradation — see `AI_PROVIDER_ARCHITECTURE.md` §10).

---

*End of DEPLOYMENT_ARCHITECTURE.md — Phase 0, 2026-12-09.*
