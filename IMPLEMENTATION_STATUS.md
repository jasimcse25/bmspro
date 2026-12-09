# IMPLEMENTATION_STATUS.md — BMS Engineering Pro AI

**Last updated:** 2026-12-09
**Current phase:** Phase 4 — COMPLETE (coordinator-verified, 2026-12-09)
**Phase 5:** NOT STARTED.

## Phase 0 gate — APPROVED by Md on 2026-12-09

The Phase 0 approval gate in `docs/IMPLEMENTATION_ROADMAP.md` §1 was passed
and Md approved starting Phase 1 on 2026-12-09 (per the parent handoff for
this phase of work). Gate decision recorded and implemented in Phase 1:
**Q1 — auth provider: in-house JWT** (no identity provider), implemented
with bcrypt passwords, 15-minute access tokens and rotating refresh tokens
(see `docs/TENANT_SECURITY_DESIGN.md` §5.3). Two further gate questions
were answered by Md on 2026-12-09 and applied in Phase 4 (Step 0):
**Q3 — AI default provider: Gemini** (no key provided; default model
stays unset and falls back to the Gemini adapter's built-in
`gemini-2.0-flash`; fallback list still empty/open) and **Q4 — "HLC" =
Hot Loop Check** (revised by migration 0005 — see Phase 4 section).
The remaining gate open questions in `FINAL_ARCHITECTURE.md` §18 (S3
provider, AI default model + fallback list, billing provider,
Enterprise data-residency regions/hosters) remain open/deferred as
recorded there — no answers to those questions are claimed in this
document.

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

## Phase 2 — backend (in progress)

**Scope:** the backend half of `docs/IMPLEMENTATION_ROADMAP.md` §4
(dashboard, buildings/systems/equipment/controllers, documents,
IO import/export/validation, pagination envelope, auth rate limits,
audit for the new flows). **Nothing in this section was pushed to
GitHub.** No file under `apps/web/` was touched. Frontend work
(dashboard page, entity/document/IO UIs, envelope client update,
httpOnly-cookie token storage) is still open — it belongs to the
frontend worker and the coordinator, who finish Phase 2.

**Backend — `apps/api`** (FastAPI 0.115.6, Python 3.12.3; version
`0.3.0`, Alembic head `0003`):
- Migration `0003_phase2_entities_documents.py` (linear `0002` →
  `0003`, reversible `downgrade()`): new tables `buildings`,
  `systems`, `equipment`, `controllers`, `documents`,
  `document_revisions` (UUID PKs, `organisation_id` + `project_id`
  indexes, soft-delete except revisions); RLS enabled + one policy
  per table in the Postgres-only block (revisions scoped transitively
  via a join to `documents`). `FORCE RLS` still not enabled (same
  reason as 0002; Phase 6 item).
- Entities (`app/api/v1/buildings.py`, `systems.py`, `equipment.py`,
  `controllers.py`; models + schemas in matching files): full CRUD
  under `/projects/{project_id}/…` collections with flat item routes
  (`/buildings/{id}` …), paginated envelope lists, parent validation
  (parent must belong to the same project+org or 404), RBAC
  create/update owner/admin/engineer, delete owner/admin, read any
  member, soft-delete, audit writes. Decisions: a controller belongs
  to a building and/or a system (at least one of `building_id` /
  `system_id` / `equipment_id` required; `building_id` added to the
  controllers table); equipment requires `system_id` at the API
  level; all four carry `code`, `description`, `metadata` JSON.
- Documents (`app/api/v1/documents.py`, `app/core/storage.py`):
  multipart upload (`POST /api/v1/documents`, `project_id` optional,
  `name` defaults to filename), revisions
  (`POST /{id}/revisions`), list/detail/download (current + per
  revision), soft-delete. Storage is the local filesystem under
  `STORAGE_PATH` (default `./storage`; `storage/` in `.gitignore`) via
  a storage interface designed for an S3 replacement in Phase 6 —
  **S3 is NOT live**. MIME allowlist by extension: pdf, docx, xlsx,
  csv, png, jpg/jpeg, txt, dwg; size limit 25 MB (`MAX_UPLOAD_MB`),
  413/415 in the error envelope. SHA-256 duplicate rule: same bytes
  under a different document in the same org → `409
  duplicate_document` with `details.existing_document_id` (nothing
  created/stored); same-document re-upload creates a new revision.
  Downloads are streamed after the tenant check and audit-logged.
- IO import/export/validation (`app/api/v1/io_points.py`,
  `app/core/io_validation.py`): `GET /io-points/template` (CSV header
  + example row), `POST /io-points/import` (multipart **CSV only** —
  XLSX is not implemented, openpyxl is not in requirements.txt),
  `POST /io-points/export` (CSV, active org rows only),
  `POST /io-points/validate` (**JSON** `{project_id?, rows: [...]}`,
  returns `{total_rows, rows_with_issues, issues}`). CSV columns:
  `tag, project_id, project_code, controller_tag, controller_id,
  equipment_tag, equipment_id, system_tag, signal_type,
  engineering_unit, description, is_critical`. Validation: required
  tag/signal_type; signal allowlist `AI, AO, DI, DO, AV, BV, MSI,
  MSO`; unit allowlist `%, °C, °F, Pa, kPa, bar, m3/h, l/s, ppm, V,
  A, kW, W, kWh, m, mm, Hz, rpm, lux, dB, m/s, kg, —`; `is_critical`
  must parse as boolean; unknown project/controller/equipment/system
  references are errors; duplicate tags within the file and (for
  `/validate`) against existing DB rows are errors. Import validates
  all rows first, imports the valid ones, reports per-row errors
  without failing the file; an existing tag in the same org+project
  updates in place. Response `{imported, updated, skipped, failed,
  errors: [{row, tag, errors}]}` (`row` = 1-based CSV line, header is
  row 1).
- Dashboard (`app/api/v1/dashboard.py`): `GET
  /api/v1/dashboard/summary` returns `{projects_count,
  documents_count, io_points_count, buildings_count, systems_count,
  equipment_count, controllers_count, recent_activity: [latest 10
  audit records with action/resource_type/resource_id/created_at]}`,
  all scoped to the active organisation.
- Audit reads (`app/api/v1/audit.py`, new — spec §31): `GET /audit`
  and `GET /audit/{id}`, owner/admin only, org-scoped, page-envelope
  (the Phase 0 spec said cursor pagination for audit; Phase 2 uses
  the envelope like every other list). Audit writes added for all
  Phase 2 flows (entity create/update/delete, document
  upload/download/revision/delete, IO import/export/update/delete).
- Pagination envelope (breaking change deferred from Phase 1 — done
  now): **ALL** list endpoints return `{items, page, page_size,
  total_items, total_pages}` (`?page=1&page_size=20`, max 100;
  invalid values → `400 validation_error`). Shared helper
  `app/core/pagination.py`. The Phase 1 frontend validates bare
  arrays and **must be updated** to the envelope (frontend worker).
- Rate limits (`app/core/rate_limit.py`, in-memory sliding window):
  login 5 attempts/minute per IP **and** per account (email),
  register 10/hour per IP; exceeding returns `429 rate_limited` with
  a `Retry-After` header. slowapi 0.1.9 is compatible with FastAPI
  0.115.6 in principle, but the two-dimensional login policy does not
  fit slowapi's single key function per endpoint and the in-memory
  limiter avoids a new dependency — recorded in
  `API_SPECIFICATION.md` §33. Limitation: per-process only;
  Redis-backed limiting is a Phase 6 item.
- New dependency: `python-multipart==0.0.20` (required for
  multipart upload endpoints; was missing from `requirements.txt`).
- Error envelope: new `ApiError` exception (`app/core/errors.py`)
  carries an explicit code + `details` (used for `409
  duplicate_document` with `existing_document_id`); the HTTPException
  handler now forwards `Retry-After` headers.
- `IoPointRead` now includes `controller_id`, `equipment_id`,
  `system_id` (they were real columns omitted from the Phase 1
  response schema).
- Docs updated in the same change: `docs/DATABASE_SCHEMA.md` (§§4.3–
  4.4, 5, 6.1–6.2 Phase 2 notes + §15.2 migration 0003),
  `docs/API_SPECIFICATION.md` (§§3, 6, 9, 10–15, 31, 33),
  `docs/TENANT_SECURITY_DESIGN.md` (§5.3 rate limits, §13 Phase 2
  row). `.gitignore` gains `storage/` + `apps/api/storage/`.

### Phase 2 backend — exit criteria (roadmap §4, backend half)

| Criterion | Result |
|---|---|
| A user can create a project, add buildings/systems/equipment/controllers/IO points, upload a document, and see it on the dashboard — end to end in the browser | **BACKEND ONLY MET.** API: pytest + live smoke below. Browser end-to-end needs the frontend worker (dashboard page, entity/document/IO UIs, envelope client). |
| Duplicate file upload returns `409 duplicate_document` with the existing document id | **MET (API)** — pytest `test_documents.py` + live smoke below. |
| IO import reports per-row errors without failing the whole file; export contains only the active organisation's rows | **MET (API)** — pytest `test_io_import.py` (incl. T-17 export scoping) + live smoke below. |
| IO validation returns the expected issues for a deliberately invalid point list (test fixture) | **MET (API)** — pytest `test_io_import.py::test_validate_endpoint_json_rows` + import per-row-error test. |
| Isolation suite still green, extended to the new resource types | **MET (HTTP isolation, SQLite).** 62 backend tests pass. RLS *execution* (T-11/T-12) still **not verified** — no Postgres in this VM. |
| Playwright smoke tests cover the dashboard, project creation, document upload, and IO list | **NOT MET — frontend worker's scope.** No Playwright change in this backend half. |

### Phase 2 backend — known deviations / gaps (recorded, not hidden)

1. **List envelope is a breaking change for the Phase 1 frontend**
   (bare arrays → envelope). The frontend Zod client must be updated
   before Phase 2 ships; until then the Phase 1 web UI's list calls
   will fail validation against the new backend.
2. **httpOnly-cookie token storage (Phase 1 deviation #2) is NOT
   fixed in this backend half** — it is frontend work (Next.js route
   handlers proxy). Tokens remain in `localStorage` for now.
3. **XLSX IO import is NOT implemented** (CSV only); openpyxl is not
   in `requirements.txt`. XLSX would need the dependency + a parser.
4. **No FK constraints added to `io_points.controller_id` /
   `equipment_id` / `system_id`** (plain UUID strings, as in Phase
   1); reference validity is enforced in application code. The
   `UNIQUE (project_id, code)` (buildings) and `UNIQUE (project_id,
   tag)` (equipment) constraints from the Phase 0 schema are not
   created in migration 0003.
5. **Document `title`/`document_type`/`status`/`metadata` are not
   implemented** (document carries `name`/`description`;
   `project_id` nullable; `current_revision_id` has no FK — see
   `DATABASE_SCHEMA.md` §5.1). Document list/detail have no
   `document_type`/`status` filters.
6. **In-memory rate limiter is per-process only** (see above);
   no account lockout beyond the rate limit, no password reset.
7. **RLS execution unverified** (see exit criteria); **Docker
   Compose run unverified**; **CI run unverified**.

### Verification — exact commands and results (2026-12-09, this VM)

All commands were run locally and passed except where a criterion above
says otherwise. Nothing was faked. Nothing was pushed to GitHub.

#### Backend (`apps/api`, Python 3.12.3)

| Command | Result |
|---|---|
| `.venv/bin/pip install -r requirements.txt` | PASS — `python-multipart==0.0.20` added; all pins install clean |
| `DATABASE_URL=sqlite:// .venv/bin/python -m pytest -q` | PASS — **62 passed** in ~50s (1 benign anyio/pytest-asyncio deprecation warning). Breakdown: Phase 1 suites 38 (incl. `test_rls` updated for head `0003` + a new 0003 RLS-content test and new-table migration assertions), new `test_entities` 5, `test_documents` 5, `test_io_import` 6, `test_pagination` 4, `test_rate_limit` 3 (one test file updated: envelope expectations in `test_projects.py`, `test_organisations.py`, `test_auth.py`) |
| `DATABASE_URL=sqlite:////tmp/bmspro-p2.db .venv/bin/alembic upgrade head` | PASS — `0001` → `0002` → `0003` applied; tables `buildings, systems, equipment, controllers, documents, document_revisions` confirmed |
| `DATABASE_URL=sqlite:////tmp/bmspro-p2.db .venv/bin/alembic downgrade -1` then `upgrade head` | PASS — downgrade `0003` → `0002` and re-upgrade to `0003` clean |
| Live uvicorn smoke (port 8124, fresh SQLite `/tmp/bmspro-live-p2.db`, `STORAGE_PATH=/tmp/bmspro-live-p2-storage`, `SECRET_KEY=test-secret-key-do-not-use-in-production`): register (201) → login (200) → create project (201) → building (201) → system (201) → equipment (201) → controller (201) → upload document (201, revision 1) → upload same bytes under a different name → **409** `duplicate_document` with `existing_document_id` → new revision (201, revision 2) → download current revision (200, v2 bytes) → IO CSV import (1 valid + 1 invalid `signal_type 'XX'`: summary `{imported: 1, updated: 0, skipped: 0, failed: 1, errors: [{row: 3, tag: BAD, errors: [invalid signal_type]}]}`) → export (200, contains only org rows) → pagination envelope check (keys `items/page/page_size/total_items/total_pages`, `total_items: 1`) → dashboard summary (all counts 1, `recent_activity` 10) → 6th rapid login → **429** `rate_limited` with `retry-after: 57` (verified separately on port 8125 with `curl -i`) → unauthenticated dashboard → **401** | PASS — all as expected |

Four real failures were found and fixed during verification (not
hidden): (1) `test_rls` asserted the Alembic head was `0002` — updated
to `0003` + new-table assertions; (2) `IoPointRead` omitted
`controller_id`/`equipment_id`/`system_id` — added to the schema;
(3) the HTTPException error handler dropped `Retry-After` headers —
now forwarded; (4) a dashboard test wrongly expected org B's
`recent_activity` to be empty — org B legitimately has its own
organisation-creation audit; the test now asserts org B sees only its
own record.

### What was NOT verified locally — needs CI / a Docker host

- **No Docker and no PostgreSQL/psql exist in this VM** (`docker:
  command not found`). `docker-compose.yml` was **never executed**;
  the Dockerfiles were never built. **Postgres verification must
  happen in CI / on a Docker host.**
- Migrations were verified **only against SQLite**. Postgres-specific
  behaviour (UUID handling, RLS policy execution T-11/T-12) is
  untested.
- CI itself was not run (no GitHub remote in this VM; `ci.yml` still
  needs adding via the GitHub web UI — GitHub returns 403 for
  workflow files via the API). No CI step change was needed for this
  backend half: the backend job already installs `requirements.txt`,
  runs pytest, and checks migrations on SQLite.
- No AI provider was called (by design — no keys configured).
- Playwright was not run in this backend half (frontend worker's
  scope); the Phase 1 Playwright specs were not touched.
- The frontend was not run against this backend (frontend worker's
  scope); the Phase 1 web UI will fail list validation until its
  client is updated to the pagination envelope (deviation #1 above).

## Phase 2 — frontend

**Scope:** the frontend half of `docs/IMPLEMENTATION_ROADMAP.md` §4
(dashboard page, entity/document/IO UIs on the real API, pagination-
envelope client update, httpOnly-cookie token storage, rate-limit
messaging, Playwright smoke + live specs). **Nothing in this section
was pushed to GitHub.** No file under `apps/api/` was touched. Phase 2
is marked COMPLETE in the coordinator section at the end of this file.
Phase 3 has NOT started.

**Frontend — `apps/web`** (Next.js 15.5.29, React 19, TS strict,
TanStack Query 5, TanStack Table 8, Zod 3; Node 24.22.1, npm 10.9.4):
- **httpOnly-cookie token storage (Phase 1 deviation #2 — FIXED):**
  new Next.js route handlers `app/api/proxy/[...path]/route.ts` forward
  every browser request to FastAPI and attach the access token from an
  httpOnly cookie as a `Bearer` header (the backend still accepts Bearer
  tokens; the proxy is the only caller that builds one). Auth token
  endpoints (`login`, `register`, `switch-organisation`, `refresh`)
  have their `access_token` / `refresh_token` stripped from the JSON
  returned to the browser and stored as httpOnly cookies
  (`bmspro_access`, 15 min; `bmspro_refresh`, 7 days — matching the
  backend lifetimes), `Secure` in production, `SameSite=Lax`,
  `Path=/`. `auth/logout` reads the refresh token from its cookie,
  forwards it for server-side revocation, then clears both cookies.
  Non-JSON responses (document downloads, IO template/export CSV) are
  streamed through with their download headers, so plain `<a href>`
  links work with the cookies. A backend that cannot be reached gives
  a 502 `api_unreachable` ("Could not reach the API…"). `lib/tokens.ts`
  is **deleted**; `lib/api.ts` builds no `Authorization` header and
  reads nothing from `localStorage`; `lib/auth.tsx` probes the session
  by calling `/me` (a 401 is the normal "not signed in" outcome) instead
  of checking a stored token. `docs/TENANT_SECURITY_DESIGN.md` §5.3
  records the fix. Verified live by curl (see below), not just by
  reading the code.
- **Pagination envelope (Phase 1 deviation #1 — FIXED):** `lib/api.ts`
  now parses `{items, page, page_size, total_items, total_pages}` for
  every list (shared `pageSchema` / `Page<T>` / `listParams`, max
  page_size 100) and every list caller was updated — projects,
  organisations, memberships, invitations, IO points, buildings,
  systems, equipment, controllers, documents. New
  `components/pagination-controls.tsx` (prev/next, "Page X of Y ·
  N items", page-size 10/20/50/100) is used on every list page.
- **Dashboard** (`app/dashboard/page.tsx`): real counts from
  `GET /api/v1/dashboard/summary` (projects, documents, IO points,
  buildings, systems, equipment, controllers) + the latest-10 audit
  recent-activity list + API/AI health. No invented counts, no demo
  fallback: a failed summary shows an honest error. Also lists the
  first 5 projects ("No projects yet in this organisation." when
  empty, as before).
- **Project detail / entities** (`app/projects/[id]/page.tsx`):
  buildings, systems, equipment, controllers — create/edit/delete
  forms wired to the real nested-collection + flat-item routes, each
  list paginated, parent dropdowns fed from the live lists
  (equipment requires a system; a controller requires at least one of
  building/system/equipment — enforced client-side with the same
  message and server-side by the backend). Role gating in the UI
  (write owner/admin/engineer, delete owner/admin; backend enforces).
  The IO table is the paginated live list (TanStack sort/filter on
  the current page). No demo fallback: unknown/cross-org ids are an
  honest "Project not found".
- **Documents** (`app/documents/page.tsx`, new
  `app/documents/[id]/page.tsx`): real list (paginated, project filter
  + name search), multipart upload (25 MB, MIME allowlist
  pdf/docx/xlsx/csv/png/jpg/txt/dwg — the API enforces it), download
  links through the proxy, revision list + per-revision download,
  new-revision upload, rename/description edit, soft-delete. A 409
  `duplicate_document` is surfaced as "This file already exists as
  <name>" with a link to that document (from
  `details.existing_document_id` / `existing_document_name`); 413/415
  errors surface the backend message. Storage is the backend's local
  filesystem — S3 is NOT claimed anywhere.
- **IO list** (`app/io-list/page.tsx`): real paginated TanStack table
  from `GET /api/v1/io-points` (project filter), CSV template download
  link, CSV import with the per-row errors table from the import
  response (`imported/updated/skipped/failed` + `{row, tag, errors}`),
  CSV export (POST → Blob download, active organisation only), and a
  "Validate CSV" action that parses the file client-side
  (`lib/csv.ts`, quote-aware) and posts the rows as JSON to
  `/io-points/validate`, showing the same per-row issues table. The
  page states plainly that **XLSX import is not implemented** and the
  upload only accepts `.csv`.
- **Rate limits:** `ApiError.friendlyMessage()` turns a 429
  (`rate_limited`, with the upstream `Retry-After` forwarded by the
  proxy and parsed into `ApiError.retryAfter`) into "Too many
  attempts — please wait N seconds and try again." The login page
  uses it for 429s; other pages use `friendlyMessage()` for API
  errors. `ApiError` also gained `code()` / `details()` for the
  envelope.
- **Demo data removed from rendering:** no page renders
  `lib/demo-data.ts` any more (dashboard/projects/project-detail/
  documents/io-list all dropped their fallbacks); unreachable APIs
  show honest errors. The fixtures file is kept (its own test still
  imports it) — it is no longer reachable from any route.
- **Settings page** updated to the envelope (`.items`) and to the
  cookie-session copy; **sidebar** label is now "Phase 2"; layout
  footer no longer promises a demo fallback.
- **Contract check against the backend code:** the backend summary
  matched the code in every case checked (envelope, entity routes and
  parent rules, document 409 + revision rules, IO CSV-only import and
  columns, dashboard shape, rate limits). No discrepancy between the
  task summary and the backend code was found. One behaviour worth
  noting (code, not summary): `GET /io-points/validate` returns
  `{total_rows, rows_with_issues, issues}` where each issue is
  `{row, tag, errors}` — the UI renders exactly that.
- **Tests:** Vitest 5 files / **37 tests** (was 4 files / 25):
  rewritten `lib/__tests__/api.test.ts` (envelope parsing + bare-array
  rejection, dashboard/document/import/validate schemas, proxy URL +
  `same-origin` credentials + no `Authorization` header, 401 → one
  proxy-refresh retry, 429 code/`Retry-After`/friendly message,
  duplicate-document details, login returning a token-free session),
  new `lib/__tests__/csv.test.ts` (5 tests). Playwright:
  `e2e/smoke.spec.ts` extended (6 tests: unauthenticated redirects
  now also cover `/documents`, `/io-list`, project detail) and new
  live `e2e/phase2.spec.ts` (gated on `E2E_LIVE_API=1`, like
  `e2e/auth.spec.ts`): register → dashboard all-zero counts → create
  project + building + system + equipment + controller → upload
  document → IO CSV import (1 valid row) → validate a deliberately
  bad row (`signal_type 'XX'` → 1 issue) → dashboard counts all 1 →
  sign out. `e2e/auth.spec.ts` needed NO change for the cookie proxy
  and still passes. `npm run test:e2e:live` now runs both live specs.
- **Docs:** `README.md` + `apps/web/README.md` rewritten for Phase 2
  (real-vs-demo, cookie storage, proxy env vars, new pages/API list);
  `docs/TENANT_SECURITY_DESIGN.md` §5.3 records the cookie fix and
  the `/me`-probe guard. `.github/workflows/ci.yml` was NOT changed:
  no CI step change is needed — the frontend job already runs
  typecheck/lint/test/build and the e2e job runs `smoke.spec.ts`
  (the live specs skip without `E2E_LIVE_API=1`).

### Phase 2 frontend — exit criteria (roadmap §4, frontend half)

| Criterion | Result |
|---|---|
| A user can create a project, add buildings/systems/equipment/controllers/IO points, upload a document, and see it on the dashboard — end to end in the browser | **MET.** Live Playwright flow `e2e/phase2.spec.ts` (see below) does exactly this through the real UI and proxy. |
| Duplicate file upload returns `409 duplicate_document` with the existing document id | **MET (UI + live).** The documents page surfaces the 409 with a link to the existing document; verified live by curl through the proxy (second upload of identical bytes → 409 with `existing_document_id` + `existing_document_name`). |
| IO import reports per-row errors without failing the whole file; export contains only the active organisation's rows | **MET (UI).** Import summary + per-row errors table render from the import response; export is the backend's org-scoped CSV (backend-tested; the UI passes the optional project filter through). |
| IO validation returns the expected issues for a deliberately invalid point list (test fixture) | **MET (UI).** The live spec validates a CSV with `signal_type 'XX'` and the page shows "1 rows checked · 1 with issues" + the `invalid signal_type 'XX'` row. |
| Isolation suite still green, extended to the new resource types | **MET (backend suite, unchanged).** Backend pytest re-run read-only: **62 passed** (see below). No frontend change touches the backend. |
| Playwright smoke tests cover the dashboard, project creation, document upload, and IO list | **MET.** Smoke covers the dashboard/documents/IO-list redirects + login-with-API-down; the live `phase2.spec.ts` covers project creation, document upload and the IO list end to end. |

### Verification — exact commands and results (2026-12-09, this VM)

All commands were run locally and passed except where a criterion above
says otherwise. Nothing was faked. Nothing was pushed to GitHub.

#### Frontend (`apps/web`, Node 24.22.1, npm 10.9.4)

| Command | Result |
|---|---|
| `npm install` | PASS |
| `npx tsc --noEmit` | PASS — no errors (one error found and fixed during the work: `projectName` param type in the documents page) |
| `npm run lint` | PASS — no warnings or errors (two real failures found and fixed during the work: hooks called after an early return in the IO-list page, and an unused `Badge` import) |
| `npm test` | PASS — 5 files, **37/37 tests** (was 25/25 in Phase 1) |
| `npm run build` | PASS — 12 routes (11 pages + `/api/proxy/[...path]` + `/documents/[id]`) |
| `npx playwright test e2e/smoke.spec.ts` (no backend; web server started by Playwright from the production build) | PASS — **6/6**: login form, unauthenticated `/dashboard` → `/login`, unauthenticated `/documents` + `/io-list` + project detail → `/login`, unauthenticated `/settings` + `/projects` → `/login`, login with the API down shows "Could not reach the API", landing page text. First run failed 4/6 because a stale `next-server` from before the rebuild was still listening on :3000 and Playwright's `reuseExistingServer: true` reused it — killing that pre-existing server fixed it; the app code was not at fault. |
| Live Playwright `E2E_LIVE_API=1 npx playwright test e2e/auth.spec.ts e2e/phase2.spec.ts` (API on :8000, fresh SQLite `/tmp/bmspro-e2e-p2.db` via `alembic upgrade head` 0001→0002→0003, `STORAGE_PATH=/tmp/bmspro-e2e-storage`, web production build on :3000) | PASS — **2/2**: Phase 1 auth flow unchanged through the proxy, and the full Phase 2 flow (project + building + system + equipment + controller → document upload → IO import 1 row → validate bad row → all dashboard counts 1 → sign out). Two initial failures were test bugs, fixed in the spec, not in the app: a CSV row with the wrong number of commas (signal_type landed in the wrong column) and two strict-mode locator collisions (filename text matching 3 elements; tag text matching name + tag cells). |
| `npx playwright test` (full suite, backend stopped) | PASS — **6 passed, 2 skipped** (both live specs correctly skip without `E2E_LIVE_API=1`). As in Phase 1, the full suite must run with the backend stopped — the "API down" smoke test fails by design while an API is listening on :8000. |
| Cookie-flow curl check through the proxy (same live backend + production web build): `POST /api/proxy/api/v1/auth/register` → 201; `GET /api/proxy/api/v1/auth/me` with cookies only (no Bearer) → 200; document upload → 201; same bytes again → **409** `duplicate_document` with `existing_document_id` + `existing_document_name` | PASS — the register/login response carries **2 `Set-Cookie` headers, both `HttpOnly`, both `SameSite=Lax`, both `Path=/`, named `bmspro_access` / `bmspro_refresh`**, and the proxied login body contains **0 occurrences of `access_token` / `refresh_token`** (keys: `active_organisation_id`, `expires_in`, `organisations`, `token_type`, `user`). |

#### Backend — read-only check (`apps/api`, Python 3.12.3)

| Command | Result |
|---|---|
| `DATABASE_URL=sqlite:// .venv/bin/python -m pytest -q` | PASS — **62 passed** (same count as the backend half; no backend file was touched) |

### What was NOT verified locally — needs CI / a Docker host

- **No Docker and no PostgreSQL/psql exist in this VM** (`docker: command
  not found`). `docker-compose.yml` was **never executed**; the Dockerfiles
  were never built. **Postgres verification must happen in CI / on a Docker
  host.**
- Migrations were verified **only against SQLite** (the live-test DB above
  ran `alembic upgrade head` 0001→0002→0003). Postgres-specific behaviour
  (UUID handling, RLS policy execution T-11/T-12) is untested.
- CI itself was not run (no GitHub remote in this VM; `ci.yml` still needs
  adding via the GitHub web UI — GitHub returns 403 for workflow files via
  the API). No CI step change was needed for this frontend half.
- No AI provider was called (by design — no keys configured).
- The documents page search/project filters and the document-detail
  edit/delete/revision UI paths were implemented against the live API but
  are **not** covered by a Playwright test (the live spec covers upload;
  revision upload, rename and delete are API-tested only). The IO export
  button is implemented against the live API but the file download itself
  is not asserted in a Playwright test (import + validate are).
- **Phase 2 is marked COMPLETE in the coordinator section at the end of this file.**
  **Phase 3 has NOT started.**

## Phase 2 — COMPLETE (coordinator reconciliation, 2026-12-09)

Md approved Phase 2 on 2026-12-09. Backend and frontend were built by two
workers and reconciled here. Phase 2 is complete against roadmap §4.

### Roadmap §4 exit criteria — consolidated

| Criterion | Result |
|---|---|
| A user can create a project, add buildings/systems/equipment/controllers/IO points, upload a document, and see it on the dashboard — end to end in the browser | **MET** — live Playwright `e2e/phase2.spec.ts` does exactly this through the real UI + cookie proxy (see frontend section). |
| Duplicate file upload returns `409 duplicate_document` with the existing document id | **MET** — API (pytest + live smoke) and UI (409 surfaced with a link to the existing document; curl-verified through the proxy). |
| IO import reports per-row errors without failing the whole file; export contains only the active organisation's rows | **MET** — API-tested incl. export scoping (T-17); UI renders the per-row errors table. |
| IO validation returns the expected issues for a deliberately invalid point list | **MET** — API + live UI (signal_type 'XX' fixture). |
| Isolation suite still green, extended to the new resource types | **MET locally on SQLite** — backend 62 passed. RLS *execution* (T-11/T-12) still **not verified** (no Postgres in this VM); CI not run. Same carry-over as Phases 0–1. |
| Playwright smoke tests cover the dashboard, project creation, document upload, and IO list | **MET** — smoke 6/6 + live phase2 spec 2/2 with auth spec. |

### Phase 1 carry-overs — closed in Phase 2

- **Pagination envelope: FIXED.** All list endpoints return
  `{items, page, page_size, total_items, total_pages}`; the frontend
  client parses it everywhere and has pagination controls.
- **httpOnly-cookie token storage: FIXED.** Next.js proxy route handlers
  set `bmspro_access` / `bmspro_refresh` as httpOnly cookies; `lib/tokens.ts`
  deleted; no token material in localStorage (coordinator grepped: only
  comments mention localStorage). Verified by curl: 2 `Set-Cookie`,
  both `HttpOnly`, login body contains no token fields.
- **Auth rate limiting: DONE.** In-memory sliding window, login 5/min per
  IP + per account, register 10/hour per IP → 429 + `Retry-After`;
  frontend shows a friendly message. Per-process only (Redis-backed is
  Phase 6).

### Coordinator's independent verification (2026-12-09, this VM)

| Command | Result |
|---|---|
| `apps/api: DATABASE_URL=sqlite:////tmp/bmspro-p2-coord.db .venv/bin/python -m pytest -q` | PASS — **62 passed**, 1 warning |
| `apps/api: alembic upgrade head` on a fresh SQLite DB | PASS — 0001→0002→0003, head `0003` |
| `apps/web: npx tsc --noEmit` | PASS — exit 0 |
| `apps/web: npm test` | PASS — 5 files, **37/37** |
| `apps/web: npm run lint` | PASS — no warnings/errors |
| `apps/web: npm run build` | PASS — 12 routes |

### Remaining gaps / carry-overs (recorded, not hidden)

1. **Postgres/RLS execution, Docker Compose run, CI run: NOT verified**
   (no Docker/Postgres in this VM). Migrations verified against SQLite
   only. Must be verified in CI / on a Docker host.
2. **XLSX IO import not implemented** (CSV only); openpyxl not a
   dependency. UI states this plainly.
3. **Document-detail edit/delete/revision UI and the IO export file
   download** are implemented against the live API but not asserted in
   Playwright (upload/import/validate are covered live).
4. `lib/demo-data.ts` is kept (its own test imports it) but no page
   renders it any more.
5. Rate limiter is per-process only; no account lockout beyond the rate
   limit; no password reset. `FORCE RLS` still not enabled (Phase 6).
6. `.github/workflows/ci.yml` still cannot be pushed via the GitHub API
   (403 for workflow files) — it must be added via the GitHub web UI.
   No CI step change was needed in Phase 2.

## Phase 3 — backend (implemented 2026-12-09, NOT pushed to GitHub)

Backend half only. The frontend half is a sibling workstream — its
section belongs to the frontend worker, not this one. Phase 3 as a whole
is NOT marked complete — the coordinator finishes it.

Scope: AI Gateway (`docs/AI_PROVIDER_ARCHITECTURE.md`), document
requirement extraction, SDS/SOO, HLC (`docs/IMPLEMENTATION_ROADMAP.md`
§5). No live provider call has been made and no provider keys exist in
this VM — all provider-path verification uses labelled fakes/mocks in
tests and a local stub endpoint in the live smoke (see below).

### What was built in Phase 3 (backend)

**AI gateway — `apps/api/app/ai/`**

- `IAiProvider` completed: all six async methods (`check_health`,
  `generate_text`, `generate_structured_output`, `analyse_document`,
  `review_engineering_requirements`, `explain_engineering_issue`) in
  `base.py`. Two recorded deviations from the architecture doc's sketch:
  IDs are canonical UUID strings (codebase stores all ids as
  `String(36)`), and `AiRequest` required fields come first (the doc
  lists optional fields before required ones — invalid Python for a
  dataclass).
- Orchestration `AiOrchestrationService` (`gateway.py`): task-based
  routing from env config, privacy gate, quota, retry (transient only,
  max 3, exponential backoff + jitter), gateway timeout, cancellation,
  error taxonomy, usage + cost tracking for EVERY provider attempt
  (success / failed / fallback / cancelled), health checks with
  consecutive-success debouncing. Order per call: quota → route (config
  only) → gate → call. Gate runs after routing (it depends on the routed
  provider) but always before any provider call.
- Adapters (`providers/`, real HTTP via httpx 0.28.1 — no new
  dependency): OpenAI (chat completions + JSON-schema response format,
  health `GET /v1/models`), Anthropic (Messages API, health = minimal
  1-token call — Anthropic has no list-models endpoint), Gemini
  (`generateContent` + `response_mime_type: application/json`, health
  `GET /v1beta/models`), local OpenAI-compatible (`{base_url}/v1/chat/completions`,
  base URL from config only, never client-supplied — that is the
  allowlist). All raise `NotConfiguredError` before any HTTP call when
  unconfigured; `check_health` never raises.
- Structured-output validation via Pydantic (`schemas.py`,
  `extra="forbid"`); one repair attempt if `ai_allow_repair_attempt`
  (default true); invalid output → session `failed`, nothing invalid
  stored. Prompt templates versioned (`prompts.py`: `extraction/v1`,
  `review/v1`, `explain/v1`, `sequence-draft/v1`).
- Price table (`pricing.py`, USD per 1M tokens; env JSON override
  `AI_PRICE_TABLE_JSON`; unknown provider/model → NULL cost, never
  fabricated; local = 0.0).
- Deterministic local extraction (`local_extraction.py`): headings +
  numbered/bulleted/`REQ-nnn` items → text / source section / category /
  confidence; `MAX_INPUT_CHARS=120_000`, `MAX_REQUIREMENTS=500`. Labelled
  "local extraction, no AI provider" — never presented as AI output.
  Binary content (printable ratio < 0.85) → no extractable text.

**Sessions API — `apps/api/app/api/v1/ai.py` (+ `ai_common.py`)**

- `GET /ai/health` (config-only view of all four providers),
  `GET /ai/providers` (configured providers only — see the deviation
  below), `GET /ai/providers/{provider}/health` (owner/admin),
  `GET/POST /ai/sessions` (202, **inline execution — no Celery in
  Phase 3**; the response carries the session's final status
  `completed`/`failed`/`cancelled`, not only `"running"`),
  `GET /ai/sessions/{id}`, `POST /ai/sessions/{id}/cancel` (409 if
  terminal), `GET /ai/sessions/{id}/usage` (owner/admin),
  `POST /ai/analyse-document`, `POST /ai/review-requirements`,
  `POST /ai/explain-issue`. All org-scoped, audit-logged (`ai_call`),
  every result labelled `ai_generated` / `unverified` / disclaimer
  "AI-generated engineering assistance. Verify before use. Do not deploy
  to live equipment."
- Error mapping: pre-call refusals (privacy gate 422
  `ai_authorisation_required`, quota 403 `entitlement_required`,
  not-configured 422 `provider_not_configured`) are error responses with
  `details.ai_session_id` and the session already `failed`; a failure
  during/after a provider call returns 202 with the session `failed`.

**Extraction + requirements — `app/ai/tasks.py`, `app/api/v1/requirements.py`**

- `POST /ai/analyse-document` and `POST /projects/{id}/requirements/extract`
  on a Phase 2 document: provider mode stores requirements with
  `ai_extracted=true`; no-provider mode uses local parsing and stores
  `ai_extracted=false`, `ai_generated=false`,
  `extraction_mode: "local"`. References auto-assigned sequentially
  (`REQ-001`, `REQ-002`, …). Binary docs (PDF/DOCX — no text parser in
  Phase 3) → 422 `no_extractable_text`. Requirements are `draft` and
  unverified until human review.
- Requirements CRUD + review under `/projects/{id}/requirements`:
  list/get/create/patch/soft-delete, `verify` and `reject` (qa/owner/
  admin; both record `verified_by`/`verified_at`). Review findings from
  `review_engineering_requirements` are advisory only and never change
  requirement status.

**SDS/SOO — `app/api/v1/control_sequences.py`**

- `control_sequences` CRUD + versioning under
  `/projects/{id}/control-sequences` (the Phase 0 name `/sequences` is
  not used): PATCH only for `draft`/`in_review` (approved/superseded/
  archived → 409); explicit `POST /control-sequences/{id}/new-version`
  (201; copies content, version = max+1, status `draft`);
  `POST /control-sequences/{id}/approve` (records `approved_by`/
  `approved_at`; supersedes other approved versions of the same
  reference). `UNIQUE (project, reference, version)` per
  `DATABASE_SCHEMA.md` §7.2; `document_status` lifecycle
  draft→in_review→approved→superseded.
- AI drafting via the gateway (`POST /projects/{id}/control-sequences/draft`,
  202): `ai_generated=true`, DRAFT/unverified until human approve;
  duplicate reference → 409 before any provider call. **No local
  drafting fallback** — without a configured provider it refuses
  honestly (422 `provider_not_configured`) and creates nothing.

**HLC — `app/api/v1/hlc.py`**

- Implemented exactly per `DATABASE_SCHEMA.md` §7.3 and
  `API_SPECIFICATION.md` §18 as a high-level check/logic record linked
  to `control_sequence` + IO points (`hlc_io_points` link table). CRUD
  under `/projects/{id}/hlc` with status/result updates; create/PATCH
  validate `control_sequence_id` (same project+org → 404) and
  `io_point_ids` (same project+org → 400); `status` uses the issue
  lifecycle; `check_type` allowlist
  (`logic`/`interlock`/`alarm`/`energy`/`other`).

**Migration 0004 — `alembic/versions/0004_phase3_ai_requirements_sequences_hlc.py`**

- Creates `ai_sessions`, `ai_usage_records`, `requirements`,
  `control_sequences`, `hlc_records`, `hlc_io_points` (in that order —
  `ai_sessions` first, because requirements/control_sequences FK to it).
  Partial unique indexes (`deleted_at IS NULL`) in the migration AND in
  the SQLAlchemy models (so `create_all`-based tests enforce them too).
  RLS enabled + one policy per table in the Postgres-only block
  (`hlc_io_points` transitive via parent). Reversible
  (`downgrade -1` + `upgrade head` verified on fresh SQLite).
  No org AI quota fields added — the quota is config-only (see below).

**Entitlement / consent**

- Per-org monthly AI call quota from config: default **1000 calls/
  month/org** (`AI_MONTHLY_CALL_QUOTA_PER_ORG`), enforced in the gateway
  by counting `ai_usage_records` in the current UTC month; exceeded →
  403 `entitlement_required`, session failed, no provider call.
- Org AI consent flag: `PATCH /organisations/{org_id}/ai-consent`
  (owner/admin; audit action `entitlement_change`) sets
  `organisations.ai_consent_external_providers` (column already existed).

**Config — `app/core/config.py`, `.env.example`**

- AI routing settings, all defaulting to empty (no hardcoded default
  provider): `AI_DEFAULT_PROVIDER`/`AI_DEFAULT_MODEL`, per-task
  `AI_ANALYSE_*` / `AI_STRUCTURED_*` / `AI_REVIEW_*` / `AI_EXPLAIN_*`,
  `AI_FALLBACK_PROVIDERS`, `AI_MONTHLY_CALL_QUOTA_PER_ORG=1000`,
  `AI_GATEWAY_TIMEOUT_SECONDS=60`, `AI_DOCUMENT_TIMEOUT_SECONDS=180`,
  `AI_HEALTH_TIMEOUT_SECONDS=10`, `AI_MAX_ATTEMPTS=3`,
  `AI_RETRY_BASE_SECONDS=1.0`, `AI_HEALTH_CHECK_INTERVAL_SECONDS=300`,
  `AI_HEALTH_CONSECUTIVE_SUCCESSES_REQUIRED=2`,
  `AI_ALLOW_REPAIR_ATTEMPT=true`, `AI_PRICE_TABLE_JSON`,
  `LOCAL_AI_API_KEY`. No new dependencies.

### Phase 3 backend — exit criteria (roadmap §5, backend half)

| # | Criterion (backend half) | Result |
|---|---|---|
| 1 | AI Gateway: `IAiProvider` all six methods, orchestration, routing, privacy gate, validation, retry, cancellation, error taxonomy, usage+cost, health checks | ✅ Done, tested (21 gateway tests) |
| 2 | Adapters: OpenAI, Anthropic, Gemini, local — real code, `not_configured` without credentials | ✅ Done; no live calls (no keys in VM) |
| 3 | Sessions API per API_SPEC §28 (all 9 endpoints) | ✅ Done (see deviations below) |
| 4 | Extraction: provider + labelled local modes, requirements stored draft/unverified, `ai_session_id` linked | ✅ Done, tested (15 extraction tests) |
| 5 | Requirements CRUD + verify/reject | ✅ Done |
| 6 | SDS/SOO CRUD + versioning + AI draft + approve | ✅ Done, tested (8 sequences/HLC tests) |
| 7 | HLC CRUD per DATABASE_SCHEMA §7.3 / API_SPEC §18 | ✅ Done |
| 8 | Alembic 0004, RLS, reversible | ✅ Done, verified on fresh SQLite (Postgres execution NOT verified — no Postgres in VM) |
| 9 | Quota 1000/month/org, 403 on exceed; org consent endpoint | ✅ Done |
| 10 | Tests: routing/fallback/validation, privacy gate spy, extraction+review, versioning+approval, HLC CRUD, tenant isolation, no-credentials, usage rows, no credential leakage | ✅ Done (see verification) |
| 11 | Docs updated (DATABASE_SCHEMA, API_SPEC, AI_PROVIDER_ARCHITECTURE, TENANT_SECURITY_DESIGN, README, this file) | ✅ Done |

### Phase 3 backend — known deviations / gaps (recorded, not hidden)

1. **HLC expansion still unconfirmed — needs Md's confirmation.**
   The exact expansion of "HLC" is STILL unconfirmed by Md. The schema's
   "high-level check/logic record" wording is used in code comments and
   docs, and no different expansion was invented. Do not block other work
   on it.
2. **Default provider/model is an open question from Md.** No provider is
   hardcoded as the default in code; all routing env vars default to
   empty. With none configured, the gateway reports `not_configured` and
   refuses AI work honestly (`GET /ai/health` shows all four
   `not_configured`; `GET /ai/providers` returns `[]`).
3. **Sessions run inline (no Celery) in Phase 3.** `POST /ai/sessions`
   returns 202 with the session's final status, not only `"running"`.
   Clients still poll `GET /ai/sessions/{id}`. Long tasks will need a
   queue in a later phase.
4. **`GET /ai/providers` lists configured providers only.** An
   unconfigured provider is not listed at all (per
   `AI_PROVIDER_ARCHITECTURE.md` §12); `GET /ai/health` is the endpoint
   that reports `not_configured` rows. (Frontend note: with nothing
   configured this endpoint returns an empty array `[]` — that is the
   contract, not a bug.)
5. **`GET /ai/sessions/{id}/usage` returns the pagination envelope**
   (`{items, total_items, page, page_size, total_pages}`), not the bare
   array in the API_SPEC §28 Phase 0 example.
6. **`POST /ai/analyse-document` accepts an optional `task` field**
   (API_SPEC §28: `{document_id, task?}`); if given it must be
   `analyse_document` (else 400). Unknown extra fields are still rejected
   (`extra="forbid"`).
7. **Requirements PATCH cannot set status `verified`/`rejected`** (400 —
   use `/verify` / `/reject`); `qa` may PATCH `status` only. This is
   stricter than the API_SPEC §16 Phase 0 row ("qa may update
   `status`/`verified_*`").
8. **`explain-issue` `issue_id` is a reference only in Phase 3** — QA/QC
   issues are a Phase 5 entity, so there is no issue record to link to;
   `description` is required.
9. **Binary documents have no text parser in Phase 3.** A binary PDF/DOCX
   returns 422 `no_extractable_text` instead of being silently skipped.
10. **Generic structured output is not Pydantic-validated** — the task
    flows (extraction/review) are; `generate_structured_output` validates
    against the caller-supplied JSON schema in the adapter and returns the
    result as-is, labelled.
11. **Phase 3 treats ALL AI tasks as confidential by default** — the
    §7.2.3 non-confidential determination in `AI_PROVIDER_ARCHITECTURE.md`
    is not implemented (fail-closed); the gate runs after routing but
    before any provider call.
12. **`ai_sessions` has three additions vs DATABASE_SCHEMA §12.1:**
    `result_json`, `fallback_used`, `prompt_template_version` (documented
    in that section's Phase 3 note).
13. **Provider HTTP clients use `trust_env=False`.** The VM's egress-proxy
    env contains a `NO_PROXY` value with bracketed IPv6 entries (`[::1]`)
    that httpx cannot parse, which broke every adapter call at client
    construction with a confusing generic error. A deployment that needs
    an egress proxy must configure it explicitly (Phase 6).
14. **Two bugs found live and fixed during verification** (see the live
    smoke below):
    - Multi-item extraction 500'd: `_create_requirement_rows` queried the
      next reference per item but flushed only after the loop, so every
      item got `REQ-001` and the insert violated
      `UNIQUE (project_id, reference)`. Fixed by assigning references
      sequentially from one base number; the partial unique indexes are
      now also declared in the SQLAlchemy models so `create_all`-based
      tests enforce them (previously only the migration did — which is why
      the tests had not caught it).
    - Local-adapter calls failed with "local request failed" — the
      `trust_env=False` fix in (13).
15. **Known Phase 2 gaps still open (unchanged):** Postgres/RLS execution
    + Docker Compose + CI still unverified (no Docker/Postgres in the VM);
    XLSX IO import missing; rate limiter per-process only; `FORCE RLS`
    not enabled; no password reset; `.github/workflows/ci.yml` still must
    be added via the GitHub web UI (API returns 403 for workflow files).
    `ci.yml` was NOT changed by Phase 3 — the backend job already
    installs `requirements.txt`, runs pytest and checks migrations on
    SQLite; no Phase 3 CI step change was needed.

### Verification — exact commands and results (2026-12-09, this VM)

#### Backend (`apps/api`, Python 3.12.3)

- Full suite:
  `cd apps/api && DATABASE_URL=sqlite:// .venv/bin/python -m pytest -q`
  → **117 passed, 1 warning** (Phase 2 baseline was 62; +55 new:
  gateway 21, sessions 13, extraction 15, sequences/HLC 8, RLS 6,
  minus 3 replaced old gateway tests). The final run was after the
  multi-item reference fix and the `trust_env=False` fix.
- Migration cycle on fresh SQLite:
  `DATABASE_URL=sqlite:////tmp/bmspro-p3-fresh.db .venv/bin/alembic upgrade head`
  → head `0004`; `downgrade -1` → `0003`; `upgrade head` → `0004`;
  `alembic current` = `0004 (head)`.
- Live uvicorn smoke (fresh SQLite DB, port 8126,
  `STORAGE_PATH=/tmp/bmspro-live-p3-storage`,
  `SECRET_KEY=test-secret-key-do-not-use-in-production`,
  `LOCAL_AI_BASE_URL=http://127.0.0.1:8899`,
  `AI_DEFAULT_PROVIDER=local`; the local endpoint was a tiny
  stdlib-only stub server returning canned OpenAI-compatible responses
  — a TEST STUB, not a real AI provider, labelled as such here):
  register → login → create project → upload `.txt` document →
  `POST /ai/analyse-document` → **202 completed, provider mode, 2
  requirements created `REQ-001` (performance) + `REQ-002` (safety),
  `ai_extracted=true`** → verify `REQ-001` → verified →
  `POST /projects/{id}/control-sequences/draft` → **202 completed,
  `ai_generated=true`, status `draft`** → approve → approved,
  `unverified: false` → HLC create → `HLC-001` created →
  `GET /ai/providers` → local healthy (latency 27 ms) → session usage →
  1 row, local/local-model, success, 180 tokens, cost 0.0 USD → audit →
  10 records, 4 `ai_call` → cross-org access (project / requirement /
  session / sequence as a second org's user) → **404** → unauthenticated
  → **401**. The stub script is `/tmp/bmspro-p3-stub.py` (not in the repo).
- Privacy-gate live check (second server, port 8127,
  `OPENAI_API_KEY=dummy-not-a-real-key` — a clearly fake placeholder,
  never a real key — `AI_DEFAULT_PROVIDER=openai`): `GET /ai/health` →
  openai `configured`, anthropic/gemini `not_configured`, local
  `configured`; `POST /ai/sessions` (generate_text, no consent, no
  per-request flag) → **422 `ai_authorisation_required`**, session
  `failed`, **usage rows for that session: 0** (zero provider calls).
  No authorised call was attempted — a live provider call with any key
  was never made.
- Secret grep (repo-wide, excluding `node_modules`, `.venv`, `.git`):
  patterns for `sk-…`, `sk-ant-…`, `AKIA…`, `ghp_…`, `xox…`, `AIza…` →
  **no matches** except the labelled fake string
  `sk-test-secret-xyz` in `tests/test_ai_sessions.py:223` (a test that
  asserts no key material appears in responses). `.env.example` contains
  placeholders only. The dummy key above was passed via shell env only
  and appears nowhere in the repo.

#### Frontend — sibling workstream (not this section)

The frontend worker builds the Phase 3 UI against the same API contract.
Notes it reported back for this section:

- `GET /ai/providers` returns an empty array when nothing is configured
  — that is the contract (see deviation 4 above), not a bug; use
  `GET /ai/health` for the `not_configured` view.
- `POST /ai/analyse-document` accepts an optional `task` field (see
  deviation 6 above).
- The frontend e2e spec's single-item extraction workaround is GONE:
  the coordinator reverted the spec to a multi-item document (3 bulleted
  requirements) after the backend fix (deviation 14) and the live
  `phase3.spec.ts` passes with it — see the coordinator reconciliation
  section below.

### What was NOT verified locally — needs CI / a Docker host

- **Postgres/RLS execution (T-11/T-12):** migration 0004 RLS SQL was
  verified against SQLite only (linearity + policy presence in the
  migration). Postgres execution, Docker Compose run, and the CI run
  were NOT verified locally (no Docker/Postgres in this VM).
- **No live provider call:** by design — no provider keys exist in this
  VM. OpenAI/Anthropic/Gemini adapters were verified only through
  labelled fakes in tests and the local stub in the live smoke. Never
  claim a live provider call works.
- **Playwright / frontend:** the sibling's scope; only backend checks
  were run here.
- **Phase 4 NOT started.**

### Phase 3 handover note (routing, fallback, disclaimer, numbers)

- **Routing table** (all values are deployment config; all unset by
  default — no provider hardcoded as default in code):
  explicit `provider`/`model` preference → per-task env override
  (`AI_ANALYSE_*` for analyse_document, `AI_STRUCTURED_*` for
  generate_structured_output, `AI_REVIEW_*` for
  review_engineering_requirements, `AI_EXPLAIN_*` for
  explain_engineering_issue) → `AI_DEFAULT_PROVIDER`/`AI_DEFAULT_MODEL`
  → provider's own default model (OpenAI `gpt-4o-mini`, Anthropic
  `claude-sonnet-4-5`, Gemini `gemini-2.0-flash`, local `local-model`).
  With all unset the gateway raises `NotConfiguredError`.
- **Fallback list:** `AI_FALLBACK_PROVIDERS` — empty by default (no
  fallback approved). At most one fallback attempt per task, only on a
  retryable (transient/rate_limited) failure after retries; the fallback
  call's usage row has status `fallback` on success, and the session
  records `provider`/`model` actually used + `fallback_used`.
- **Disclaimer:** "AI-generated engineering assistance. Verify before
  use. Do not deploy to live equipment."
- **Timeouts / retry:** 60s interactive / 180s document analysis / 10s
  health; max 3 attempts total; backoff `base * 2^(n-1) + uniform(0,
  0.5*base)`, base 1.0s; only transient/rate_limited retried.
- **Health-check interval:** 300s (`AI_HEALTH_CHECK_INTERVAL_SECONDS`);
  a provider is healthy only after 2 consecutive successes.
- **Quota:** 1000 AI calls/month/org by default
  (`AI_MONTHLY_CALL_QUOTA_PER_ORG`).
- **Cost:** estimates from the price table (USD), NULL when the
  provider/model price is unknown; local = 0.0.
- **Nothing was pushed to GitHub.** The local tree is ahead of
  `jasimcse25/bmspro` `main` (Phase 2, head `5bf7116`); pushing is the
  parent/coordinator's decision.

## Phase 3 — COMPLETE (coordinator reconciliation, 2026-12-09)

Md approved Phase 3 on 2026-12-09. Backend and frontend were built by
two workers and reconciled here. Phase 3 is complete against roadmap §5.
Nothing was pushed to GitHub by the workers; pushing is the parent's job.

### Frontend (Phase 3)

- `/ai` rebuilt on the real gateway API: provider health list (honest
  "No AI providers are configured" empty state), start-a-session form
  (task type, project/document pickers, optional provider preference,
  explicit `authorised_to_send_externally` checkbox with plain-language
  explanation), session list with polling + cancel, per-org usage/cost
  summary (cost labelled "estimate"). A 422
  `ai_authorisation_required` surfaces as an explicit consent prompt
  with a one-request authorise-and-retry button — never an auto-retry.
- `/ai/sessions/[id]` session detail: result, advisory findings,
  extraction summary, per-session usage/cost (owner/admin), fallback
  badge, cancel.
- `/projects/[id]/requirements`: list with filters, source-document
  link, category, AI-extracted badge + "Unverified — AI-generated,
  needs human review", verify/reject, edit/delete, "Extract from
  document" with local-vs-AI mode label, "Review requirements" with the
  explicit note that findings are advisory and do **not** change
  requirement status.
- `/projects/[id]/sequences`: SDS/SOO list (version + status),
  create/edit (approved versions cannot be edited in place), version
  history, new-version, human approve, AI draft endpoint, DRAFT banner.
- `/projects/[id]/hlc`: HLC list/create/edit linked to a control
  sequence + IO points, status/result updates; labelled "High-level
  check / logic record" with a note that the exact meaning of "HLC" is
  awaiting confirmation — no other expansion invented.
- Org AI consent toggle: `PATCH /organisations/{id}` with
  `ai_consent_external_providers` (owner/admin) already existed from
  Phase 1; the settings page already surfaced it — only explanatory
  copy was added.
- `lib/ai.ts` (labelling/polling helpers), `components/ai-labels.tsx`
  (shared badges/disclaimer/DRAFT banner). No page renders demo data
  as real.

### Roadmap §5 exit criteria — consolidated

| Criterion | Result |
|---|---|
| All six `IAiProvider` methods work through the gateway for at least one configured provider (integration-tested; test credentials only) | **MET with a labelled local stub** — all six methods run through the gateway against the local adapter (local stub endpoint in live smoke) and labelled fakes in tests. No live external provider call was made or claimed (no keys exist in this VM); a real-provider integration test still needs staging credentials. |
| Privacy gate tested: unauthorised external-provider send returns `422` and **no provider call is made** (asserted by a mock/spy, not just the status code) | **MET** — live check with a dummy key: 422 `ai_authorisation_required`, session failed, **0 usage rows** (zero provider calls). Unit tests also assert it via spy. |
| Structured output validated by Pydantic; an invalid provider response fails the session (does not store invalid data) | **MET** — task-flow structured output validated; invalid → session `failed`, nothing invalid stored. (Generic structured output is not Pydantic-validated — see backend deviations.) |
| Fallback works only for an approved fallback and is recorded as `fallback` in usage | **MET in tests** — approved-fallback-only, one fallback attempt, usage row `fallback`. Fallback list is empty by default (no fallback approved). |
| Every provider call creates a usage row with the correct provider/model/status/cost | **MET** — usage rows for success/failed/fallback/cancelled; live smoke: 1 row, success, 180 tokens, cost 0.0 USD. |
| AI output labelled unverified in API and UI; verifying/approving is a human action that records the reviewer | **MET** — API + UI carry `ai_generated`/`unverified`/disclaimer; verify/approve record `verified_by`/`approved_by` + timestamps. |
| Isolation suite extended to AI sessions (T-14 green) | **MET locally on SQLite** — cross-org project/requirement/session/sequence → 404 in live smoke; pytest 117 passed incl. isolation tests. RLS *execution* still not verified (no Postgres). |
| No provider credential exposed via any API, log, or frontend bundle (verified by a test/grep check in CI) | **MET by grep + test** — repo-wide secret grep clean except the labelled fake in a leakage test; no credential field exists in any API schema. |

### Coordinator's independent verification (2026-12-09, this VM)

| Command | Result |
|---|---|
| `apps/api: DATABASE_URL=sqlite:////tmp/bmspro-p3-coord.db .venv/bin/python -m pytest -q` | PASS — **117 passed**, 1 warning |
| `apps/api: alembic upgrade head / downgrade -1 / upgrade head` on a fresh SQLite DB | PASS — 0001→0002→0003→0004, head `0004`, reversible |
| `apps/web: npx tsc --noEmit` | PASS — exit 0 |
| `apps/web: npm run lint` | PASS — no warnings/errors |
| `apps/web: npm test` | PASS — 6 files, **57/57** (was 37/37; +20 AI tests) |
| `apps/web: npm run build` | PASS — 15 routes (4 new: `/ai/sessions/[id]`, `/projects/[id]/requirements`, `/sequences`, `/hlc`) |
| `apps/web: npx playwright test e2e/smoke.spec.ts` (backend stopped) | PASS — **7/7** |
| `apps/web: E2E_LIVE_API=1 npx playwright test e2e/phase3.spec.ts` (fresh SQLite, uvicorn :8000, production build) | PASS — **1/1**, with the spec reverted to a **multi-item** document (3 draft requirements extracted locally, 1 verified, AI draft refused 422 `provider_not_configured`, manual sequence DRAFT → approved, HLC created + result set) |
| `apps/web: npm run test:e2e:live` (auth + phase2 + phase3) | PASS — **3/3** |
| `apps/web: npx playwright test` (full suite, backend stopped) | PASS — **7 passed, 3 skipped** (live specs correctly skip without `E2E_LIVE_API=1`) |
| Secret grep over `apps/web/{app,lib,components,e2e}` | PASS — no matches |

### Remaining gaps / carry-overs (recorded, not hidden)

1. **Postgres/RLS execution, Docker Compose run, CI run: NOT verified**
   (no Docker/Postgres in this VM). Migration 0004 verified against
   SQLite only. Must be verified in CI / on a Docker host.
2. **No live external provider call** (no keys); adapters verified via
   labelled fakes + local stub only. **Default provider/model still
   unset** — no provider is hardcoded; Md must still choose the default
   provider/model and approved fallback list (config only, no code
   change needed).
3. **HLC exact expansion STILL UNCONFIRMED by Md.** Implemented per
   `DATABASE_SCHEMA.md` §7.3 as a high-level check/logic record. Needs
   Md's confirmation; if he revises the meaning, the table is revised
   by migration, not by silent reinterpretation.
4. Binary PDF/DOCX text extraction not implemented (422
   `no_extractable_text`); XLSX import, password reset, per-process
   rate limiter still open (Phase 2 carry-overs); `FORCE RLS` not
   enabled (Phase 6).
5. Privacy-gate 422 path could not be live-tested through the UI (it
   only triggers when an external provider is configured); covered by
   backend live check + unit tests only.
6. `.github/workflows/ci.yml` still cannot be pushed via the GitHub API
   (403 for workflow files) — it must be added via the GitHub web UI.
   No CI step change was needed in Phase 3.

## Phase 4 — COMPLETE (coordinator reconciliation, 2026-12-09)

Md approved Phase 4 on 2026-12-09 and answered the two open Phase 3
questions in the same message: **HLC = Hot Loop Check** and **default AI
provider = Gemini**. Both were applied FIRST (Step 0 below), then the
roadmap §6 scope (FAT/SFAT, SAT, HVAC templates, BACnet/Modbus offline
tools, reports). Backend and frontend were built by two workers and
reconciled here. Phase 4 is complete against roadmap §6 except for the
two recorded deviations (reports in-process, not Celery; no evidence
upload). Nothing was pushed to GitHub by the workers; pushing is the
parent's job.

### Step 0 — Md's two answers (applied first)

- **HLC = Hot Loop Check (confirmed by Md 2026-12-09).** New migration
  **0005** revises `hlc_records` in place (migration 0004 untouched):
  adds `outcome` (`pass`/`fail`/`partial`/`not_run`, default `not_run`),
  `performed_by` (FK users, SET NULL), `performed_at` (TIMESTAMPTZ);
  `result` stays the notes text. `check_type` allowlist is now Hot Loop
  Check types (`full_loop`, `input`, `output`, `interlock`, `alarm`,
  `other`); Phase 3 `logic`/`energy` dropped (no production data exists,
  so nothing is lost). A Hot Loop Check is a loop check performed with
  the control loop energised/live, verifying the full loop sensor/input
  → controller logic → actuator/output, including interlocks/alarms, for
  a control sequence, linked to its IO points. Docs updated:
  `DATABASE_SCHEMA.md` §7.3 + §15.4, `API_SPECIFICATION.md` §18. The
  "exact meaning of HLC is awaiting confirmation" note is removed
  everywhere (backend, frontend, docs). **HLC is CONFIRMED.**
- **Default AI provider = Gemini (confirmed by Md 2026-12-09).** Config
  only, NO key: `ai_default_provider="gemini"` in
  `app/core/config.py`, `AI_DEFAULT_PROVIDER=gemini` in `.env.example`.
  **No model hardcoded** — `AI_DEFAULT_MODEL` stays empty, so an unset
  model falls back to the Gemini adapter's built-in default
  **`gemini-2.0-flash`** (`app/ai/providers/gemini.py`). Fallback list
  stays empty (no approved fallback). `GET /api/v1/ai/health` now also
  returns `default_provider`. With no key the gateway still honestly
  reports Gemini `not_configured` and refuses AI work (422
  `provider_not_configured`). Docs updated:
  `AI_PROVIDER_ARCHITECTURE.md` §5.2 + §17/§17.1,
  `API_SPECIFICATION.md` §28. **Default-provider question: CLOSED
  (Gemini).** Default model + fallback list still open.

### Correction to an earlier phase — migration 0004 edited post-publication

A real-PostgreSQL migration check on 2026-12-09 found that migration
**0004 FAILED on PostgreSQL 16**: `psycopg.errors.DatatypeMismatch:
column "authorised_to_send_externally" is of type boolean but default
expression is of type integer`. Cause: 0004 used
`server_default=sa.text("0")` on four Boolean columns
(`ai_sessions.authorised_to_send_externally`,
`ai_sessions.fallback_used`, `requirements.ai_extracted`,
`control_sequences.ai_generated`) — SQLite tolerates `0` for booleans,
PostgreSQL does not. The four defaults were changed to
`sa.text("false")` in 0004, with a "CORRECTION 2026-12-09" paragraph in
the migration's docstring recording the edit and its reason. Editing
0004 is acceptable here because no production database exists yet (the
migration is published on GitHub but had never successfully run on
Postgres anywhere) — this is an explicit, recorded correction, not
silent history rewriting. All migrations 0001–0006 and all models were
grepped for the same `sa.text("0")`/`sa.text("1")` boolean-default
pattern: the four occurrences were the only ones (0005/0006 had none;
0002 already used the correct `sa.false()`); all other server defaults
were audited as Postgres-valid. After the fix, `alembic upgrade head`
runs cleanly on real PostgreSQL 16 (see coordinator verification
below).

### Backend (Phase 4)

- **Testing** (`app/models/testing.py`, `app/schemas/testing.py`,
  `app/api/v1/testing.py`): `test_cases` (discriminated by `test_type`
  fat/sfat/sat; SFAT = Site Factory Acceptance Test) + immutable
  `test_executions` + link tables `test_case_requirements`,
  `test_case_io_points`. Endpoints per API §19, plus the brief's
  extensions (recorded in §19.2): execution create accepts
  `step_results` (`[{step, result: pass|fail|skip|blocked, notes?}]`);
  `POST .../executions/{id}/sign-off` with `{role:
  "witness"|"approver"}` sets `witnessed_by`/`witnessed_at` or
  `approved_by`/`approved_at` to the current user — once per role
  (second → 409), only when the execution status is `passed` (else
  422). Test-case GET includes a `latest_execution` summary.
  Executions are immutable: no PATCH/DELETE route (both verified 405).
  Executions list uses cursor pagination per §19.2 (the one list
  endpoint not using the §3 page envelope). "Test plans" = the per-type
  grouping of test cases; NO separate `test_plans` table (recorded in
  `DATABASE_SCHEMA.md` §8).
- **HVAC** (`app/models/hvac.py`, `app/hvac/templates.py`,
  `app/api/v1/hvac.py`): `hvac_profiles` CRUD per API §20
  (`profile_type`: schedule/setpoint/operating_mode/other; `settings`
  JSON validated by the API). Templates are built-in code definitions
  (AHU, FCU, VAV, chiller plant, pump set) — NO `hvac_templates` DB
  table (recorded in `DATABASE_SCHEMA.md` §9.1). `GET
  /projects/{id}/hvac-templates` lists them; `POST
  .../hvac-templates/{key}/apply` creates, in ONE transaction, a system
  + equipment + IO points + hvac_profiles + one control-sequence SDS
  DRAFT, and returns their ids. Applying is explicit only, never
  automatic; created items are labelled template-derived (`template_key`
  in metadata JSON). A tag clash → 409 and NOTHING is created
  (transactional, tested). Small additive change: `IoPointRead` now
  exposes `metadata`, matching `SystemRead`/`EquipmentRead`.
- **BACnet/Modbus offline tools** (`app/models/protocols.py`,
  `app/core/protocol_validation.py`, `app/api/v1/protocols.py`):
  `bacnet_mappings` + `modbus_mappings` CRUD per API §21, CSV import
  (multipart, `{created, skipped, errors[]}`), CSV export (GET), and
  `POST .../validate` (JSON `{rows}` →
  `{total_rows, rows_with_issues, issues}`) for BOTH protocols.
  Validation: BACnet device/object instances ≥ 0, object_type allowlist
  (9 values incl. `other`), duplicate (device_instance, object_type,
  object_instance) → error; Modbus device_address 0–247, register_type
  allowlist, register_address ≥ 0, data_type allowlist (6 values),
  duplicate (device_address, register_type, register_address) → error.
  **No live network code anywhere**: no `socket`/`bacpypes`/`pymodbus`
  imports in the protocols modules, verified by an AST import-scan test
  (`test_no_live_network_client_in_protocols`).
- **Reports** (`app/models/report.py`, `app/api/v1/reports.py`):
  `reports` table + endpoints per API §30. Types `project_summary`,
  `io_list`, `test_summary`; lifecycle pending → processing →
  completed/failed; download returns a generated **CSV** for all three
  types; download is audited. Flat `GET /api/v1/reports/{id}` and
  `/download` routes added for org-level reports.
- **Migration 0006**: `test_cases`, `test_executions`,
  `test_case_requirements`, `test_case_io_points`, `hvac_profiles`,
  `bacnet_mappings`, `modbus_mappings`, `reports` — all
  organisation-scoped, RLS policies in the Postgres-only block,
  reversible, partial unique indexes declared in models too. Audit
  logging for all Phase 4 flows. Isolation tests extended to every new
  resource type.
- Version bumped to 0.5.0, schema 0006; 148 routes registered.

### Frontend (Phase 4)

- `/projects/[id]/tests`: test cases grouped by type (FAT / SFAT / SAT)
  with filters, create/edit form (ordered steps editor with
  add/remove/move, linked requirements + IO points), case detail with
  execution history (cursor pagination, "Load more", filter by status),
  "record execution" flow (status, per-step results editor matching the
  case's steps, notes, executed_at), witness/approver sign-off buttons
  on passed executions (409 → "already signed off", 422 → "only a
  passed execution can be signed off"). Executions are immutable — no
  edit UI. Execution statuses are `passed`/`failed` (not `pass`/`fail`);
  step results remain `pass`/`fail`/`skip`/`blocked`.
- `/projects/[id]/hvac`: hvac_profiles CRUD (settings JSON editor with
  validation) + template library (AHU, FCU, VAV, chiller plant, pump
  set); apply is an explicit button with a confirmation step and labels
  the created items as template-derived drafts until reviewed.
- `/projects/[id]/protocols`: BACnet and Modbus tabs; mappings CRUD, CSV
  template download (client-generated), file import with per-row error
  table, CSV export download, "Validate" action. States near the top:
  "Offline tools only — no live BACnet/Modbus connection. No device is
  scanned or contacted." Frontend grep confirms no `dgram`/`WebSocket`/
  `BACnetClient`/`ModbusClient`/socket usage in `app/`/`lib/`/
  `components/`; the page only calls the API via the proxy.
- `/projects/[id]/reports`: request form (name, report_type,
  parameters JSON), list with status badges, polls every 3s while any
  report is pending/processing, download button once completed, delete
  with confirm.
- Step 0 UI: HLC page is now "Hot Loop Check (HLC)" everywhere with the
  energised/live loop explainer; check types
  `full_loop`/`input`/`output`/`interlock`/`alarm`/`other`; outcome /
  performed-by (organisation-member select — `performed_by` is a user
  id, validated by the backend) / performed-at / notes shown. `/ai`
  shows "Default provider: Gemini · not configured — no API key, so no
  AI call is made · Default model: not set". Project-detail nav gained
  Tests, HVAC, Protocols, Reports cards; sidebar subtitle updated to
  "Phase 4 · FAT/SFAT/SAT, HVAC, offline protocols & reports".
- `lib/phase4.ts` (template-apply payload, settings JSON, step-results,
  protocol CSV helpers, HLC constants), `lib/api.ts` extended (Phase 4
  endpoints, HLC + AI-health schemas, cursor-page helper). No page
  renders demo data as real.

### Roadmap §6 exit criteria — consolidated

| Criterion | Result |
|---|---|
| A user can create FAT/SAT test cases, record executions (pass/fail/blocked), attach evidence, and see the execution history — with no execution editable after the fact | **MET except evidence.** Cases + executions + step results + sign-off implemented and live-tested; no PATCH/DELETE route for executions (405 verified). **Evidence upload is NOT implemented** (see gaps): the model has `evidence_storage_key` but no endpoint accepts an evidence file. |
| BACnet/Modbus mappings can be imported from a file, validated, and exported; invalid rows are reported per row | **MET** — CSV import/export/validate for both protocols, per-row errors; live spec covers BACnet import (valid + invalid rows) and validate. Modbus import/validate uses the same code path but was not exercised live (API-tested only). |
| No code path in this phase opens a live network connection to a device (verified by review + a test that asserts no socket/network client is constructed for BACnet/Modbus in the MVP path) | **MET** — backend AST import-scan test passes; frontend grep clean; protocol pages state "offline only". |
| Reports generate asynchronously and download correctly, scoped to the organisation | **PARTIAL — DEVIATION.** Reports generate and download correctly, org-scoped, audited — but **IN-PROCESS, not as async Celery jobs** (no Celery worker runs in this VM). Recorded honestly in API §30, the model docstring, and here. A real Celery worker is a deployment/Phase 6 item. Download link asserted visible in the live spec, not click-asserted. |
| Isolation suite extended to all new resource types and green | **MET locally on SQLite** — backend pytest 143 passed incl. cross-org 404 tests for every new resource type. RLS *execution* on Postgres: the RLS SQL now executes on real Postgres 16 (migration check), but RLS *enforcement* (non-superuser) is still NOT verified — see gaps. |

### Coordinator's independent verification (2026-12-09, this VM)

| Command | Result |
|---|---|
| `apps/api: .venv/bin/python -m pytest -q` (SQLite, per `tests/conftest.py`) | PASS — **143 passed**, 1 warning (was 117; +26 Phase 4 tests) |
| `apps/api: alembic upgrade head / downgrade -1 / upgrade head` on a fresh SQLite DB | PASS — 0001→0006, head `0006`, reversible |
| `apps/api: alembic upgrade head / downgrade -1 / upgrade head` on **real PostgreSQL 16.16** (fresh scratch DB `bmspro_p4coord`, dropped afterwards; `bmspro_dev` untouched) | PASS — 0001→0006 clean (this is the run that proves the 0004 boolean-default fix), head `0006`, 29 tables; `information_schema` confirms `ai_sessions.authorised_to_send_externally` is `boolean` with `column_default = false`; downgrade → 0005, upgrade → 0006 |
| `apps/web: npx tsc --noEmit` | PASS — exit 0 |
| `apps/web: npm run lint` | PASS — no warnings/errors |
| `apps/web: npm test` | PASS — 7 files, **75/75** (was 57/57; +18 phase4 tests) |
| `apps/web: npm run build` | PASS — 19 routes (was 15; + tests, hvac, protocols, reports) |
| `apps/web: npx playwright test` (backend stopped) | PASS — **8 passed, 4 skipped** (live specs correctly skip without `E2E_LIVE_API=1`) |
| `apps/web: E2E_LIVE_API=1 npx playwright test e2e/phase4.spec.ts` (fresh SQLite, uvicorn :8000, production build) | PASS — **1/1**: AHU template apply → FAT case → execution with step results → witness + approver sign-off → BACnet import valid+invalid rows → HLC Hot Loop Check with outcome + member tester + notes → report request + completed + Download |
| `apps/web: E2E_LIVE_API=1 npx playwright test e2e/auth.spec.ts e2e/phase2.spec.ts e2e/phase3.spec.ts` | PASS — **3/3** (no Phase 1–3 regression) |
| Secret grep (repo-wide, excl. `.venv`/`node_modules`/`.next`) | PASS — clean; no key committed |

### Remaining gaps / carry-overs (recorded, not hidden)

1. **PostgreSQL 16 is now installed on this VM and migrations 0001–0006
   ARE verified against it** (see verification table) — this replaces
   the Phase 0–3 "no Postgres in this VM" note for migrations. Still NOT
   verified on Postgres: **RLS enforcement** (all Postgres checks ran as
   the `postgres` superuser, which bypasses RLS; needs a non-superuser
   smoke run with the `bmspro` DB user's password, which is not recorded
   in the repo) and **pytest against Postgres** (the suite is SQLite-only
   by design in `tests/conftest.py`). Docker Compose run and CI run are
   still unverified (no Docker in this VM).
2. **Evidence upload for test executions: NOT implemented** (API + UI).
   The Phase 0 spec lists multipart `evidence_file?` on execution
   create; the model has `evidence_storage_key` but no endpoint accepts
   a file. Needs a follow-up (multipart execution create or a separate
   evidence-upload endpoint) or a recorded spec deviation.
3. **Reports generate in-process, not via Celery** (see exit criteria).
4. Modbus import/validate not exercised live (same code path as BACnet,
   API-tested only); report download link not click-asserted live.
5. `FORCE RLS` not enabled (Phase 6); no password reset; rate limiter
   per-process only; XLSX IO import missing; binary PDF/DOCX text
   extraction not implemented (Phase 2–3 carry-overs).
6. `.github/workflows/ci.yml` still cannot be pushed via the GitHub API
   (403 for workflow files) — it must be added via the GitHub web UI.
   No CI step change was needed in Phase 4.
7. **Permissions side effect (2026-12-09):** running the Postgres checks
   as OS user `postgres` required temporarily relaxing permissions under
   `apps/api`; they were restored from a snapshot, except the **setgid
   bit (02000) on pre-existing directories**, which this overlay
   filesystem silently strips on copy-up and cannot be re-applied from
   inside the mount. Functional impact is nil (rwx bits/ownership
   exact; only new-file group inheritance changes), but the bit may need
   restoring from outside this overlay mount if it matters.

## Phase 5 — NOT STARTED

Planned: Siemens/Desigo workspaces, graphics mapping, alarms, trends,
QA/QC, handover (`docs/IMPLEMENTATION_ROADMAP.md` §7). Phase 5 starts
only after the Phase 4 review passes. Nothing in Phase 5 has been built.

## Published to GitHub — Phase 2 (2026-12-09)

- **Phase 2 snapshot commit:** `fafed843630ce1fd7f04d14fefc2ed200f440117`
  (149 files, `.github/workflows/ci.yml` excluded — API 403 for workflow
  files, as in Phases 0–1). Verified on GitHub: migration `0003`,
  httpOnly-cookie proxy route, `IMPLEMENTATION_STATUS.md` present at that
  commit. Parent independently re-verified before pushing: backend pytest
  **62 passed**, Alembic head `0003`, frontend `tsc --noEmit` clean,
  Vitest **37/37**.

## Published to GitHub — Phase 3 (2026-12-09)

- **Phase 3 snapshot commit:** `f0a6a5c3ee55891457bd0a2cc0555213744836fd`
  (180 files, `.github/workflows/ci.yml` excluded — API 403 for workflow
  files, as in Phases 0–2). Verified on GitHub: migration `0004`,
  `IMPLEMENTATION_STATUS.md` present at that commit. Parent independently
  re-verified before pushing: backend pytest **117 passed**, Alembic head
  `0004`, frontend `tsc --noEmit` clean, Vitest **57/57**.

## Published to GitHub — Phase 4 (2026-12-09)

- **Phase 4 snapshot commit:** `9ad1bd7bb856d64946246894087869f1e90044ec`
  (208 files, `.github/workflows/ci.yml` excluded — API 403 for workflow
  files, as in Phases 0–3). Verified on GitHub: migration `0006`,
  `IMPLEMENTATION_STATUS.md` present at that commit. Parent independently
  re-verified before pushing: backend pytest **143 passed**, Alembic head
  `0006` on SQLite AND on real PostgreSQL 16.16 (scratch DB owned by the
  non-superuser `bmspro` user, 0001→0006 clean, 29 tables, boolean
  default confirmed `false` — this proves the 0004 fix), frontend
  `tsc --noEmit` clean, Vitest **75/75**.
