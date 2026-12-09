# BMS Engineering Pro AI

One unified engineering platform for building management systems — SaaS and
Enterprise Private Cloud editions from a single shared codebase.

**Status: Phase 0 complete — architecture and web foundation built and verified
locally. Phase 1 has NOT started and will not start until the Phase 0
architecture is approved. See [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).**

## What it is

BMS Engineering Pro AI supports professional BMS engineering workflows:
project and document management, IO engineering, requirements, SDS/SOO, HLC,
FAT/SFAT, SAT, HVAC templates, BACnet and Modbus offline tools, Siemens and
Desigo workspaces, graphics mapping, alarms, trend analysis, QA/QC and
handover — with a multi-provider AI gateway (OpenAI, Anthropic, Google Gemini,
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

## What is real vs demo (Phase 0 — read this first)

- **Real:** FastAPI app with health endpoints, organisation/project/IO-point
  CRUD scoped by `X-Organisation-Id`, tenant-isolation tests, AI gateway
  interface + provider skeletons, Alembic migration 0001, Next.js pages,
  typed Zod API client, CI workflow.
- **Demo / labelled as such:** all dashboard, project and IO-list data shown
  in the web UI is clearly-labelled DEMO data.
- **Not implemented yet (honest placeholders):** authentication — `/login`
  is UI only and auth routes return `501 Not Implemented`; real JWT auth,
  RBAC enforcement and Postgres RLS land in Phase 1.
- **Not configured:** no AI provider credentials are set; `/api/v1/ai/health`
  honestly reports all providers as `not_configured`, and provider adapters
  raise `NotConfiguredError` instead of making calls.

Interim tenant scoping: until real auth exists (Phase 1), tenant-scoped API
routes require an `X-Organisation-Id` header (UUID). This is documented as
interim in [docs/API_SPECIFICATION.md](docs/API_SPECIFICATION.md) and
[docs/TENANT_SECURITY_DESIGN.md](docs/TENANT_SECURITY_DESIGN.md).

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
