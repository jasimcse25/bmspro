# BMS Engineering Pro AI — Final Architecture

| Field | Value |
|---|---|
| **Date** | 2026-12-09 |
| **Status** | Phase 0 — Architecture (approved baseline; see approval gate in `IMPLEMENTATION_ROADMAP.md`) |
| **Version** | 0.1.0 (Phase 0) |
| **Product** | BMS Engineering Pro AI |
| **Audience** | Engineering, product, security reviewers, future implementers (Phases 1–6) |

> **Reading guide.** This document is the single authoritative statement of the product model, technology stack, and edition model. The six companion documents in this folder elaborate it and must not contradict it:
>
> - `DATABASE_SCHEMA.md` — tables for every entity named here.
> - `API_SPECIFICATION.md` — the `/api/v1/` contract the frontend and the future WinUI 3 desktop client both consume.
> - `TENANT_SECURITY_DESIGN.md` — how tenant isolation, RBAC, and audit are enforced.
> - `AI_PROVIDER_ARCHITECTURE.md` — the AI gateway, `IAiProvider`, adapters, and routing.
> - `DEPLOYMENT_ARCHITECTURE.md` — SaaS and Enterprise Private Cloud topologies, Docker Compose, CI/CD.
> - `IMPLEMENTATION_ROADMAP.md` — Phases 0–6, deliverables, exit criteria, and gates.
>
> Where this document and a companion disagree, this document governs the *what* and the companion governs the *how*; raise the discrepancy at the Phase 0 approval gate rather than silently diverging.

---

## Table of Contents

1. [Product Overview](#1-product-overview)
2. [Product Model: Editions](#2-product-model-editions)
3. [Technology Stack (Pinned Baseline)](#3-technology-stack-pinned-baseline)
4. [System Overview](#4-system-overview)
5. [Monorepo Layout](#5-monorepo-layout)
6. [Modular Monolith — Module Map](#6-modular-monolith--module-map)
7. [Edition Control: Config + Entitlements, No Fork](#7-edition-control-config--entitlements-no-fork)
8. [Data Architecture (Summary)](#8-data-architecture-summary)
9. [API and Contract Strategy](#9-api-and-contract-strategy)
10. [AI Architecture (Summary)](#10-ai-architecture-summary)
11. [Security Architecture (Summary)](#11-security-architecture-summary)
12. [Desktop Compatibility (Future WinUI 3)](#12-desktop-compatibility-future-winui-3)
13. [Edge Connector Roadmap (Future Only)](#13-edge-connector-roadmap-future-only)
14. [Deployment Model (Summary)](#14-deployment-model-summary)
15. [Quality, Testing, and Observability](#15-quality-testing-and-observability)
16. [Non-Goals for Phase 0 / MVP](#16-non-goals-for-phase-0--mvp)
17. [Decisions Log](#17-decisions-log)
18. [Open Questions for the Phase 0 Gate](#18-open-questions-for-the-phase-0-gate)

---

## 1. Product Overview

**BMS Engineering Pro AI** is a web-based engineering platform for Building Management System (BMS) projects. It supports the full engineering lifecycle for HVAC and building-automation work:

- Project and document management for BMS engineering deliverables.
- IO engineering: points lists, controllers, equipment, and systems.
- Requirements capture, control sequences (SDS / SOO), and HLC (high-level commissioning / logic checks — see `DATABASE_SCHEMA.md` for the exact entity definitions).
- Testing and commissioning: FAT / SFAT, SAT, QA/QC, and handover.
- Protocol workspaces: BACnet and Modbus (offline tooling in the MVP), Siemens and Desigo CC (workspaces in later phases — see §16 on what is *not* claimed).
- Graphics, alarm management, and trend analysis.
- AI-assisted engineering: document analysis, requirement extraction and review, and explanation of engineering issues — always as **unverified assistance until a human reviews it** (see `AI_PROVIDER_ARCHITECTURE.md`).

The product is delivered in two editions from **one shared platform and one codebase** (§2, §7). There is no separate Enterprise codebase and no on-premises edition in the MVP.

### 1.1 Users and tenants

- A **tenant** is an **Organisation**. Every tenant record is scoped to `organisation_id`.
- A **User** belongs to one or more organisations via **Memberships** with a **Role** (see `TENANT_SECURITY_DESIGN.md`).
- A **Project** belongs to exactly one organisation. Buildings, systems, equipment, controllers, IO points, documents, requirements, test cases, alarms, graphics, trends, QA/QC issues, and handover records all belong, directly or transitively, to a project and therefore to one organisation.
- **Billing / subscriptions** are per organisation (SaaS) or per deployment (Enterprise Private Cloud).

### 1.2 Design principles

1. **One platform, two editions.** Config + entitlements select behaviour; code is never forked.
2. **Modular monolith, not microservices.** Modules are independently developed and tested but deployed as one backend and one frontend (see §6).
3. **Tenant isolation is server-side.** Never frontend-only filtering. Every query is scoped to `organisation_id`; Postgres Row-Level Security (RLS) is applied where appropriate; isolation is tested (see `TENANT_SECURITY_DESIGN.md`).
4. **Backend owns logic.** Business rules, validation, and AI orchestration live in the backend / domain layer so the web frontend and the future WinUI 3 desktop client share them.
5. **Versioned APIs.** All public APIs live under `/api/v1/` with documented schemas (see `API_SPECIFICATION.md`).
6. **AI is assistive, not authoritative.** No AI-generated control logic is deployed to live equipment. AI output is labelled unverified until human review.
7. **No fake integrations.** Nothing in this architecture claims a native Siemens ABT Site or Desigo CC integration works. None has been verified. Siemens / Desigo work in later phases is workspace and offline-tooling work unless and until a real integration is verified and documented.
8. **Mocks only in labelled demos/tests.** Mock providers, mock data, and demo fixtures are explicitly labelled and never shipped as if they were live integrations.

---

## 2. Product Model: Editions

| Aspect | SaaS (multi-tenant shared cloud) | Enterprise Private Cloud |
|---|---|---|
| **Tenancy** | Many organisations share one application deployment and one Postgres cluster / database, isolated by `organisation_id` + RLS + application scoping | One organisation per deployment: dedicated application instance(s), dedicated Postgres database, dedicated object storage, dedicated AI credentials |
| **Application** | Shared | Dedicated |
| **Database** | Shared Postgres 16 database, tenant-scoped rows | Dedicated Postgres 16 database (per customer deployment) |
| **Object storage** | Shared S3-compatible bucket, tenant-prefixed keys (`org/<organisation_id>/…`) | Dedicated S3-compatible bucket / prefix, customer-owned or customer-dedicated |
| **AI credentials** | Platform-managed provider credentials (per-provider, platform account) | Customer-dedicated AI credentials (customer's own provider keys / account, or a dedicated platform sub-account) |
| **Config** | Platform defaults + per-organisation entitlements | Organisation-specific configuration (retention, backup, AI provider/model allowlist, feature flags, data-residency where the hoster supports it) |
| **Backup / retention** | Platform backup and retention policy | Independent backup and retention policy per deployment |
| **Billing** | Subscription per organisation (see `API_SPECIFICATION.md` § Billing and `DEPLOYMENT_ARCHITECTURE.md`) | Subscription / contract per deployment; billing records still modelled the same way (`subscription_records`) |
| **Codebase** | **Same** | **Same** |
| **API** | **Same `/api/v1/`** | **Same `/api/v1/`** |

### 2.1 What does *not* differ by edition

- Source code, module structure, database schema (same Alembic migrations), API contracts, AI gateway interface (`IAiProvider`), RBAC model, and audit model are identical in both editions.
- Edition differences are expressed only through **configuration** (environment / deployment config) and **entitlements** (per-organisation feature/plan flags stored in the database) — see §7.

### 2.2 On-premises

**On-premises deployment is future only.** It is not part of the MVP, not part of Phases 0–6 scope except as a design consideration (see `IMPLEMENTATION_ROADMAP.md` Phase 6, edge foundations). No on-premises installer, appliance, or deployment topology is specified in Phase 0. Do not promise on-premises delivery dates to customers on the basis of this document.

### 2.3 Subscription and entitlements (summary)

- SaaS organisations have a `subscription_records` row (plan, status, seats, limits, billing period). See `DATABASE_SCHEMA.md`.
- Entitlements gate features (e.g. AI usage limits, number of projects / users, Enterprise-only features such as dedicated AI credentials). Enforcement is server-side, in the backend, never by hiding a button in the frontend alone.
- Enterprise deployments may disable SaaS-only billing flows and enable deployment-specific config; the subscription record still exists so reporting and audit stay uniform.

---

## 3. Technology Stack (Pinned Baseline)

These versions are the **pinned baseline for Phase 0 / Phase 1**. They were selected as a plausible, mutually compatible set as of 2026-12-09; Phase 1 must verify exact resolvable versions in lockfiles (`package-lock.json`, `uv.lock` / `requirements.txt` with hashes, or equivalent) and record any patch-level change in `IMPLEMENTATION_STATUS.md` at the repository root. Do not upgrade a major version without a recorded decision.

### 3.1 Frontend

| Technology | Pinned baseline | Notes |
|---|---|---|
| Next.js | **15** | App Router only. No Pages Router for new code. |
| React | **19** | |
| TypeScript | **5.6+** | `strict: true`. No `any` in new domain code without a documented reason. |
| Tailwind CSS | **3.4** | Utility-first styling; design tokens in `tailwind.config`. |
| shadcn/ui | (latest compatible with React 19 / Tailwind 3.4 at lock time) | Component library built on Radix UI primitives; components vendored under `components/ui`. |
| TanStack Query | **5.x** | Server state, caching, mutations. |
| TanStack Table | **8.x** | Data tables (IO points, requirements, test cases, alarms). |
| Zod | **3.x** | Client-side schema validation; schemas shared in shape (not code) with backend Pydantic models. |
| Vitest | (frontend unit tests) | See §15. |
| Playwright | (E2E tests) | See §15. |

### 3.2 Backend

| Technology | Pinned baseline | Notes |
|---|---|---|
| Python | **3.12+** | |
| FastAPI | **0.115+** | Async where I/O-bound; sync SQLAlchemy sessions managed per request. |
| Pydantic | **2.9+** | v2 only. Request/response schemas; `ConfigDict` / strict types. |
| SQLAlchemy | **2.0** | 2.0-style (`Mapped`, `mapped_column`, `select()`). No 1.x legacy query API in new code. |
| Alembic | **1.13+** | All schema changes via migrations; no manual DDL on shared environments. |
| PostgreSQL | **16** | Single source of truth for relational data. |
| Redis | **7** | Cache, Celery broker / result backend, rate-limit backing store. |
| Celery | **5.4** | Background jobs: document processing, AI jobs, exports, backups, notifications. |
| Uvicorn | (ASGI server) | Behind Nginx / managed reverse proxy. |
| Pytest | (backend tests) | See §15. |

### 3.3 AI

| Technology | Notes |
|---|---|
| Central AI gateway | One backend service (`ai` module) mediating every provider call. No direct provider calls from the frontend or from other modules. See `AI_PROVIDER_ARCHITECTURE.md`. |
| OpenAI adapter | Via the provider's official SDK / HTTP API. |
| Anthropic adapter | Via the provider's official SDK / HTTP API. |
| Google Gemini adapter | Via the provider's official SDK / HTTP API. |
| OpenAI-compatible local adapter | Optional; for a local / self-hosted OpenAI-compatible endpoint. Must implement the same `IAiProvider` interface. |
| Structured output | Provider structured-output / JSON mode where supported, plus Pydantic validation on every structured response. |

### 3.4 Infrastructure and tooling

| Technology | Notes |
|---|---|
| Docker / Docker Compose | Local dev and the reference deployment shape. Images: `postgres:16`, `redis:7`, `api`, `web`, `nginx` (see `DEPLOYMENT_ARCHITECTURE.md`). |
| S3-compatible object storage | Original documents, exports, generated files. Tenant-prefixed keys; hashes for duplicate detection. |
| Nginx / managed reverse proxy | TLS termination, routing to `web` and `api`, static-asset handling. |
| CI/CD | GitHub Actions (lint, typecheck, unit tests, E2E smoke, Docker build, migrations check). See `DEPLOYMENT_ARCHITECTURE.md`. |
| Version control | Git / GitHub. No secrets in the repo. |

### 3.5 Version-plausibility note

The pinned versions above are mutually compatible as a baseline as of 2026-12-09 (Next.js 15 with React 19; FastAPI 0.115+ with Pydantic 2.9+; SQLAlchemy 2.0 with Alembic 1.13+; Postgres 16; Redis 7; Celery 5.4). Phase 1 must confirm the exact combination resolves and locks it; if a pinned version cannot be resolved together, Phase 1 records the minimal patch/minor adjustment and the reason, and updates this document — it does not silently substitute a different major version.

---

## 4. System Overview

```
                          ┌─────────────────────────────┐
                          │  Users (web browser)        │
                          │  Future: WinUI 3 desktop    │
                          └──────────────┬──────────────┘
                                         │ HTTPS
                                         ▼
                    ┌────────────────────────────────────────┐
                    │  Nginx / managed reverse proxy (TLS)   │
                    └──────┬───────────────────────┬─────────┘
                           │                       │
                 ┌─────────▼────────┐    ┌─────────▼────────┐
                 │  Web (Next.js 15)│    │  API (FastAPI)   │
                 │  App Router      │    │  /api/v1/        │
                 │  React 19 / TS   │    │  Modular monolith│
                 └─────────┬────────┘    └──┬───┬───┬───────┘
                           │               │   │   │
              (server calls only)          │   │   └─► Celery workers
                           │               │   │       (Redis 7 broker)
                           └───────────────┘   │
                                       ┌───────▼────────┐
                                       │ PostgreSQL 16  │
                                       │ (RLS, per-org  │
                                       │  scoping)      │
                                       └───────┬────────┘
                                               │
                                       ┌───────▼────────┐
                                       │ S3-compatible  │
                                       │ object storage │
                                       │ (documents,    │
                                       │  exports)      │
                                       └────────────────┘
                                               │
                                       ┌───────▼────────┐
                                       │ AI gateway     │
                                       │ → OpenAI /     │
                                       │   Anthropic /  │
                                       │   Gemini /     │
                                       │   local compat │
                                       └────────────────┘
```

**Request flow (typical):**

1. Browser → Nginx → Next.js (page / RSC) or directly to FastAPI `/api/v1/…`.
2. FastAPI authenticates the request (JWT bearer; interim `X-Organisation-Id` header until real auth lands in Phase 1 — see `API_SPECIFICATION.md` §2), resolves the organisation, and authorises by RBAC.
3. The handler calls the relevant module's service layer; the service queries Postgres with an explicit `organisation_id` filter (and RLS as defence-in-depth).
4. Long-running work (document parsing, AI jobs, exports) is enqueued to Celery via Redis and processed asynchronously; the API returns a job / session id the client polls.
5. Files are stored in S3-compatible storage under tenant-prefixed keys; only metadata and hashes live in Postgres.
6. AI calls go only through the gateway; credentials never reach the frontend.

**What is *not* in this diagram:** no microservices, no separate service per module, no direct browser-to-database or browser-to-AI-provider calls, no inbound connections from the internet to any future Edge Connector (see §13).

---

## 5. Monorepo Layout

One repository, one codebase for both editions. Proposed layout (Phase 1 to confirm exact paths; the shape below is binding, individual file names are not):

```
bmspro/
├── README.md                          # (parent-owned; not in docs/)
├── IMPLEMENTATION_STATUS.md           # (parent-owned; not in docs/)
├── docs/                              # This folder — Phase 0 architecture docs
│   ├── FINAL_ARCHITECTURE.md
│   ├── DATABASE_SCHEMA.md
│   ├── API_SPECIFICATION.md
│   ├── TENANT_SECURITY_DESIGN.md
│   ├── AI_PROVIDER_ARCHITECTURE.md
│   ├── DEPLOYMENT_ARCHITECTURE.md
│   └── IMPLEMENTATION_ROADMAP.md
├── apps/
│   ├── web/                           # Next.js 15 App Router frontend
│   │   ├── app/                       # Routes (App Router)
│   │   ├── components/                # Shared + shadcn/ui (components/ui)
│   │   ├── lib/                       # API client, query client, utils
│   │   ├── package.json
│   │   └── tsconfig.json              # strict
│   └── api/                           # FastAPI backend (Python)
│       ├── app/
│       │   ├── main.py                # FastAPI app factory
│       │   ├── core/                  # config, security, deps, errors, logging
│       │   ├── db/                    # engine, session, base, RLS helpers
│       │   ├── modules/               # One package per module (§6)
│       │   │   ├── identity/
│       │   │   ├── organisations/
│       │   │   ├── projects/
│       │   │   ├── documents/
│       │   │   ├── io_engineering/
│       │   │   ├── requirements/
│       │   │   ├── sds_soo/
│       │   │   ├── hlc/
│       │   │   ├── testing/           # FAT/SFAT, SAT
│       │   │   ├── hvac/
│       │   │   ├── protocols/         # BACnet, Modbus (offline tools)
│       │   │   ├── siemens/           # Siemens workspace (Phase 5)
│       │   │   ├── desigo/            # Desigo CC workspace (Phase 5)
│       │   │   ├── graphics/
│       │   │   ├── alarms/
│       │   │   ├── trends/
│       │   │   ├── qa_qc/
│       │   │   ├── handover/
│       │   │   ├── ai/                # AI gateway + providers + orchestration
│       │   │   ├── billing/
│       │   │   └── reporting/
│       │   ├── schemas/               # Shared Pydantic schemas (if any)
│       │   └── workers/               # Celery app + tasks
│       ├── alembic/                   # Migrations (Alembic 1.13+)
│       │   └── versions/
│       ├── tests/                     # Pytest (unit, integration, isolation)
│       ├── pyproject.toml
│       └── requirements.txt / uv.lock
├── packages/
│   └── shared/                        # Shared types / contracts (OpenAPI-derived
│                                      # or hand-maintained TS types mirroring
│                                      # Pydantic schemas; Zod schemas)
├── docker/
│   ├── Dockerfile.api
│   ├── Dockerfile.web
│   └── nginx.conf
├── docker-compose.yml                 # postgres:16, redis:7, api, web, nginx
├── docker-compose.override.yml        # Local dev overrides (example)
├── .github/workflows/                 # CI/CD (GitHub Actions)
├── scripts/                           # Dev / ops helpers (seed, check, backup)
└── .env.example                       # Placeholder keys only — never real secrets
```

**Rules:**

- The frontend never imports backend Python code and the backend never serves frontend business logic; they communicate only over HTTP `/api/v1/`.
- Shared contracts are the OpenAPI schema generated from FastAPI plus the TypeScript/Zod types derived from it. If a contract changes, the OpenAPI schema is the source of truth.
- Each backend module is a self-contained package with its own `router.py`, `service.py`, `models.py`, `schemas.py`, and `tests/` where practical. Cross-module calls go through the service layer, not by importing another module's ORM models directly for writes (reads via a defined query interface are acceptable where documented).
- No module may bypass tenant scoping (see `TENANT_SECURITY_DESIGN.md`).

---

## 6. Modular Monolith — Module Map

One deployable backend, many modules. Modules are listed in dependency order (lower modules are depended upon by higher ones; a module must not depend on a module above it without a recorded exception).

| # | Module | Owns (entities / behaviour) | Depends on |
|---|---|---|---|
| 1 | **Identity / auth** | Users, sessions, JWT issuance/validation, password handling, membership resolution | — |
| 2 | **Organisations / tenants** | Organisations, memberships, roles, entitlements, tenant context | Identity |
| 3 | **Project management** | Projects, buildings, systems | Organisations, Identity |
| 4 | **Document management** | Documents, document revisions, object-storage keys, hashes, versions | Projects |
| 5 | **IO engineering** | Equipment, controllers, IO points, point lists, validation rules | Projects, Documents |
| 6 | **Requirements** | Requirements (traceability, status, source) | Projects, Documents |
| 7 | **SDS / SOO** | Control sequences (SDS — Sequence Description / SOO — Sequence of Operation), sequence versions | Projects, Requirements, IO |
| 8 | **HLC** | HLC records (high-level checks / logic), linked sequences and points | SDS/SOO, IO |
| 9 | **FAT / SFAT** | Factory acceptance test cases and executions (FAT, site FAT) | Projects, Requirements, IO |
| 10 | **SAT** | Site acceptance test cases and executions | Projects, Requirements, IO |
| 11 | **HVAC** | HVAC systems / equipment profiles, schedules, setpoints (domain data, not live control) | Projects, IO |
| 12 | **BACnet** | BACnet offline tooling: object/point mapping, offline file import/export, validation | IO, Documents |
| 13 | **Modbus** | Modbus offline tooling: register mapping, offline file import/export, validation | IO, Documents |
| 14 | **Siemens** | Siemens workspace (Phase 5): project data organisation, offline artefacts | Projects, IO, Documents |
| 15 | **Desigo CC** | Desigo CC workspace (Phase 5): project data organisation, offline artefacts | Projects, IO, Documents |
| 16 | **Graphics** | Graphics (screens, symbols, bindings to points/equipment) | Projects, IO |
| 17 | **Alarm management** | Alarms (definitions, states, history) | Projects, IO, Equipment |
| 18 | **Trend analysis** | Trends (definitions, series metadata, analysis results; raw series may live in object storage for large exports) | Projects, IO |
| 19 | **QA/QC** | QA/QC issues, checklists, resolutions | Projects, Testing |
| 20 | **Handover** | Handover packages, checklists, sign-off records | Projects, Documents, QA/QC, Testing |
| 21 | **AI** | AI sessions, provider gateway, orchestration, usage/cost records | All (read-only via services) |
| 22 | **Billing** | Subscription records, plans, entitlements, invoices (metadata) | Organisations |
| 23 | **Reporting** | Reports, exports, dashboards (aggregations over other modules) | All (read-only) |
| — | **Audit (cross-cutting)** | Audit records for security-relevant events | All modules emit; owned by core |
| — | **Shared / core** | Config, DB session, auth deps, error envelope, pagination, logging, RLS helpers | — |

**Module rules:**

- Each module exposes its own router under `/api/v1/<module>/…` (see `API_SPECIFICATION.md`).
- Each module's tables carry `organisation_id` (directly or via the project FK — see `DATABASE_SCHEMA.md` for which tables carry it directly and why).
- Testing modules (FAT/SFAT, SAT) share the `test_cases` / `test_executions` tables with a `test_type` discriminator; see `DATABASE_SCHEMA.md`.
- BACnet and Modbus in the MVP are **offline tools** (import/export/validate files). They do not open live network connections to controllers in the MVP. See §13 and §16.
- Siemens and Desigo CC modules exist as workspaces in Phase 5. They do **not** imply a verified native integration.

---

## 7. Edition Control: Config + Entitlements, No Fork

### 7.1 Two control planes

| Plane | Where it lives | Examples | Who changes it |
|---|---|---|---|
| **Deployment config** | Environment variables / deployment config files (per deployment) | `EDITION=saas \| enterprise`, database DSN, S3 bucket/prefix, AI provider + credential reference, backup schedule, retention days, feature flags that are deployment-wide | Operator / DevOps (per deployment) |
| **Entitlements** | Database: `organisations` + `subscription_records` + an entitlements table/JSON (see `DATABASE_SCHEMA.md`) | Plan tier, max projects, max users/seats, AI monthly quota, enabled modules, Enterprise-only features | Billing / admin flow; enforced server-side |

### 7.2 How a request is resolved

1. Deployment config selects the **edition** (`saas` or `enterprise`) and the **infrastructure bindings** (which DB, which bucket, which AI credential source).
2. Auth resolves the **user** and their **membership(s)**.
3. The request's organisation is resolved (JWT claim in production; interim `X-Organisation-Id` header in Phase 0/1 — see `API_SPECIFICATION.md`).
4. The backend loads the organisation's **entitlements** and checks the requested feature/limit **before** doing the work.
5. The response is the same shape in both editions; only availability/limits differ, and a denied feature returns a documented error (see `API_SPECIFICATION.md` § Error envelope, `403` / `entitlement_required`).

### 7.3 Rules

- **No `if edition == …` forks in domain logic** beyond a single, explicit edition/config check at the boundary (config loader, entitlement checker, storage/AI credential resolver). Feature behaviour must not be duplicated per edition.
- **No frontend-only gating.** Hiding a menu item is UX; the backend must still reject an unentitled call.
- Enterprise-specific config (retention, backup, AI allowlist) is read from deployment config, not hard-coded per customer in source.
- Adding a new edition or plan is a config + entitlement change, not a code branch.

---

## 8. Data Architecture (Summary)

Full definitions: `DATABASE_SCHEMA.md`. Summary of the rules that bind every table:

- **Primary keys:** UUID (`uuid_generate_v4()` / `gen_random_uuid()`), never sequential integers exposed as public ids.
- **Tenant scoping:** Every tenant-owned table carries `organisation_id UUID NOT NULL` (directly, or — for a small number of tightly project-owned child tables — via a project FK with a documented join path and a database-level check; see `DATABASE_SCHEMA.md` §1.3 for the exact rule and the exceptions).
- **Audit fields:** `created_at`, `updated_at`, `created_by` (user UUID, nullable for system actions) on every tenant table; `deleted_at` for soft-delete where sensible (see `DATABASE_SCHEMA.md`).
- **Foreign keys:** Real FKs with explicit `ON DELETE` behaviour (`RESTRICT` for referenced master data, `CASCADE` only where the child has no meaning without the parent — documented per table).
- **Constraints and indexes:** Unique constraints where the domain requires them (e.g. one membership per user+organisation, unique document revision per document); indexes on `organisation_id`, `project_id`, and every FK used in list queries.
- **Migrations:** Alembic only; one migration per schema change; migrations are reversible where feasible and are tested in CI.
- **Documents:** Original files live in S3-compatible object storage; Postgres stores metadata, storage key, content hash (SHA-256), size, MIME type, and revision history. Hashes are used for duplicate detection.
- **Audit records:** Append-only; no update/delete API.
- **AI sessions and usage:** Every AI call is recorded (session, provider, model, tokens, cost estimate, status) — see `AI_PROVIDER_ARCHITECTURE.md`.

---

## 9. API and Contract Strategy

Full specification: `API_SPECIFICATION.md`. Binding rules:

- **Base path:** `/api/v1/` for all versioned APIs. `/health` (and `/api/health`) is unversioned liveness.
- **Auth:** JWT bearer token (`Authorization: Bearer <token>`) in production. **Interim:** `X-Organisation-Id` header is documented as an interim mechanism until real auth lands in Phase 1; it must never be treated as authentication on its own in production and must be removed/replaced by the Phase 1 auth implementation.
- **Tenant header:** The organisation is resolved from the authenticated context; the interim header is a stand-in, not a second auth mechanism.
- **Pagination:** `page` / `page_size` (default 20, max 100) or cursor pagination where specified; consistent envelope everywhere.
- **Error envelope:** Single JSON shape (`{ "error": { "code", "message", "details"? } }`) with stable codes.
- **Schemas:** Pydantic v2 request/response models; OpenAPI generated from FastAPI is the contract source of truth.
- **Versioning:** Breaking changes require `/api/v2/`; additive, backwards-compatible changes stay in `/api/v1/` with a changelog entry. The future WinUI 3 client consumes the same versioned API.

---

## 10. AI Architecture (Summary)

Full specification: `AI_PROVIDER_ARCHITECTURE.md`. Summary:

- **One gateway.** All AI calls pass through the backend `ai` module. No other module and no frontend calls a provider directly.
- **Interface:** `IAiProvider` with six methods — `check_health`, `generate_text`, `generate_structured_output`, `analyse_document`, `review_engineering_requirements`, `explain_engineering_issue` — each with a defined signature (see `AI_PROVIDER_ARCHITECTURE.md` §2).
- **Adapters:** OpenAI, Anthropic, Google Gemini, and an optional OpenAI-compatible local adapter. Each adapter implements `IAiProvider`.
- **Orchestration:** Task-based routing (task type → provider/model), provider config, model selection, structured-output validation (Pydantic), retry/timeout, usage/cost tracking, health checks, cancellation, and error reporting.
- **Fallback:** An approved fallback (a second configured provider/model) may be used only when the primary fails and the fallback is explicitly approved for that task; fallback use is logged.
- **Credentials:** Provider credentials live in environment variables or a secret store, resolved server-side per deployment (Enterprise: dedicated credentials). They are **never** exposed to the frontend and never logged.
- **Privacy gate:** Confidential files are **never** sent to an external provider without authorisation (per-organisation consent / explicit user confirmation for that document or task). The gate is enforced in the gateway before any provider call.
- **Human review:** Every AI output is **unverified engineering assistance until reviewed** by a qualified human. The UI and API label AI output accordingly; no AI output is treated as an approved engineering deliverable without review.

---

## 11. Security Architecture (Summary)

Full specification: `TENANT_SECURITY_DESIGN.md`. Binding rules:

- **Server-side auth and authorisation on every request.** JWT validation, organisation resolution, RBAC check.
- **RBAC roles** (minimum): `owner`, `admin`, `engineer`, `qa`, `viewer` (plus `billing_admin` where billing is separated — see `TENANT_SECURITY_DESIGN.md` §3). Roles are per-membership (per organisation), not global.
- **Tenant scoping:** Every query filters by `organisation_id`; Postgres RLS policies enforce it at the database layer where appropriate; storage keys are tenant-prefixed.
- **Never frontend-only filtering.** The frontend may filter for display; it must never be the isolation mechanism.
- **Secure sessions:** HttpOnly, Secure, SameSite cookies for web sessions where cookies are used; short-lived access tokens; refresh/rotation per Phase 1 auth design.
- **Audit logging:** Authentication events, membership/role changes, document access, AI calls, exports, deletions, and entitlement changes are audited (append-only `audit_records`).
- **Isolation tests:** Automated tests that prove User A in Org A cannot read, list, update, or delete Org B's records via any API (see `TENANT_SECURITY_DESIGN.md` §9 and `IMPLEMENTATION_ROADMAP.md` Phase 1 exit criteria).
- **Enterprise:** Separate database, separate storage, separate AI credentials, independent backup/retention — isolation by deployment, in addition to the same application-level controls.

---

## 12. Desktop Compatibility (Future WinUI 3)

A future WinUI 3 desktop client is a **design constraint**, not a Phase 0 deliverable.

- The desktop client will consume **the same backend API** (`/api/v1/`) as the web frontend. It will not have its own backend or its own business-logic copy.
- Therefore **all business logic lives in the backend / domain layer** (FastAPI services + domain modules), never only in Next.js (no logic in React Server Components / API routes that the desktop would need to reimplement).
- **API contracts are stable and documented** (OpenAPI + `API_SPECIFICATION.md`); the desktop client is built against documented schemas, not against web-UI behaviour.
- **Auth for desktop** will use the same JWT bearer mechanism (device authorisation / token flow to be specified when the desktop phase is planned; not specified here).
- **Offline behaviour** for the desktop (if any) is out of scope for Phase 0 and must be designed as a separate phase; the MVP assumes the desktop, like the web, is online against the backend API.
- No WinUI 3 code is written in Phases 0–6 unless a later roadmap revision adds it.

---

## 13. Edge Connector Roadmap (Future Only)

The **Edge Connector** is a **roadmap item only**. It is not implemented in the MVP and not in Phases 0–6 except for foundations in Phase 6 (see `IMPLEMENTATION_ROADMAP.md`).

Intended shape (for design purposes only — not a specification to build against yet):

- A future **Windows service** installed on a customer site network.
- **Outbound-only TLS** to the BMS Engineering Pro AI backend (the connector initiates; **no inbound port** is opened on the customer network).
- **Read-only by default** (collection of point/trend/alarm data for analysis); any write/control capability would require a separate, explicit design and approval.
- **Allowlists** (which hosts/points/protocols are in scope) configured per deployment.
- **Audit** of every collection / connection event.

**Explicitly out of scope for the MVP:** live network operations against BACnet/Modbus/Siemens/Desigo equipment, device discovery on a live network, and any control/write path. BACnet/Modbus work in Phase 4 is **offline tooling** (file import/export, mapping, validation). Do not present the Edge Connector as available, and do not build live network operations as part of the MVP.

---

## 14. Deployment Model (Summary)

Full specification: `DEPLOYMENT_ARCHITECTURE.md`. Summary:

- **SaaS:** Shared deployment — one `api` service (scaled horizontally as needed), one `web` service, shared Postgres 16, shared Redis 7, shared S3-compatible bucket (tenant-prefixed), Nginx / managed reverse proxy, Celery workers.
- **Enterprise Private Cloud:** Same images, separate deployment per customer — dedicated `api`/`web`, dedicated Postgres 16, dedicated Redis, dedicated S3 bucket/prefix, dedicated AI credentials, independent backup/retention.
- **Reference local topology (Docker Compose):** `postgres:16`, `redis:7`, `api`, `web`, `nginx` (plus a `worker` service for Celery).
- **CI/CD:** GitHub Actions — lint, typecheck, tests, Docker build, migration check, deploy to the target environment.
- **Environments:** `dev` (local Compose), `staging`, `production` (SaaS); Enterprise deployments are per-customer production-equivalent environments.

---

## 15. Quality, Testing, and Observability

| Area | Standard |
|---|---|
| Backend unit tests | Pytest; service/domain logic tested without HTTP where possible. |
| Backend integration tests | Pytest + test Postgres (and Redis where needed); migrations applied before tests. |
| Tenant-isolation tests | Dedicated suite (see `TENANT_SECURITY_DESIGN.md` §9); a Phase 1 exit criterion. |
| Frontend unit tests | Vitest; components and utilities. |
| E2E tests | Playwright; critical flows (login, create project, upload document, list IO points) on staging-like Compose. |
| Type safety | `tsc --noEmit` (strict) and `mypy` / `pyright` (backend, per Phase 1 tooling decision) in CI. |
| Lint/format | ESLint + Prettier (web); Ruff (api). |
| API contract tests | OpenAPI schema snapshot / contract tests so frontend and (future) desktop clients detect breaking changes. |
| Logging | Structured JSON logs; request id propagated; no secrets / tokens / provider keys in logs. |
| Metrics / health | `/health` (liveness) and `/api/v1/health` (readiness incl. DB/Redis); provider health via the AI gateway `check_health`. |
| Audit | Append-only audit records (see §11). |

---

## 16. Non-Goals for Phase 0 / MVP

The following are **explicitly not** part of Phase 0 or the MVP. Listing them here prevents scope creep and false claims:

1. **Microservices.** The backend is a modular monolith. No service extraction is planned in Phases 0–6.
2. **On-premises deployment.** Future only (§2.2).
3. **Live network operations.** No live BACnet/Modbus/Siemens/Desigo network access, discovery, or control in the MVP. Offline file tooling only (Phase 4).
4. **Native Siemens ABT Site / Desigo CC integration.** None verified; none claimed. Siemens/Desigo work is workspace + offline artefacts (Phase 5).
5. **Edge Connector implementation.** Roadmap only (§13).
6. **WinUI 3 desktop client.** Design constraint only (§12); no desktop code in Phases 0–6.
7. **Deploying AI-generated control logic to live equipment.** Prohibited. AI output is unverified assistance until human-reviewed, and never a live control deployment path.
8. **Real-time live telemetry ingestion at scale.** Trend *analysis* (definitions, metadata, imported series, exports) is in scope; a live streaming telemetry pipeline is not an MVP deliverable.
9. **Payment processing implementation.** Billing models subscription records and entitlements; the payment provider integration is specified in Phase 6 and must not be assumed to exist before then.
10. **Multi-region / active-active HA.** Single-region deployment per environment in the MVP; scaling is horizontal for stateless `api`/`web` and vertical / managed-service scaling for Postgres/Redis (see `DEPLOYMENT_ARCHITECTURE.md`).
11. **Re-uploaded copyrighted clips / content.** Out of scope for this product entirely; document handling follows the product's own content rules and the privacy/authorisation gate (§10).

---

## 17. Decisions Log

| # | Decision | Rationale | Date |
|---|---|---|---|
| D-01 | Modular monolith, not microservices | Team size and MVP speed; module boundaries preserved for a future split if ever needed | 2026-12-09 |
| D-02 | One codebase, two editions via config + entitlements | Avoids fork drift; Enterprise isolation is by deployment, not by code | 2026-12-09 |
| D-03 | Next.js 15 App Router + React 19 + TS strict | Pinned baseline; App Router is the current Next.js model | 2026-12-09 |
| D-04 | FastAPI + Pydantic v2 + SQLAlchemy 2.0 + Alembic | Async-capable, typed, migration-managed Python backend | 2026-12-09 |
| D-05 | Postgres 16 as the only relational store | RLS, JSONB where needed, proven operational model | 2026-12-09 |
| D-06 | Redis 7 + Celery 5.4 for background work | Document/AI/export jobs must not block requests | 2026-12-09 |
| D-07 | Central AI gateway, `IAiProvider`, no direct provider calls | Credential safety, routing, cost tracking, privacy gate in one place | 2026-12-09 |
| D-08 | Tenant isolation server-side + RLS + isolation tests | Frontend-only filtering is not isolation | 2026-12-09 |
| D-09 | `/api/v1/` versioned API shared by web + future desktop | One contract, two clients, no logic duplication | 2026-12-09 |
| D-10 | BACnet/Modbus offline tooling in MVP; no live network ops | Safety, scope, and no verified live integration to build on | 2026-12-09 |
| D-11 | No verified Siemens ABT Site / Desigo CC integration is claimed | No such integration has been verified | 2026-12-09 |
| D-12 | AI output is unverified assistance until human review | Engineering safety; no AI control logic to live equipment | 2026-12-09 |

---

## 18. Open Questions for the Phase 0 Gate

These must be answered (or explicitly deferred with an owner and date) at the Phase 0 approval gate before Phase 1 starts (see `IMPLEMENTATION_ROADMAP.md`):

1. **Auth provider:** Build JWT auth in-house in Phase 1, or adopt an identity provider? (Affects `identity` module design; does not change the API auth shape — JWT bearer either way.)
2. **S3 provider for SaaS:** Which S3-compatible host is the SaaS default (managed cloud vs. self-hosted MinIO-compatible)? Affects `DEPLOYMENT_ARCHITECTURE.md` hosting notes, not the schema.
3. **AI default provider/model per task:** Which provider is the default for each AI task type at launch, and what is the approved fallback list? (To be fixed in Phase 3; Phase 0 only requires that routing be configurable.)
4. **HLC definition:** Confirm the exact expansion/meaning of "HLC" in the customer's engineering vocabulary and that the `hlc_records` entity in `DATABASE_SCHEMA.md` matches it.
5. **Billing provider:** Which payment/billing provider is used in Phase 6? (No payment code before Phase 6.)
6. **Enterprise data residency:** Which regions/hosters are offered for Enterprise Private Cloud at launch?

---

*End of FINAL_ARCHITECTURE.md — Phase 0, 2026-12-09.*
