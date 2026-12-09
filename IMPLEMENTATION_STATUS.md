# IMPLEMENTATION_STATUS.md — BMS Engineering Pro AI

**Last updated:** 2026-12-09
**Current phase:** Phase 1 — COMPLETE (with the carry-over exceptions listed below)
**Phase 2:** NOT STARTED.

## Phase 0 gate — APPROVED by Md on 2026-12-09

The Phase 0 approval gate in `docs/IMPLEMENTATION_ROADMAP.md` §1 was passed
and Md approved starting Phase 1 on 2026-12-09 (per the parent handoff for
this phase of work). Gate decision recorded and implemented in Phase 1:
**Q1 — auth provider: in-house JWT** (no identity provider), implemented
with bcrypt passwords, 15-minute access tokens and rotating refresh tokens
(see `docs/TENANT_SECURITY_DESIGN.md` §5.3). The other gate open questions
in `FINAL_ARCHITECTURE.md` §18 (S3 provider, AI default provider/model and
fallback list, exact meaning of "HLC", billing provider, Enterprise
data-residency regions/hosters) remain open/deferred as recorded there —
no answers to those questions are claimed in this document.

## Phase 0 — complete

### Documentation (all in `docs/`, 3,823 lines / 35,393 words total)

| Document | Lines | Contents |
|---|---|---|
| FINAL_ARCHITECTURE.md | 549 | Product model (SaaS + Enterprise Private Cloud, one codebase), pinned stack, monorepo layout, 23-module modular-monolith map, edition control, WinUI 3 compatibility, Edge Connector roadmap, non-goals, decisions log, 6 open questions for the gate |
| DATABASE_SCHEMA.md | 914 | Full definitions for all entities (organisations, users, memberships, roles as `membership_role` enum — see note below, projects, buildings, systems, equipment, controllers, IO points, documents/revisions, requirements, control sequences, HLC, test cases/executions, HVAC, BACnet/Modbus mappings, Siemens/Desigo items, graphics, alarms, trends, QA/QC, handover, AI sessions/usage, subscriptions, audit); columns, types, PK/FK, constraints, indexes, RLS notes |
| API_SPECIFICATION.md | 763 | All `/api/v1` endpoints, request/response schemas, error envelope, pagination, JWT auth contract (Phase 1) + interim `X-Organisation-Id` header documented as dev-only, per-endpoint roles, versioning |
| TENANT_SECURITY_DESIGN.md | 382 | Threat model, server-side isolation, RBAC matrix (owner/admin/engineer/qa/viewer/billing_admin), RLS design, sessions, storage isolation, append-only audit, 18-case tenant-isolation test plan (T-01–T-18) |
| AI_PROVIDER_ARCHITECTURE.md | 450 | `IAiProvider` (all 6 methods with Python signatures), 4 adapters, orchestration/routing, credential handling, privacy/authorisation gate (422, no provider call without authorisation), structured-output validation, retry/timeout/cancellation, approved-fallback-only rules, usage/cost tracking |
| DEPLOYMENT_ARCHITECTURE.md | 433 | SaaS + Enterprise Private Cloud topologies, Docker Compose reference, env-var tables, S3-compatible storage layout, TLS, backup/retention, CI/CD, hosting options, scaling, observability, DR |
| IMPLEMENTATION_ROADMAP.md | 332 | Phases 0–6 with scope, deliverables and exit criteria per phase, plus the explicit Phase 0 approval gate that must pass before Phase 1 |

**Deliberate clarification recorded in the docs:** "Roles" as an entity is
realised in v1 as the `membership_role` enum on `memberships` (no separate
`roles` table). "HLC" is flagged as an open question for the Phase 0 gate —
its table is defined as a high-level check/logic record, to be confirmed
before Phase 3.

### Web foundation (Phase 1 skeleton only — Phases 2–6 modules NOT started)

**Frontend — `apps/web`** (Next.js 15.5.29, React 19.3.1, TypeScript 5.9.3,
Tailwind 3.4.19, TanStack Query 5.108.7, TanStack Table 8.21.3, Zod 3.25.76,
Vitest 3.2.7; Node 24.22.1, npm 10.9.4):
- Pages: `/` (landing), `/login` (UI only, labelled "Demo UI — authentication
  not implemented yet"), `/dashboard`, `/projects`, `/projects/[id]` (IO table
  via TanStack Table), `/documents`, `/io-list`, `/ai` (all providers "Not
  configured", no fake calls), `/settings`.
- `lib/api.ts` typed Zod API client; `lib/demo-data.ts` clearly-labelled DEMO
  data; `components/ui/` button/card/input/table/badge; sidebar + demo banner.
- `Dockerfile` (multi-stage, Next.js `standalone` output).

**Backend — `apps/api`** (FastAPI 0.115.6, Pydantic 2.10.4, SQLAlchemy 2.0.36,
Alembic 1.14.0, Celery 5.4.0, Redis 5.2.1, Python 3.12.3):
- `GET /health`, `GET /api/v1/health`, organisation/project/IO-point CRUD
  scoped by `X-Organisation-Id` (missing/invalid header → 400; cross-org
  access → 404/empty), auth routes → 501 ("Authentication not implemented
  yet — Phase 1"), `GET /api/v1/ai/health` reporting all providers
  `not_configured`.
- AI gateway: `IAiProvider` ABC (all 6 methods) + OpenAI/Anthropic/Gemini/
  local adapter skeletons raising `NotConfiguredError` before any HTTP call.
- Alembic migration `0001` creates organisations, users, memberships,
  projects, io_points (UUID PKs, FKs, `organisation_id` indexes).
- 11 pytest tests incl. tenant isolation and AI no-credential behaviour.

**Repo infra:** `docker-compose.yml` (postgres:16, redis:7, api, web, nginx),
`nginx.conf`, `.env.example` (no real secrets), `.gitignore`, MIT `LICENSE`,
`.github/workflows/ci.yml` (frontend typecheck/lint/test/build; backend pytest
+ SQLite migration check).

## Verification — exact commands and results (2026-12-09, this VM)

All commands were run locally and passed. Nothing was faked.

### Backend (`apps/api`, Python 3.12.3)

| Command | Result |
|---|---|
| `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt` | PASS — installed versions match pins exactly |
| `.venv/bin/python -c "from app.main import app"` | PASS — 27 routes |
| `DATABASE_URL=sqlite:// .venv/bin/python -m pytest -q` | PASS — **11 passed** (1 benign anyio/pytest-asyncio deprecation warning) |
| `DATABASE_URL=sqlite:////tmp/bmspro-mig.db .venv/bin/alembic upgrade head` | PASS — revision `0001` applied; tables `alembic_version, io_points, memberships, organisations, projects, users` confirmed |
| Live uvicorn smoke (port 8123, SQLite): `GET /health`, `GET /api/v1/health`, `GET /api/v1/ai/health` → `no_providers_configured`, `POST /api/v1/organisations` → 201 (`slug: "smoke-org"`), project create/list under `X-Organisation-Id`, `GET /api/v1/projects` without header → 400, `POST /api/v1/auth/login` → 501 | PASS |

Two real bugs found and fixed during verification: (1) org slug validator
used `mode="before"` so `name` was unavailable → slug NULL → 500 on create;
fixed with a `mode="after"` model validator. (2) `ci.yml` had invalid YAML
(plain scalar containing `: `); fixed by single-quoting the `run:` value and
replacing the fragile inline migration check with a heredoc.

### Frontend (`apps/web`, re-run by the parent agent after the `standalone` edit)

| Command | Result |
|---|---|
| `npm install` | PASS — 444 packages |
| `npx tsc --noEmit` | PASS — no errors |
| `npm run lint` | PASS — "No ESLint warnings or errors" (`next lint` prints a deprecation notice for Next 16, but passes) |
| `npm test` | PASS — 3 files, **17/17 tests** |
| `npm run build` | PASS — 11 routes generated |
| `npm start` smoke (:3000): `/`, `/login`, `/dashboard`, `/projects`, `/projects/demo-proj-1`, `/io-list`, `/documents`, `/ai`, `/settings` | PASS — all 200, rendered HTML contains "Riverside Office — HVAC Controls", "Demo UI — authentication not implemented yet", "Not configured" |

One build bug found and fixed: Next 15 `params` is a `Promise`, so
`app/projects/[id]/page.tsx` was changed to `use(params)`.

### Config validation

| Check | Result |
|---|---|
| PyYAML parse of `docker-compose.yml` + `ci.yml` | PASS |

## What was NOT verified locally — needs CI / a Docker host

- **No Docker and no PostgreSQL/psql exist in this VM** (`docker: command
  not found`). `docker-compose.yml` is syntactically valid YAML but was
  **never executed**; the Dockerfiles exist (`apps/api/Dockerfile`,
  `apps/web/Dockerfile`) but the images were never built. **Postgres
  verification must happen in CI / on a Docker host.**
- Migrations were verified **only against SQLite** (syntax + table creation).
  Postgres-specific behaviour (UUID handling, RLS) is untested so far.
- CI itself was not run (no GitHub remote in this VM).
- No AI provider was called (by design — no keys configured); provider
  `generate_*` paths beyond the `NotConfiguredError` guard are untested
  against live APIs.
- Playwright is not yet set up (Phase 1).

## Published to GitHub — 2026-12-09

- **Repo:** https://github.com/jasimcse25/bmspro (`main`)
- **Phase 0 snapshot commit:** `815dffa21c60c85cbbd0670bc4443bb47825a2ea`
  ("Phase 0: architecture docs + verified web foundation"), 98 files.
  Head after cleanup of write-test files: `7533dc9536bc4007652f8d53f572105fae24fdbc`.
  Verified on GitHub: all 7 docs in `docs/`, `apps/web`, `apps/api`,
  `docker-compose.yml`, `README.md` present; no test files remain.
- **One file could NOT be pushed via the GitHub API:** `.github/workflows/ci.yml`.
  GitHub returns 403 for workflow files via the API without workflow scope
  (verified: the same file fails via both push_files and
  create_or_update_file, while all other files push fine). Add it from the
  local copy via the GitHub web UI (Add file → Create new file →
  `.github/workflows/ci.yml`, paste the local content) — then CI will run.
  Until then, CI has not run.
- **First Docker Compose run is unverified** — run `docker compose up
  --build` on a Docker host and confirm db/api/web/nginx all become healthy.
- **Phase 0 gate open questions** (see `docs/FINAL_ARCHITECTURE.md` § open
  questions and `docs/IMPLEMENTATION_ROADMAP.md` gate): confirm the HLC
  definition before Phase 3; confirm the `membership_role` enum vs separate
  roles table; confirm hosting choice for SaaS.
- **What Md needs to do:** (1) add `.github/workflows/ci.yml` via the GitHub
  web UI (1 minute, see above) if he wants CI; (2) review this Phase 0 report
  and approve (or request changes) before Phase 1 starts. No credentials,
  API keys, or accounts are needed from Md at this stage.

## Phase 1 — COMPLETE (with carry-over exceptions, see below)

Phase 1 scope: `docs/IMPLEMENTATION_ROADMAP.md` §3 (monorepo, real JWT auth,
organisations/memberships/RBAC, tenant isolation incl. RLS, core plumbing,
Alembic migration 0002, Docker Compose, CI).

### What was built in Phase 1

**Backend — `apps/api`** (FastAPI 0.115.6, Python 3.12.3; version `0.2.0`,
Alembic head `0002`):
- Real JWT auth (`app/api/v1/auth.py`, `app/core/security.py`,
  `app/core/tokens.py`): `POST /auth/register` (201; optional
  `organisation_name` creates the org + owner membership; registering with
  an invited email accepts pending invitations), `/auth/login` (identical
  401 for unknown email / wrong password), `/auth/logout` (revokes the
  given refresh token, or all of them), `/auth/me`, `/auth/refresh`
  (rotation — the presented token is revoked, a fresh pair is issued),
  `/auth/switch-organisation` (fresh token pair scoped to the new org,
  all prior refresh tokens revoked; 403 for non-members). Passwords:
  bcrypt (bcrypt 4.1.3, pinned — Argon2id was the Phase 0 preference;
  recorded in `DATABASE_SCHEMA.md` §3.1 and `app/core/security.py`).
  Access tokens: 15 min, HS256, claims `sub`, `org_id`, `type`, `iat`,
  `exp`, `jti`. Refresh tokens: rotating, single-use, stored only as
  SHA-256 hashes. Error envelope implemented (`app/core/errors.py`):
  every error is `{"error": {"code", "message", "details"?}}` and FastAPI
  request-validation 422 is remapped to `400 validation_error`.
- Organisations + memberships (`app/api/v1/organisations.py`, 299 lines):
  create/list/get/update/soft-delete org; membership list/invite/get/
  role-change/remove; last-owner protection (409 on demote/remove of the
  last owner); invitations recorded only — **no email is sent in Phase 1**
  (`email_sent: false`); `GET /organisations/{id}/invitations`
  (owner/admin). Roles: `owner`, `admin`, `engineer`, `qa`, `viewer`,
  `billing_admin` (per-membership, re-read from the DB per request, never
  trusted from token claims).
- Tenant resolution (`resolve_tenant`): active org from the token's
  `org_id` claim, or an explicit `X-Organisation-Id` selection header
  validated against memberships (403 for non-members, 400 for a non-UUID),
  else the first membership. Every tenant query filters by
  `organisation_id`; cross-org item ids return 404; unauthenticated
  requests return 401. **The interim header-as-auth is removed** — there
  is no interim mode (`AUTH_MODE=jwt` only, `app/core/config.py`).
- RLS (`app/core/security.py::set_tenant_context`): sets
  `app.current_organisation_id` / `app.current_user_id` per transaction
  via `SET LOCAL` (no-op on SQLite); migration 0002 enables RLS + one
  policy per table on `organisations`, `users`, `memberships`, `projects`,
  `io_points`, `refresh_tokens`, `invitations`, `audit_records`.
- Projects (`app/api/v1/projects.py`) and IO points
  (`app/api/v1/io_points.py`): JWT + `resolve_tenant` /
  `require_roles`; create/update owner/admin/engineer, delete
  owner/admin, read any member; soft-delete; cross-org 404.
- Alembic migration `0002_phase1_auth_rls.py` (301 lines, linear
  `0001` → `0002`, reversible `downgrade()`): new tables
  `refresh_tokens`, `invitations`, `audit_records`; `users.status` /
  `last_login_at` / `deleted_at`; membership invite fields; org
  `ai_consent_external_providers` / `data_retention_days`; RLS SQL
  (Postgres only, skipped on SQLite). Audit writes on register/login/
  logout, org/member/role/project create/update/delete.

**Frontend — `apps/web`** (Next.js 15.5.29, React 19, TS strict, TanStack
Query 5, Zod 3; Playwright 1.55.0):
- Real login page (`app/login/page.tsx`): sign-in + registration forms
  calling the live auth endpoints, real error messages (including the
  honest "Could not reach the API" state), redirect to `/dashboard` on
  success. The "Demo UI — authentication not implemented yet" copy is gone.
- Auth context (`lib/auth.tsx` + `lib/tokens.ts`): current user from
  `GET /api/v1/auth/me`, login/register/logout/switch-organisation,
  active organisation + per-org role; `useRequireAuth()` redirects
  unauthenticated users to `/login` on `/dashboard`, `/projects`,
  `/documents`, `/io-list`, `/ai`, `/settings`.
- Organisation switcher in the sidebar (`components/sidebar.tsx`) calling
  the switch endpoint and refetching; TopNav shows the signed-in user and
  a working sign-out.
- `lib/api.ts`: typed Zod client extended with auth/org/membership/
  project/IO calls, Bearer token on every protected call, one
  refresh-token rotation retry on 401, `X-Organisation-Id` only as a
  selection header. **The Phase 0 `IoPointSchema` was wrong** (it required
  `protocol`/`address`, which the backend never returns) and is fixed to
  the backend shape (`tag`, `signal_type`, `engineering_unit`/`unit`).
- Projects list/detail, IO list, dashboard: live data from the API when
  signed in; clearly-labelled demo data ONLY as a fallback when the API
  is unreachable. Project creation form (owner/admin/engineer) on
  `/projects`. Settings: live organisation settings (name, AI external
  consent, retention) + member list, invites, role changes, member
  removal from the real API. Documents page: still demo data — the
  documents API is Phase 2, and the page says so.
- Tests: Vitest 4 files / 25 tests (auth token storage + Bearer/selection
  headers + login 401 detail, protected-route guard rule, API schemas
  incl. the corrected IO point shape). Playwright: `playwright.config.ts`
  + `e2e/smoke.spec.ts` (5 tests, no backend) + `e2e/auth.spec.ts` (live
  register → dashboard → create project → sign out, gated on
  `E2E_LIVE_API=1`). `npm run test:e2e` / `test:e2e:live` scripts added.

**Docs / CI (this phase):**
- `docs/API_SPECIFICATION.md` (§§2.2–2.3, §3, §6, §8.2, §33): auth now
  implemented, interim header removed, switch endpoint documented, list
  envelope deviation recorded, invitations "no email sent", rate limits
  not implemented.
- `docs/DATABASE_SCHEMA.md` (§3.1, §15.1): bcrypt decision, migration
  0002 tables/columns/RLS tables, `FORCE RLS` decision.
- `docs/TENANT_SECURITY_DESIGN.md` (§§4.2, 5.3, 13): `FORCE RLS` not
  enabled + reason, all Phase 1 auth decisions, localStorage deviation.
- `README.md` + `apps/web/README.md`: Phase 1 status, real-vs-demo
  rewritten, token-storage limitation stated.
- `.github/workflows/ci.yml`: new `e2e` job (Playwright smoke, no
  backend). The file still cannot be pushed via the GitHub API (403 for
  workflow files) — it must be added via the GitHub web UI, as in Phase 0.
- `.gitignore`: `test-results/`, `playwright-report/`.

### Exit criteria — `docs/IMPLEMENTATION_ROADMAP.md` §3

| Criterion | Result |
|---|---|
| `docker compose up` brings up a healthy stack; `/health` and `/api/v1/health` return `200` | **NOT MET — no Docker in this VM** (`docker: command not found`). `docker-compose.yml` is syntactically valid YAML (Phase 0) and was not changed in Phase 1. First Compose run still needs a Docker host. The health endpoints themselves return 200 in the uvicorn smoke below. |
| A user can register, log in (JWT), create an organisation, invite a member, and change a role — via the API and the web UI | **MET (API fully; web UI in full except invite E2E).** API: pytest (`test_auth.py`, `test_organisations.py`) + live smoke below. Web UI: Playwright live flow registers, lands on the dashboard as owner and creates a project; settings page implements invite + role change against the live API (invite/role-change UI paths are not covered by a Playwright test — API-tested only). |
| Unauthenticated requests to tenant endpoints return `401` | **MET** — pytest + live smoke (list + item GET both 401). |
| The full isolation suite is green in CI (including RLS tests T-11/T-12) | **PARTIAL.** HTTP isolation tests are green locally (38 backend tests, SQLite). RLS *execution* (T-11/T-12) is **not verified** — the RLS tests assert migration linearity/SQL text + SQLite apply only; no Postgres exists in this VM. CI itself has not run (no GitHub remote in this VM; `ci.yml` cannot be pushed via API). |
| Interim header is disabled outside dev (evidenced by a test + config check) | **MET by removal** — there is no interim mode; unauthenticated + header-only requests are 401 (`test_me_without_token_is_401`, live smoke). |
| No secret is in the repo; lockfiles are committed | **MET** — secret grep below; `apps/web/package-lock.json` updated (Playwright 1.55.0); backend pins unchanged in `requirements.txt`. |
| `DATABASE_SCHEMA.md` and `API_SPECIFICATION.md` are updated for any Phase 1 deviation, with the reason recorded | **MET** — see Docs/CI above. |

### Known deviations / gaps (recorded, not hidden)

1. **List endpoints return bare JSON arrays, not the §3 pagination
   envelope** (`{items, page, page_size, total_items, total_pages}`).
   Frontend Zod schemas validate arrays. Moving to the envelope is a
   breaking change for the Phase 1 frontend — deferred, with a client
   update, not silently.
2. **Tokens in `localStorage`, not httpOnly cookies** — contradicts
   `TENANT_SECURITY_DESIGN.md` §5.2 ("No token material in
   `localStorage`"). Phase 1 stores `bmspro.access_token` /
   `bmspro.refresh_token` in localStorage because the frontend talks
   directly to FastAPI with no Next.js API proxy. Compensating controls:
   15-minute access tokens, rotating single-use refresh tokens, revocation
   on logout/switch. Fix (httpOnly-cookie proxy via Next.js route
   handlers) is Phase 2 hardening. The frontend redirect guard is
   client-side only; the security boundary is the backend's 401.
3. **`FORCE ROW LEVEL SECURITY` is NOT enabled** for the application role
   (migration 0002 header; `DATABASE_SCHEMA.md` §15.1). The app role is
   the table owner in the current deployment model; the application-role
   split + `FORCE RLS` is a Phase 6 hardening item. Application-level
   `organisation_id` filtering is the enforced isolation in Phase 1.
4. **No rate limiting on auth endpoints** (roadmap Phase 2 item); no
   account lockout/throttling; no password reset (no email sending);
   refresh-token-family reuse detection not implemented (Phase 6).
5. **RLS execution unverified** (see exit criteria); **Docker Compose run
   unverified**; **CI run unverified**; **Playwright live flow verified
   locally only** (see below).

## Verification — exact commands and results (2026-12-09, this VM)

All commands were run locally and passed except where a criterion above
says otherwise. Nothing was faked. Nothing was pushed to GitHub.

### Backend (`apps/api`, Python 3.12.3)

| Command | Result |
|---|---|
| `.venv/bin/pip install -r requirements.txt` | PASS — pins unchanged, install clean |
| `DATABASE_URL=sqlite:// .venv/bin/python -m pytest -q` | PASS — **38 passed** in ~22s (1 benign anyio/pytest-asyncio deprecation warning). Breakdown: `test_ai_gateway` 3, `test_auth` 12, `test_health` 4, `test_organisations` 9, `test_projects` 6, `test_rls` 4 (was 11 total in Phase 0) |
| `DATABASE_URL=sqlite:////tmp/bmspro-p1.db .venv/bin/alembic upgrade head` | PASS — `0001` → `0002` applied |
| `DATABASE_URL=sqlite:////tmp/bmspro-p1.db .venv/bin/alembic downgrade -1` then `upgrade head` | PASS — downgrade `0002` → `0001` and re-upgrade clean |
| Live uvicorn smoke (port 8123, fresh SQLite `/tmp/bmspro-live.db`, `SECRET_KEY=test-secret-key-do-not-use-in-production`): `GET /health` → 200, `GET /api/v1/health` → 200, register (201, org "Acme BMS", active org set), login (200), `GET /auth/me` (200, role `owner`), create project (201 "Riverside Office"), list projects (200, count 1), second user/org registered, cross-org `GET /projects/{id}` → **404** `not_found`, unauthenticated list + item GET → **401** `unauthenticated`, switch to a non-member org → **403** `forbidden` | PASS — all as expected |

### Frontend (`apps/web`, Node 24.22.1, npm 10.9.4)

| Command | Result |
|---|---|
| `npm install` | PASS (Playwright 1.55.0 added as a devDependency; `package-lock.json` updated) |
| `npx tsc --noEmit` | PASS — no errors (3 union-type errors found and fixed during the work: live/demo project unions in dashboard, projects list and project detail) |
| `npm run lint` | PASS — "No ESLint warnings or errors" (`next lint` deprecation notice for Next 16 as in Phase 0) |
| `npm test` | PASS — 4 files, **25/25 tests** (was 17/17 in Phase 0; +8: auth/token/header/login tests, guard-rule tests; IO-point schema test updated to the backend shape) |
| `npm run build` | PASS — 11 routes generated |
| `npx playwright test e2e/smoke.spec.ts` (no backend; web server started by Playwright from the production build) | PASS — **5/5**: login page renders the real form (and no "Demo UI" copy), unauthenticated `/dashboard` → `/login`, unauthenticated `/settings` + `/projects` → `/login`, login with the API down shows "Could not reach the API" (no fake success), landing page no longer claims auth is unimplemented. Two initial failures were test-locator issues (CardTitle is a `<div>`, not a heading; Next's route announcer also carries `role="alert"`) — fixed in the spec, not in the app. |
| Live Playwright flow `E2E_LIVE_API=1 npx playwright test e2e/auth.spec.ts` (API on :8000 with a fresh SQLite DB via `alembic upgrade head`, web production build on :3000) | PASS — **1/1**: register (new org) → dashboard shows the org + role `owner` → "No projects yet" → create project "E2E Project" → sign out → `/login`. Two initial failures were spec-locator strict-mode issues (org name appears in both the switcher and the subtitle; two "Projects" links) — fixed in the spec. |
| `npx playwright test` (full suite, backend stopped) | PASS — **5 passed, 1 skipped** (the live auth spec correctly skips without `E2E_LIVE_API=1`). Note: the full suite must run with the backend stopped — the "API down" smoke test fails by design while an API is listening on :8000. |
| `npm start` smoke (:3000): `/login`, `/dashboard`, `/projects`, `/settings` | **200 for all four as raw HTTP** — expected: the unauthenticated redirect is client-side, so the server returns the 200 HTML shell and the browser redirect is proven by the Playwright tests above, not by the status code. Logged-in 200s are covered by the live Playwright flow. |

### Config / secrets

| Check | Result |
|---|---|
| Secret grep over the repo (excluding `node_modules`, `.venv`): patterns for `sk-…`, `AKIA…`, `ghp_…`, `xox…` | PASS — no matches. Only placeholder `SECRET_KEY=change-me-in-production` in `.env.example` and the same default in `app/core/config.py` (must be changed in any real deployment). No real secret is in the repo. |
| PyYAML parse of `docker-compose.yml` + `ci.yml` | PASS (re-checked after the `e2e` job was added to `ci.yml`) |

## What was NOT verified locally — needs CI / a Docker host

- **No Docker and no PostgreSQL/psql exist in this VM** (`docker: command
  not found`). `docker-compose.yml` was **never executed**; the Dockerfiles
  were never built. **Postgres verification must happen in CI / on a Docker
  host.**
- Migrations were verified **only against SQLite**. Postgres-specific
  behaviour (UUID handling, RLS policy execution T-11/T-12) is untested.
- CI itself was not run (no GitHub remote in this VM; `ci.yml` still needs
  adding via the GitHub web UI — GitHub returns 403 for workflow files via
  the API).
- No AI provider was called (by design — no keys configured).
- The settings-page invite + role-change UI paths were implemented against
  the live API but are **not** covered by a Playwright test (API-tested
  only); the documents page is still demo data (Phase 2 API).
- **Phase 1 was pushed to GitHub by the parent agent on 2026-12-09**
  (snapshot commit `a0f238726fbc19578f58a4ec425929383a2b1811`, 114 files,
  `.github/workflows/ci.yml` excluded — it still cannot be pushed via the
  API). Verified on GitHub: migration `0002`, `lib/auth.tsx`,
  Playwright config/specs, `IMPLEMENTATION_STATUS.md` all present at that
  commit. Parent independently re-verified before pushing: backend pytest
  **38 passed**, Alembic 0001→0002 clean, frontend `tsc --noEmit` clean,
  Vitest **25/25**.

## Phase 2 — NOT STARTED

Planned: dashboard, projects, documents, IO and validation
(`docs/IMPLEMENTATION_ROADMAP.md` §4) — project/building/system/equipment/
controller CRUD, document upload/revisions with SHA-256 duplicate detection,
IO bulk import/export/validation, audit logging for those flows, rate limits
on auth endpoints, httpOnly-cookie token storage, and the list-pagination
envelope. See the roadmap. Phase 2 starts only after the Phase 1 review
(demo the auth + org + isolation flow; confirm the isolation suite is green)
passes.
