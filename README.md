# BMS Engineering Pro AI

One unified engineering platform for building management systems — SaaS and
Enterprise Private Cloud editions from a single shared codebase.

**Status: Phase 1 complete — real JWT auth, organisations, memberships and
tenant isolation implemented and verified locally (SQLite only; Postgres/RLS
execution, Docker Compose and CI are still unverified — see
[IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)). Phase 2 backend is
done and the Phase 2 frontend is done (dashboard, entities, documents, IO
import/export/validation, pagination envelope, httpOnly-cookie token storage)
and verified locally against the same SQLite backend; Phase 2 as a whole is
NOT marked complete — the coordinator finishes it. Phase 3 backend is done
(AI gateway with OpenAI/Anthropic/Gemini/local adapters, sessions API,
document requirement extraction incl. a labelled local-parsing mode, SDS/SOO
versioning + AI drafting, HLC, migration 0004 — 117 backend tests green,
verified live against the same SQLite backend with a local stub endpoint;
no live provider call has been made, no provider keys exist; the Phase 3
frontend is a sibling workstream and Phase 3 as a whole is NOT marked
complete — the coordinator finishes it). Phase 4 is complete (FAT/SFAT/SAT
test cases + executions + sign-off, HVAC templates, BACnet/Modbus offline
tools, reports, migration 0006 — 143 backend tests green, verified on SQLite
and real PostgreSQL 16.16). **Phase 5 backend is done** (Siemens/Desigo
offline workspaces with CSV import/export/validate, graphics with IO-point
binding validation, alarms with acknowledge/resolve + audit-derived history,
trends with JSON/CSV ingest + cursor pagination + analysis, QA/QC with
status lifecycle + comments, handover with readiness + sign-off + manifest,
`explain-issue` resolving real QA/QC issues, migration 0007 — 156 backend
tests green, verified live against the same SQLite backend and on real
PostgreSQL 16.16; no live Siemens/Desigo integration is claimed or built;
no live Gemini provider call has been verified — see
[IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md). The Phase 5 frontend
is done too (Siemens/Desigo offline workspaces, graphics, alarms,
trends, QA/QC, handover — 7 new project pages, Vitest 102/102, live
Playwright phase5 flow green against the same SQLite backend) and Phase 5
as a whole is NOT marked complete — the coordinator finishes it). **Phase 6
backend is done** (subscriptions with lazy 14-day trial, plans catalogue,
usage vs quota, Edge Connector registration + health, deployment configs,
audit log, migration 0008 — 182 backend tests green, verified live against
the same SQLite backend and on real PostgreSQL 16.16; RLS enforcement
(T-11/T-12) verified on real Postgres as a non-owner role; report
generation + trend analysis verified through a real Celery worker with
Redis 7; backup/restore scripts verified end-to-end on a scratch DB;
no billing provider is connected — the only provider is a labelled
stub, no payment is taken; the Edge Connector is foundations only —
no live device connection exists; `pip-audit` found 52 known
vulnerabilities in 5 pinned packages — recorded, not fixed in this
phase; see [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)). **Phase 6 frontend is
done too** (billing with usage vs quota + change-plan/cancel, read-only
deployment config view, Edge Connector registration + health, admin
security overview with audit log — Vitest 119/119, live Playwright
phase6 flow green against the same SQLite backend, full live suite 6/6) and
Phase 6 as a whole is NOT marked complete — the coordinator finishes it).**

## What it is

BMS Engineering Pro AI supports professional BMS engineering workflows:
project and document management, IO engineering, requirements, SDS/SOO, HLC,
FAT/SFAT, SAT, HVAC templates, BACnet and Modbus offline tools, Siemens and
Desigo workspaces, graphics mapping, alarms, trend analysis, QA/QC and
handover, subscriptions with usage quotas, deployment configuration,
Edge Connector foundations (no live device connection) and the audit log
— with a multi-provider AI gateway (OpenAI, Anthropic, Google Gemini,
optional local OpenAI-compatible model) as engineering assistance.

AI output is **unverified engineering assistance until reviewed by a qualified
engineer**. AI-generated control logic is never deployed to live equipment.
No native Siemens ABT Site or Desigo CC integration is claimed — none has
been verified or tested. Live network operations are out of scope for the MVP;
the Edge Connector is a future roadmap item only.

## Editions (one codebase, no fork)

| Edition | Deployment | Data | AI credentials |
|---|---|---|---|
| **SaaS** | Shared cloud app, multi-tenant | Organisation-isolated rows in shared PostgreSQL | Shared / per-org provider config |
| **Enterprise Private Cloud** | Dedicated app deployment | Dedicated PostgreSQL + dedicated object storage | Dedicated AI credentials, org-specific config, independent backup/retention |

Edition behaviour is controlled by deployment configuration and feature
entitlements — never by forking the code. On-premises deployment is a separate
future option, not part of this release.

## Stack

- **Frontend:** Next.js 15 App Router, React 19, TypeScript strict, Tailwind CSS 3.4, shadcn/ui-style components, TanStack Query 5, TanStack Table 8, Zod 3
- **Backend:** Python 3.12, FastAPI 0.115, Pydantic v2, SQLAlchemy 2.0, Alembic 1.14, PostgreSQL 16
- **Background:** Redis 7, Celery 5.4
- **AI:** Central AI Gateway — OpenAI / Anthropic / Google Gemini / local OpenAI-compatible adapters
- **Infra:** Docker, Docker Compose, S3-compatible storage, Nginx, GitHub Actions CI/CD
- **Testing:** Pytest, Vitest, Playwright (Playwright from Phase 1)

Full architecture: [docs/FINAL_ARCHITECTURE.md](docs/FINAL_ARCHITECTURE.md)

## Repository layout

```text
bmspro/
├── apps/
│   ├── web/            # Next.js frontend (App Router)
│   └── api/            # FastAPI backend + Alembic migrations
├── docs/               # Phase 0 architecture documentation
│   ├── FINAL_ARCHITECTURE.md
│   ├── DATABASE_SCHEMA.md
│   ├── API_SPECIFICATION.md
│   ├── TENANT_SECURITY_DESIGN.md
│   ├── AI_PROVIDER_ARCHITECTURE.md
│   ├── DEPLOYMENT_ARCHITECTURE.md
│   └── IMPLEMENTATION_ROADMAP.md
├── .github/workflows/  # CI
├── docker-compose.yml  # postgres:16, redis:7, api, web, nginx
├── nginx.conf
├── .env.example
├── IMPLEMENTATION_STATUS.md
└── LICENSE (MIT)
```

## Quickstart (local development)

```bash
cp .env.example .env          # fill in values; never commit real secrets
docker compose up --build     # db + redis + api (:8000) + web (:3000) + nginx (:80)
```

Without Docker (this is how the foundation was verified in the dev VM):

```bash
# Backend
cd apps/api
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
DATABASE_URL=sqlite:// .venv/bin/python -m pytest -q
DATABASE_URL=sqlite:///./dev.db .venv/bin/alembic upgrade head
.venv/bin/uvicorn app.main:app --reload --port 8000

# Frontend (separate terminal)
cd apps/web
npm install
npm run dev                   # http://localhost:3000
```

## What is real vs demo (Phase 4 backend — read this first)

- **Real:** FastAPI app with health endpoints, real JWT auth (register /
  login / logout / refresh with rotation / me / switch-organisation, bcrypt,
  15-minute access tokens, rate limits on login/register — 429 with
  `Retry-After`), organisation + membership CRUD with RBAC and
  last-owner protection, project and IO-point CRUD scoped to the active
  organisation (cross-org ids → 404, unauthenticated → 401),
  buildings/systems/equipment/controllers CRUD, document upload/revisions/
  download with SHA-256 duplicate detection (409 `duplicate_document`),
  IO CSV import/export/validation (CSV only — XLSX is not implemented),
  dashboard summary counts + recent activity, tenant-isolation
  tests, **AI gateway (OpenAI/Anthropic/Gemini/local adapters over httpx,
  task-based routing from env config, privacy gate, retry + fallback, usage
  + cost estimates), AI sessions API (inline execution), document requirement
  extraction (provider mode + labelled local-parsing mode), requirements
  CRUD + verify/reject, control-sequence CRUD + versioning + AI drafting +
  approve, HLC (Hot Loop Check) CRUD with IO-point links and per-check
  outcome/tester/date, per-org monthly AI quota
  (1000/month/org) and org AI consent endpoint**, **FAT/SFAT/SAT test cases
  + immutable executions with step results and witness/approver sign-off,
  HVAC profiles + built-in templates (AHU, FCU, VAV, chiller plant, pump
  set) that create a starter system/equipment/IO/profiles/SDS draft in one
  transaction, BACnet/Modbus offline mapping CRUD + CSV import/export +
  validation (no live network code), reports (project_summary, io_list,
  test_summary) generated in-process with CSV download**, **subscriptions
  with lazy 14-day trial + plan catalogue (trial/starter/professional/
  enterprise) + usage vs quota + change-plan/cancel (billing provider is
  a labelled stub — test mode only, no payment is taken), deployment
  configs (read-only view, references by name only, secrets never
  displayed), Edge Connector registration + health reporting (foundations
  only — no live device connection), audit log (owner/admin, paginated,
  filterable)**, Alembic migrations 0001
  + 0002 + 0003 + 0004 + 0005 (HLC Hot Loop Check revision) + 0006 (Phase 4
  entities, RLS policies) + 0007 (Phase 5 entities, RLS policies) + 0008
  (Phase 6 subscriptions/deployment/edge, RLS policies), Next.js pages with real login, auth context,
  protected routes, organisation switcher and live dashboard/project/
  document/IO/settings data, typed Zod API client with the pagination
  envelope, Vitest + Playwright smoke + live tests, CI workflow (incl. a
  Playwright smoke job).
- **Demo / labelled as such:** the clearly-labelled DEMO fixtures in
  `apps/web/lib/demo-data.ts` are no longer rendered by any page — pages
  show an honest error when the API cannot be reached instead of demo data.
  The landing page is marketing copy, not data.
- **Not implemented yet (honest placeholders):** XLSX IO import (CSV only),
  password reset and account lockout, refresh-token-family reuse detection,
  `FORCE RLS` for the application role (Phase 6 hardening), binary-document
  (PDF/DOCX) text extraction for AI analysis — a binary document returns
  422 `no_extractable_text` instead of being silently skipped.
- **Not configured:** no AI provider credentials are set; `/api/v1/ai/health`
  honestly reports all providers as `not_configured` (with a configured
  local adapter it reports `local: configured`), and provider adapters
  raise `NotConfiguredError` instead of making calls. **Default AI provider
  is Gemini, decided by Md 2026-12-09** (`AI_DEFAULT_PROVIDER=gemini`);
  no key is set, so Gemini is reported `not_configured` until a
  `GOOGLE_API_KEY` is provided. `AI_DEFAULT_MODEL` is empty — an unset
  model falls back to the Gemini adapter's built-in default
  `gemini-3.5-flash-lite` (Phase 5, 2026-12-09: changed from
  `gemini-2.0-flash`, verified 404 "no longer available"); no model version is hardcoded in config. No approved
  AI fallback list is configured yet.
- **Token storage:** access + refresh tokens are stored in httpOnly cookies
  (`bmspro_access` / `bmspro_refresh`) set by the Next.js API proxy
  (`apps/web/app/api/proxy/[...path]/route.ts`); the browser never holds a
  token and nothing is kept in `localStorage` (see `IMPLEMENTATION_STATUS.md`).
  Document storage is the backend's local filesystem — S3 is NOT live.

Tenant scoping: every tenant request is authenticated by the session (the
proxy forwards the cookie-stored access token as a `Bearer` JWT to FastAPI).
The active organisation comes from the token's `org_id` claim (switch via
`POST /api/v1/auth/switch-organisation`); `X-Organisation-Id` is only an
organisation *selection* within an authenticated session, never
authentication — the interim header-as-auth was removed in Phase 1.

## Documentation

- [FINAL_ARCHITECTURE.md](docs/FINAL_ARCHITECTURE.md) — product model, stack, module map
- [DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) — full table definitions, FKs, indexes, RLS
- [API_SPECIFICATION.md](docs/API_SPECIFICATION.md) — all `/api/v1` endpoints and schemas
- [TENANT_SECURITY_DESIGN.md](docs/TENANT_SECURITY_DESIGN.md) — org isolation, RBAC, audit
- [AI_PROVIDER_ARCHITECTURE.md](docs/AI_PROVIDER_ARCHITECTURE.md) — IAiProvider, routing, fallback
- [DEPLOYMENT_ARCHITECTURE.md](docs/DEPLOYMENT_ARCHITECTURE.md) — SaaS + Enterprise Private Cloud
- [IMPLEMENTATION_ROADMAP.md](docs/IMPLEMENTATION_ROADMAP.md) — Phases 0–6, exit criteria, approval gate

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 Jasim Uddin.
