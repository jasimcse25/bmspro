# BMS Engineering Pro AI — Web frontend

Next.js 15 (App Router) + React 19 + TypeScript (strict) + Tailwind CSS 3.4.
UI primitives follow shadcn/ui conventions (hand-written, with `clsx` /
`tailwind-merge` / `class-variance-authority`). Data fetching uses TanStack
Query 5; the project IO table uses TanStack Table 8; API payloads are validated
with Zod 3.

> **Phase 4 — FAT/SFAT/SAT, HVAC templates, offline BACnet/Modbus tools and
> reports are live.** `/projects/:id/tests` manages test cases (FAT / SFAT /
> SAT) with ordered steps, linked requirements and IO points, immutable
> execution history and witness/approver sign-off; `/projects/:id/hvac`
> manages HVAC profiles (schedule/setpoint/operating-mode, JSON settings)
> plus the built-in AHU/FCU/VAV/chiller-plant/pump-set template library
> (applying a template creates template-derived drafts until reviewed);
> `/projects/:id/protocols` is the BACnet/Modbus offline tool (mappings
> CRUD, CSV template/import/export/validation — no live device connection,
> no device is scanned or contacted); `/projects/:id/reports` requests
> project-summary / IO-list / test-summary reports (async, poll for
> completion, download once completed). `/projects/:id/hlc` is now
> **Hot Loop Check (HLC)** — a loop check with the control loop
> energised/live, with outcome (pass/fail/partial/not run), tester and
> date.
>
> **Phase 5 — Siemens/Desigo offline workspaces, graphics, alarms,
> trends, QA/QC and handover are live.** `/projects/:id/siemens` and
> `/projects/:id/desigo` are offline workspaces (item lists, CRUD, CSV
> template/import/export/validation — no live Siemens ABT Site or Desigo
> CC connection, no device is contacted); `/projects/:id/graphics` maps
> graphic elements to IO points (stored-definition viewer, no rendering
> engine); `/projects/:id/alarms` manages alarm definitions with
> acknowledge/resolve and history; `/projects/:id/trends` ingests series
> (JSON/CSV), analyses them (min/max/mean/stddev, gaps, anomalies) and
> draws a plain-SVG chart; `/projects/:id/qa-qc` manages issues with the
> status lifecycle, comments and an "Explain with AI" action (labelled
> AI-generated, unverified — advisory only); `/projects/:id/handover`
> manages packages with backend-computed readiness, Mark ready and
> sign-off, plus JSON/CSV manifest downloads. `/ai` shows the gateway's
> configured default provider (**Gemini**, confirmed by Md 2026-12-09)
> from the health response — the provider now shows "configured" (a
> Gemini key is present server-side in local `apps/api/.env`), the
> default model is still unset in config, and provider health/model
> come from the API, never assumed; "configured" does not mean live
> generation works (see `IMPLEMENTATION_STATUS.md`, Phase 5 frontend
> section). No page renders demo data: when the API cannot be reached,
> pages show an honest error instead.
>
> **Phase 6 — subscriptions, deployment config, Edge Connector
> foundations and security overview are live.** `/billing` shows the
> current subscription (a 14-day trial is created lazily by the backend
> for organisations without one), usage vs quota (projects, IO points,
> AI calls, seats — quotas come from the usage response), and the plan
> catalogue (trial/starter/professional/enterprise, seeded limits) with
> change-plan and cancel flows. **No billing provider is connected**:
> the only provider is the labelled stub test-mode provider — no payment
> is taken and no card details are collected anywhere. `/deployment` is
> a read-only deployment-config view (GET /deployment-configs/current;
> 404 = no config recorded yet) showing references by name only, plus
> live edition/retention/API/AI health — secrets are never displayed.
> `/edge-connectors` registers connector identities (outbound-only,
> read-only by default, allowlist of `domain:action` tokens) and
> `/edge-connectors/[id]` shows last-seen/last-health, a manual health
> report action, health history from the audit log, and queued commands
> (stored as pending, never executed). **Foundations only — no live
> device connection exists.** `/admin/security` shows the documented
> RLS/isolation state (no security-status endpoint exists in the
> backend), the documented auth-hardening configuration, and the real
> append-only audit log (owner/admin only, paginated, filterable by
> action/resource type/user). No page renders demo data as real.
>
> **Token storage:** access + refresh tokens live in httpOnly cookies
> (`bmspro_access` / `bmspro_refresh`) set by the Next.js API proxy
> (`app/api/proxy/[...path]/route.ts`), which forwards them to FastAPI as
> `Bearer` headers. The browser never holds a token and nothing is kept in
> `localStorage` (`lib/tokens.ts` was deleted in Phase 2). Do not claim
> otherwise.

## Run

```bash
npm install
npm run dev        # http://localhost:3000
```

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Backend API base URL (used by the server-side proxy; the browser never calls it directly) |
| `API_BASE_URL` | (falls back to `NEXT_PUBLIC_API_URL`) | Backend API base URL for the proxy only; set this in production instead of the public variable |

Copy to `.env.local` to override, e.g.:

```bash
NEXT_PUBLIC_API_URL=http://localhost:8000
```

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Development server on :3000 |
| `npm run build` | Production build |
| `npm start` | Serve the production build on :3000 |
| `npm run lint` | ESLint (Next.js flat config) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest (unit tests in `lib/__tests__/`) |
| `npm run test:e2e` | Playwright smoke tests (`e2e/smoke.spec.ts`, no backend needed) |
| `npm run test:e2e:live` | Playwright live flows (`E2E_LIVE_API=1`, needs a running backend with a fresh DB — `e2e/auth.spec.ts` register → dashboard, `e2e/phase2.spec.ts` project + entities + document + IO import → dashboard counts, `e2e/phase3.spec.ts` AI gateway + requirements + SDS/SOO + HLC, `e2e/phase4.spec.ts` HVAC template + FAT test + execution + sign-off + BACnet import + HLC + report, `e2e/phase5.spec.ts` Siemens import + graphic + alarm + trend + QA/QC + handover sign-off, `e2e/phase6.spec.ts` billing trial → change plan → cancel + deployment view + Edge Connector register/health + security audit). Note: the register rate limit is 10/hour/IP per API process — restart the API before a full live run if many registrations already happened within the hour, or registration 429s will fail the specs. Also start the API with `GOOGLE_API_KEY=` (empty): the phase3/phase4 specs assert the no-provider-configured state, and a real key in `apps/api/.env` makes the /ai page honestly show Gemini configured instead. |

## Pages

- `/` — landing / marketing: hero, SaaS vs Enterprise Private Cloud, features
  (HVAC / BACnet / Modbus / FAT / SAT / SDS-SOO), stack, Phase 4 status
- `/login` — real sign-in + registration against the API through the proxy, with real error messages (429 gets a friendly "too many attempts" message)
- `/dashboard` — real counts from `GET /api/v1/dashboard/summary` + recent activity + live API health check; honest error when the API is unreachable
- `/projects` — live paginated projects + create-project form (owner/admin/engineer); `/projects/[id]` — detail + buildings/systems/equipment/controllers CRUD + paginated sortable/filterable IO table, with cards linking to requirements, sequences, Hot Loop Checks, test cases, HVAC, protocols, reports, Siemens, Desigo, graphics, alarms, trends, QA/QC and handover
- `/io-list` — live paginated IO points for the active organisation + CSV import/export/validation (CSV only)
- `/documents` — real document upload/list/download/revisions with duplicate detection; `/documents/[id]` — revision list, per-revision download, new revision, edit, delete
- `/ai` — gateway status: provider health from `GET /api/v1/ai/health` (all four providers) plus the configured default provider (Gemini) and default model (unset) from the same response; sessions list + start/cancel; usage/cost (owner/admin)
- `/projects/[id]/requirements` — requirements list with filters, verify/reject, extract-from-document, advisory review
- `/projects/[id]/sequences` — SDS/SOO control sequences with versions, AI drafts (DRAFT) and human approval
- `/projects/[id]/hlc` — Hot Loop Checks: full-loop / input / output / interlock / alarm checks linked to a sequence and IO points, with outcome, tester (organisation member), date and notes
- `/projects/[id]/tests` — FAT/SFAT/SAT test cases (ordered steps editor, linked requirements + IO points), case detail with immutable execution history (cursor pagination), record-execution flow with per-step results, witness/approver sign-off
- `/projects/[id]/hvac` — HVAC profiles CRUD (JSON settings editor) + built-in template library (AHU, FCU, VAV, chiller plant, pump set) with explicit-confirmation apply
- `/projects/[id]/protocols` — BACnet/Modbus offline tools: mappings CRUD, CSV template download, CSV import with per-row error table, CSV export, JSON validation; states plainly that no live connection exists
- `/projects/[id]/reports` — request project-summary / IO-list / test-summary reports, poll for completion, download once completed, delete
- `/projects/[id]/siemens` + `/projects/[id]/desigo` — offline workspaces: item lists (item_type/search filters), create/edit/delete, CSV template/import/export/validation with per-row errors; states plainly that no live Siemens ABT Site / Desigo CC connection exists
- `/projects/[id]/graphics` — graphics list + create/edit (definition JSON editor for elements with IO bindings), detail viewer listing mapped elements with IO tags + positions; backend 400 binding errors surfaced next to the form
- `/projects/[id]/alarms` — alarm definitions with acknowledge/resolve (state rules, 409 surfaced) and history view (state transitions + actor)
- `/projects/[id]/trends` — trend definitions + series table (cursor pagination, "Load more"), JSON/CSV ingest, Run analysis (min/max/mean/stddev, gaps, anomalies), plain-SVG chart
- `/projects/[id]/qa-qc` — issues with status lifecycle (incl. reopen moves), comments, "Explain with AI" (labelled AI-generated, unverified — advisory only; 422s surfaced honestly)
- `/projects/[id]/handover` — packages with checklist editor + linked documents, backend-computed readiness, Mark ready, owner/admin sign-off, manifest JSON/CSV downloads from the backend
- `/billing` — current subscription (lazy 14-day trial), usage vs quota (projects / IO points / AI calls / seats, quotas from the usage response), plan catalogue (trial/starter/professional/enterprise with seeded limits), change-plan + cancel flows (owner/billing_admin); test-mode banner — no billing provider is connected, no payment is taken, no card form exists
- `/deployment` — read-only deployment config (GET /deployment-configs/current; 404 = none recorded yet): edition, refs by name only, backup schedule/retention, plus live API/AI health and organisation edition/retention; secrets are never displayed
- `/edge-connectors` — Edge Connector foundations only: register a connector (name, allowlist of `domain:action` tokens, outbound-only, read-only by default) + list with last-seen/health; `/edge-connectors/[id]` — latest health, manual health-report action, health history from the audit log, queued commands (pending, never executed). No live device connection exists.
- `/admin/security` — RLS/isolation state (documented verification — no security-status endpoint exists), auth-hardening configuration (documented), and the real append-only audit log (owner/admin only, paginated, filterable by action/resource type/user id)
- `/settings` — live organisation settings + member list, invites and role changes from the API (owner/admin manage members; invites are recorded only — no email is sent)

## API client

`lib/api.ts` — typed client with Zod schemas. The browser calls the Next.js
proxy (`/api/proxy/...`), never FastAPI directly: the proxy attaches the
httpOnly-cookie access token as a `Bearer` header server-side (with one
refresh-token rotation retry on 401), `X-Organisation-Id` is an organisation
*selection* header only (never authentication), and errors are honest
(`ApiError` on non-2xx, network failure or schema mismatch — never silent
fallback data). All lists return the pagination envelope
(`{items, page, page_size, total_items, total_pages}`):

- `login()` / `register()` — `POST /api/v1/auth/login|register` via the proxy (tokens become httpOnly cookies; the returned session has no token fields)
- `logout()` — `POST /api/v1/auth/logout` (proxy clears the cookies)
- `getMe()` — `GET /api/v1/auth/me`
- `switchOrganisation()` — `POST /api/v1/auth/switch-organisation`
- `getHealth()` — `GET /api/v1/health`
- `getRootHealth()` — `GET /health`
- `getDashboardSummary()` — `GET /api/v1/dashboard/summary`
- `getOrganisations()` / `createOrganisation()` / `updateOrganisation()` — organisations
- `listMemberships()` / `inviteMember()` / `changeMemberRole()` / `removeMember()` / `listInvitations()` — memberships
- `getProjects()` / `createProject()` / `getProject()` — `GET|POST /api/v1/projects`
- `listBuildings()` / `createBuilding()` / `updateBuilding()` / `deleteBuilding()` (and the same for systems, equipment, controllers) — `/api/v1/projects/:id/...` collections with flat item routes
- `listDocuments()` / `getDocument()` / `uploadDocument()` / `uploadRevision()` / `updateDocument()` / `deleteDocument()` — documents (multipart upload, 25 MB, MIME allowlist; 409 `duplicate_document` carries `details.existing_document_id`)
- `getIoPoints()` / `getIoPointsForProject()` / `createIoPoint()` — `GET /api/v1/io-points` and `/api/v1/projects/:id/io-points`
- `importIoPoints()` / `exportIoPoints()` / `validateIoPoints()` / `getIoTemplateUrl()` — IO CSV import (CSV only), export and JSON validation
- `getAiHealth()` — `GET /api/v1/ai/health` (per-provider configured/not_configured, `default_provider`, `default_model`)
- `listTestCases()` / `createTestCase()` / `getTestCase()` / `updateTestCase()` / `deleteTestCase()` — `GET|POST /api/v1/projects/:id/test-cases` (envelope pagination; create takes no `status`, PATCH takes no `test_type`/`reference` — the real backend rejects both with 400)
- `listTestExecutions()` / `createTestExecution()` / `getTestExecution()` / `signOffTestExecution()` — executions (cursor pagination `{items, next_cursor}`; statuses `not_run`/`in_progress`/`passed`/`failed`/`blocked`/`skipped`; step results `pass`/`fail`/`skip`/`blocked`; sign-off role `witness`|`approver`)
- `listHvacProfiles()` / `createHvacProfile()` / `getHvacProfile()` / `updateHvacProfile()` / `deleteHvacProfile()` — HVAC profiles (item routes are flat `/hvac-profiles/:id`); `listHvacTemplates()` / `applyHvacTemplate()` — template library + apply
- `listBacnetMappings()` / `createBacnetMapping()` / … (and the same for Modbus) — mappings (item routes are flat `/bacnet-mappings/:id` / `/modbus-mappings/:id`); `importProtocolMappings()` / `getProtocolExportUrl()` / `validateProtocolMappings()` — CSV import/export/JSON validation
- `listReports()` / `createReport()` / `getReport()` / `getReportDownloadUrl()` / `deleteReport()` — reports (create returns 202, status `pending`)
- `listWorkspaceItems()` / `createWorkspaceItem()` / `getWorkspaceItem()` / `updateWorkspaceItem()` / `deleteWorkspaceItem()` / `importWorkspaceItems()` / `getWorkspaceExportUrl()` / `validateWorkspaceItems()` — Siemens/Desigo items (`/api/v1/projects/:id/siemens-items|desigo-items`; item routes are flat `/siemens-items/:id` / `/desigo-items/:id`; import returns `{created, skipped, errors}`)
- `listGraphics()` / `createGraphic()` / `getGraphic()` / `updateGraphic()` / `deleteGraphic()` — graphics (item routes are flat `/graphics/:id`)
- `listAlarms()` / `createAlarm()` / `getAlarm()` / `updateAlarm()` / `deleteAlarm()` / `acknowledgeAlarm()` / `resolveAlarm()` / `listAlarmHistory()` — alarms (acknowledge only from `active`, resolve from `active`/`acknowledged`, illegal → 409; history is `GET .../alarms/:id/history`)
- `listTrends()` / `createTrend()` / `getTrend()` / `updateTrend()` / `deleteTrend()` / `listTrendSeries()` / `ingestTrendSeries()` / `analyseTrend()` — trends (series are cursor-paginated `{items, next_cursor}`; analyse returns the analysis directly, incl. `stddev`, `bad_quality_count`, `gaps`, `anomalies` with `reason`)
- `listQaIssues()` / `createQaIssue()` / `getQaIssue()` / `updateQaIssue()` / `deleteQaIssue()` / `listQaComments()` / `createQaComment()` — QA/QC issues + comments (comments use `text`; PATCH takes no `reference`)
- `listHandoverPackages()` / `createHandoverPackage()` / `getHandoverPackage()` / `updateHandoverPackage()` / `deleteHandoverPackage()` / `signOffHandoverPackage()` / `getHandoverManifestUrl()` / `getHandoverManifestCsvUrl()` — handover (readiness is inline on the package GET as `readiness: {ready, missing}`; sign-off needs status `ready`)
- `listPlans()` / `getSubscription()` / `createSubscription()` / `changePlanSubscription()` / `cancelSubscription()` / `getBillingUsage()` — billing (`/api/v1/billing`; plans are a bare array of flat rows `{id, key, name, description, seats, max_projects, max_io_points, ai_calls_per_month}`; subscriptions carry `plan_key` and `billing_provider: "stub"`; create/change-plan bodies carry `plan_key`; GET /subscriptions lazily creates a 14-day trial; usage returns quotas directly)
- `getDeploymentConfig()` — deployment config (`GET /api/v1/deployment-configs/current`; 404 = none recorded yet; values are references by name only)
- `listEdgeConnectors()` / `registerEdgeConnector()` / `getEdgeConnector()` / `reportEdgeConnectorHealth()` / `listEdgeConnectorCommands()` — Edge Connectors (`/api/v1/edge-connectors`; page envelope for lists; create body `{name, outbound_only, read_only, allowlist}`; health is a POST that records `last_seen_at` + `last_health`; commands are stored as `pending`, never executed)
- `listAudit()` / `getAudit()` — audit log (`GET /api/v1/audit`, owner/admin only, page envelope, filters `action` / `resource_type` / `resource_id` / `user_id`). There is no `/api/v1/security/status` endpoint in the backend — the security page shows the documented RLS statement instead (see `lib/phase6.ts`).

`lib/phase6.ts` — pure helpers with Vitest coverage: plan key/name/limit resolution (flat plan fields), usage percent/state/quota labels, `isNotFoundError` / `isForbiddenError`, deployment-config display values (secret-like keys masked, `*_ref` names shown), connector health labels, audit filter query builder, `isHealthReportAudit`, and the documented auth-hardening + RLS statements (`AUTH_HARDENING_ITEMS`, `RLS_DOCUMENTED_STATEMENT`).

`lib/phase5.ts` — pure helpers with Vitest coverage: workspace CSV templates + row parsing, graphic definition parsing, alarm state rules + severity rank, trend series CSV/JSON parsing + anomaly/gap formatters, QA/QC transition map, handover checklist parse/render + missing-item formatter.

`lib/phase4.ts` — pure helpers with Vitest coverage: HVAC template-apply payload, settings-JSON parsing, step-results building, BACnet/Modbus CSV templates + client-side row validation (columns mirror the backend: `io_point_id,device_instance,object_type,object_instance,object_name` / `io_point_id,device_address,register_type,register_address,data_type`).

No secrets or real credentials are stored in this app.
