# BMS Engineering Pro AI — Implementation Roadmap

| Field | Value |
|---|---|
| **Date** | 2026-12-09 |
| **Status** | Phase 0 — Architecture |
| **Version** | 0.1.0 (Phase 0) |
| **Companion docs** | `FINAL_ARCHITECTURE.md` (product/stack), `DATABASE_SCHEMA.md`, `API_SPECIFICATION.md`, `TENANT_SECURITY_DESIGN.md`, `AI_PROVIDER_ARCHITECTURE.md`, `DEPLOYMENT_ARCHITECTURE.md` |

> This roadmap is the plan of record for Phases 0–6. Each phase has a scope, deliverables, and **exit criteria**. A phase is not complete until its exit criteria are met and evidenced. **There is an explicit approval gate after Phase 0 before Phase 1 starts** (see §1).

---

## Table of Contents

1. [Approval Gate After Phase 0](#1-approval-gate-after-phase-0)
2. [Phase 0 — Repository, Architecture, and Documentation](#2-phase-0--repository-architecture-and-documentation)
3. [Phase 1 — Monorepo, Auth, Organisations, and Tenant Isolation](#3-phase-1--monorepo-auth-organisations-and-tenant-isolation)
4. [Phase 2 — Dashboard, Projects, Documents, IO, and Validation](#4-phase-2--dashboard-projects-documents-io-and-validation)
5. [Phase 3 — AI Gateway, Document and Requirement Extraction, SDS/SOO, HLC](#5-phase-3--ai-gateway-document-and-requirement-extraction-sdssoo-hlc)
6. [Phase 4 — FAT/SFAT, SAT, HVAC, BACnet and Modbus Offline Tools](#6-phase-4--fatsfat-sat-hvac-bacnet-and-modbus-offline-tools)
7. [Phase 5 — Siemens and Desigo Workspaces, Graphics, Alarms, Trends, QA/QC, Handover](#7-phase-5--siemens-and-desigo-workspaces-graphics-alarms-trends-qaqc-handover)
8. [Phase 6 — Subscriptions, Enterprise Deployment Automation, Edge Foundations, Security and Performance Testing, Production](#8-phase-6--subscriptions-enterprise-deployment-automation-edge-foundations-security-and-performance-testing-production)
9. [Cross-Phase Rules](#9-cross-phase-rules)
10. [Risks and Mitigations](#10-risks-and-mitigations)

---

## 1. Approval Gate After Phase 0

**No Phase 1 work starts until this gate is passed.** The gate is a review, not a formality.

### 1.1 Gate inputs

- The seven Phase 0 documents in `~/workspace/bmspro/docs/` (this file plus the six companions).
- The repository root files owned by the parent (`README.md`, `IMPLEMENTATION_STATUS.md`) — for context, not for approval in this gate.
- Answers (or explicit deferrals with an owner and date) to the open questions in `FINAL_ARCHITECTURE.md` §18:
  1. Auth provider: in-house JWT vs. identity provider.
  2. S3 provider for SaaS (managed cloud vs. self-hosted MinIO-compatible).
  3. AI default provider/model per task and approved fallback list (may be deferred to Phase 3, but the *deferral* must be recorded).
  4. Exact meaning of "HLC" and confirmation that `hlc_records` matches it.
  5. Billing provider (may be deferred to Phase 6, but the deferral must be recorded).
  6. Enterprise data-residency regions/hosters offered at launch.

### 1.2 Gate checks

- [ ] Stack versions are confirmed as the pinned baseline (`FINAL_ARCHITECTURE.md` §3) and are mutually resolvable (or a minimal adjustment is recorded).
- [ ] The seven documents are mutually consistent: no contradictions on stack, editions, security, AI interface, endpoints, or tables. Any discrepancy found is fixed in the documents before approval.
- [ ] The edition model (one codebase, config + entitlements, no fork) is understood and accepted.
- [ ] The security model (server-side isolation, RLS, RBAC, isolation tests) is accepted, including that the interim `X-Organisation-Id` header is dev-only and temporary.
- [ ] The AI rules are accepted: central gateway, `IAiProvider` six methods, privacy gate, human-review disclaimer, no AI control logic to live equipment.
- [ ] The non-goals are accepted: no microservices, no on-premises in the MVP, no live network operations, no claimed Siemens ABT Site / Desigo CC integration, no Edge Connector implementation before Phase 6 foundations.
- [ ] Hosting choice (or an explicit deferral with a decision date) is recorded for SaaS and for the first Enterprise deployment.

### 1.3 Gate outcome

- **Approved:** record the approval (who, when) in `IMPLEMENTATION_STATUS.md` at the repository root, then start Phase 1.
- **Approved with changes:** list the changes, apply them to the Phase 0 documents, re-check consistency, then start Phase 1.
- **Not approved:** Phase 1 does not start. The blocking issues are listed with owners and a re-review date.

---

## 2. Phase 0 — Repository, Architecture, and Documentation

**Status:** In progress (this document set is the deliverable).

### Scope

- Create the repository structure (parent-owned root files) and the `docs/` folder.
- Write the seven Phase 0 architecture documents (this set).
- Fix the product model, pinned stack, module map, edition model, data model, API contract, security design, AI gateway design, deployment topology, and phased roadmap — all mutually consistent.

### Deliverables

- [ ] `docs/FINAL_ARCHITECTURE.md`
- [ ] `docs/DATABASE_SCHEMA.md`
- [ ] `docs/API_SPECIFICATION.md`
- [ ] `docs/TENANT_SECURITY_DESIGN.md`
- [ ] `docs/AI_PROVIDER_ARCHITECTURE.md`
- [ ] `docs/DEPLOYMENT_ARCHITECTURE.md`
- [ ] `docs/IMPLEMENTATION_ROADMAP.md` (this file)
- [ ] Repository root `README.md` and `IMPLEMENTATION_STATUS.md` (parent-owned; outside `docs/`)

### Exit criteria

- All seven documents exist, are dated 2026-12-09, carry "Phase 0" status, and cross-reference each other without contradiction.
- No secrets, no fake claims about verified integrations, and no live-network or on-premises promises in any document.
- The Phase 0 approval gate (§1) is passed.

### Gate

**→ Phase 0 approval gate (§1) before Phase 1.**

---

## 3. Phase 1 — Monorepo, Auth, Organisations, and Tenant Isolation

### Scope

- Set up the monorepo exactly as laid out in `FINAL_ARCHITECTURE.md` §5 (`apps/web`, `apps/api`, `packages/shared`, `docker/`, `.github/workflows/`, `scripts/`).
- Lock the pinned stack versions in lockfiles; record any minimal adjustment and the reason.
- Implement real JWT auth (per the gate decision on auth provider), sessions, and the `identity` module.
- Implement organisations, memberships, roles, and entitlements (database + API).
- Implement the core plumbing: config, DB session + RLS variable, error envelope, pagination, structured logging, health endpoints.
- Implement the initial Alembic migration (extensions, enums, core tables, RLS policies).
- Implement Docker Compose (reference topology in `DEPLOYMENT_ARCHITECTURE.md` §2) and the PR CI pipeline.
- **Remove interim-mode acceptance outside dev** (the `X-Organisation-Id` header must not authenticate in staging/production).

### Deliverables

- Monorepo with working `docker compose up` (postgres:16, redis:7, api, web, nginx, worker).
- `identity` and `organisations` modules with full CRUD + RBAC (per `API_SPECIFICATION.md` §§6–8).
- Alembic initial migration + RLS policies.
- CI pipeline (lint, typecheck, unit/integration tests, migration check, Docker build).
- `.env.example` with every variable in `DEPLOYMENT_ARCHITECTURE.md` §4.
- Tenant-isolation test suite (`TENANT_SECURITY_DESIGN.md` §9) — all 18 test cases (T-01–T-18) implemented for the resource types that exist in Phase 1, with the suite structured so new resource types add their cases in later phases.

### Exit criteria

- [ ] `docker compose up` brings up a healthy stack; `/health` and `/api/v1/health` return `200`.
- [ ] A user can register, log in (JWT), create an organisation, invite a member, and change a role — via the API and the web UI.
- [ ] Unauthenticated requests to tenant endpoints return `401`.
- [ ] The full isolation suite is green in CI (including RLS tests T-11/T-12).
- [ ] Interim header is disabled outside dev (evidenced by a test + config check).
- [ ] No secret is in the repo; lockfiles are committed.
- [ ] `DATABASE_SCHEMA.md` and `API_SPECIFICATION.md` are updated for any Phase 1 deviation, with the reason recorded.

### Gate

Phase 1 review: demo the auth + org + isolation flow; confirm the isolation suite is green before Phase 2 starts.

---

## 4. Phase 2 — Dashboard, Projects, Documents, IO, and Validation

### Scope

- Dashboard (organisation/project overview: counts, recent activity, open issues, test summary — per `API_SPECIFICATION.md` §9 `summary`).
- Project management: projects, buildings, systems (full CRUD + API + UI).
- Document management: documents, revisions, upload/download (multipart, SHA-256 duplicate detection, tenant-prefixed storage), document list/detail UI.
- IO engineering: equipment, controllers, IO points (CRUD, bulk CSV/Excel import, export, validation endpoint), point-list UI (TanStack Table).
- Validation: IO point-list validation (duplicate tags, missing controller/equipment, invalid signal/unit combinations).
- Audit logging for document upload/download, exports, and project mutations.
- Rate limits on auth endpoints.

### Deliverables

- `projects`, `documents`, `io_engineering` modules (backend + frontend).
- Dashboard page.
- IO import/export/validate flows (API + UI).
- Extended isolation tests for every new resource type (T-01–T-18 pattern).
- Upload validation (MIME allowlist, size limit) and export scoping.

### Exit criteria

- [ ] A user can create a project, add buildings/systems/equipment/controllers/IO points, upload a document, and see it on the dashboard — end to end in the browser.
- [ ] Duplicate file upload returns `409 duplicate_document` with the existing document id.
- [ ] IO import reports per-row errors without failing the whole file; export contains only the active organisation's rows.
- [ ] IO validation returns the expected issues for a deliberately invalid point list (test fixture).
- [ ] Isolation suite still green, extended to the new resource types.
- [ ] Playwright smoke tests cover the dashboard, project creation, document upload, and IO list.

### Gate

Phase 2 review: end-to-end demo + isolation suite + smoke tests green before Phase 3.

---

## 5. Phase 3 — AI Gateway, Document and Requirement Extraction, SDS/SOO, HLC

### Scope

- Build the AI gateway exactly as specified in `AI_PROVIDER_ARCHITECTURE.md`: `IAiProvider` (all six methods), four adapters (OpenAI, Anthropic, Gemini, optional local), orchestration service (routing, privacy gate, validation, retry/timeout, fallback, usage/cost, health, cancellation).
- Fix the provider/model routing table and the approved fallback list in deployment config; record them in the Phase 3 handover note.
- AI sessions API (`API_SPECIFICATION.md` §28) + UI (sessions list, session detail, provider health).
- Document analysis: `analyse_document` → extraction into requirements (with `ai_extracted=true`, `ai_session_id` linked, human review required).
- Requirement review: `review_engineering_requirements` → advisory findings (does not change requirement status).
- SDS/SOO: control sequences (create, version, approve) + AI drafting (labelled `ai_generated`, human approval required).
- HLC records (per the gate-confirmed definition).
- AI usage/cost display (per session + per organisation) and quota enforcement.

### Deliverables

- `ai` module (gateway + adapters + orchestration) with unit/integration/isolation/cost tests (`AI_PROVIDER_ARCHITECTURE.md` §16).
- `requirements`, `sds_soo`, `hlc` modules (backend + frontend).
- Requirement extraction and review flows (API + UI), with the human-review step.
- Phase 3 handover note recording: routing table, fallback list, disclaimer wording, timeout/retry numbers, health-check interval.

### Exit criteria

- [ ] All six `IAiProvider` methods work through the gateway for at least one configured provider (integration-tested; test credentials only).
- [ ] Privacy gate tested: an unauthorised external-provider send returns `422` and **no provider call is made** (asserted by a mock/spy, not just by the status code).
- [ ] Structured output is validated by Pydantic; an invalid provider response fails the session (does not store invalid data).
- [ ] Fallback works only for an approved fallback and is recorded as `fallback` in usage.
- [ ] Every provider call creates a usage row with the correct provider/model/status/cost.
- [ ] AI output is labelled unverified in the API and the UI; verifying/approving is a human action that records the reviewer.
- [ ] Isolation suite extended to AI sessions (T-14 green).
- [ ] No provider credential is exposed via any API, log, or frontend bundle (verified by a test/grep check in CI).

### Gate

Phase 3 review: AI demo (document → requirements → review) + privacy-gate evidence + cost/usage evidence before Phase 4.

---

## 6. Phase 4 — FAT/SFAT, SAT, HVAC, BACnet and Modbus Offline Tools

### Scope

- Testing: test cases and executions for FAT, SFAT, and SAT (`test_type` discriminator), including evidence upload and execution history (immutable).
- HVAC profiles (schedules, setpoints, operating modes) — engineering data only.
- BACnet offline tools: mapping CRUD, file import/export, validation. **No live BACnet traffic.**
- Modbus offline tools: mapping CRUD, file import/export, validation. **No live Modbus traffic.**
- Reporting: first reports (project summary, IO list, test summary) as async Celery jobs with download.

### Deliverables

- `testing` (FAT/SFAT, SAT), `hvac`, `protocols` (BACnet, Modbus), and `reporting` modules (backend + frontend).
- Offline import/export file formats documented (columns, validation rules) in the module's README or in `API_SPECIFICATION.md` (updated in this phase).

### Exit criteria

- [ ] A user can create FAT/SAT test cases, record executions (pass/fail/blocked), attach evidence, and see the execution history — with no execution editable after the fact.
- [ ] BACnet/Modbus mappings can be imported from a file, validated, and exported; invalid rows are reported per row.
- [ ] No code path in this phase opens a live network connection to a device (verified by review + a test that asserts no socket/network client is constructed for BACnet/Modbus in the MVP path).
- [ ] Reports generate asynchronously and download correctly, scoped to the organisation.
- [ ] Isolation suite extended to all new resource types and green.

### Gate

Phase 4 review: testing + offline-tools demo + "no live network" evidence before Phase 5.

---

## 7. Phase 5 — Siemens and Desigo Workspaces, Graphics, Alarms, Trends, QA/QC, Handover

### Scope

- Siemens workspace: `siemens_items` (project data organisation, offline artefacts). **No native Siemens ABT Site integration is claimed or built unless a real integration has been verified and documented — if it has not, the workspace ships as data organisation only.**
- Desigo CC workspace: `desigo_items` (same rule — no native Desigo CC integration is claimed unless verified and documented).
- Graphics: graphic definitions, bindings to IO points, status lifecycle.
- Alarm management: definitions, acknowledge/resolve, state history via audit.
- Trend analysis: trend definitions, series ingest (bulk JSON / CSV), series listing (cursor pagination), analysis (min/max/mean, anomaly flags).
- QA/QC: issues, assignment, status lifecycle, linkage to IO/equipment/test cases.
- Handover: packages, checklists, linked documents, sign-off.
- AI `explain_engineering_issue` wired into QA/QC (advisory, labelled unverified).

### Deliverables

- `siemens`, `desigo`, `graphics`, `alarms`, `trends`, `qa_qc`, `handover` modules (backend + frontend).
- Trend analysis + series ingest.
- Handover sign-off flow.

### Exit criteria

- [ ] Each new module is usable end to end (create → list → detail → update → soft-delete) with the correct RBAC.
- [ ] Trend series ingest + analysis work for a fixture dataset; cursor pagination is correct.
- [ ] Handover sign-off records the signer and timestamp and is audited.
- [ ] No Siemens/Desigo UI copy, endpoint description, or document claims a native integration works. (Verified by a docs/UI copy check in the phase review.)
- [ ] Isolation suite extended to all new resource types and green.
- [ ] Playwright E2E covers the critical flows added in this phase.

### Gate

Phase 5 review: full-lifecycle demo (project → IO → test → QA → handover) + integration-claim check before Phase 6.

---

## 8. Phase 6 — Subscriptions, Enterprise Deployment Automation, Edge Foundations, Security and Performance Testing, Production

### Scope

- **Subscriptions / billing:** plans catalogue, subscription create/change/cancel, usage summary, entitlement enforcement wired to billing (payment provider integration — per the gate decision on billing provider; no card data is stored in this database).
- **Enterprise deployment automation:** repeatable per-customer deployment (dedicated DB, bucket, Redis, AI credentials, backup/retention) from the same images — scripted / templated, not manual per customer. Deployment runbook + rotation procedures.
- **Edge foundations (only):** design and scaffolding for the future Edge Connector (outbound-only TLS, read-only by default, allowlists, audit) — **no live network operations, no device control, no connector release** in this phase. Foundations means: the audit `actor_type='edge_connector'` is reserved (not emitted), the API surface the connector will use is identified, and the design is documented. Building the connector itself is a later phase.
- **Security testing:** full security review, penetration-style isolation re-test (the §9 suite plus manual review), dependency audit, production hardening (headers, HSTS, TLS, rate limits), incident runbook.
- **Performance testing:** load test of the critical paths (list endpoints, document upload, AI session creation) against staging; fix the worst bottlenecks; record the results and the limits.
- **Production:** SaaS production deployment + first Enterprise deployment (if a customer is ready), backup/restore test (including an Enterprise restore), monitoring/alerting live.

### Deliverables

- `billing` module completed (backend + frontend) + payment provider integration.
- Enterprise deployment automation (scripts/templates + runbook).
- Edge foundations design note (in `docs/` or the repo, as a new document — not by editing the Phase 0 documents' roadmap claims).
- Security review report + incident runbook.
- Performance test report.
- Production deployment (SaaS) + backup/restore evidence.

### Exit criteria

- [ ] Subscription lifecycle works end to end (trial → active → cancel) in staging with the real payment provider (test mode).
- [ ] An Enterprise deployment can be provisioned from automation (dedicated DB/bucket/credentials) and passes the isolation suite.
- [ ] Backup/restore tested for SaaS and for one Enterprise deployment (evidence recorded).
- [ ] Security review complete with no open critical/high findings (or each has an accepted risk record with an owner and date).
- [ ] Performance test results recorded; the system meets the agreed limits (record the numbers — do not claim a limit that was not measured).
- [ ] Incident runbook exists and has been walked through once.
- [ ] On-premises is **not** delivered in this phase (future only — see `FINAL_ARCHITECTURE.md` §2.2). Any on-premises request is logged as future work, not built here.

### Gate

**Production go-live gate:** product + security + operations sign-off, with the evidence above, before the SaaS production launch and before the first Enterprise go-live.

---

## 9. Cross-Phase Rules

1. **One phase at a time.** A phase's exit criteria are met before the next phase starts. If a criterion cannot be met, the phase is not complete — record the exception, its owner, and its date; do not silently carry it forward.
2. **Docs follow code.** Any deviation from a Phase 0 document is recorded in that document (or in `IMPLEMENTATION_STATUS.md` at the root) in the same change, with the reason. Undocumented drift is a defect.
3. **Isolation suite grows every phase.** Every new resource type adds its T-01–T-18 cases. The suite is green on `main` at all times.
4. **No phase introduces a live network path, a native Siemens/Desigo integration claim, or an on-premises deliverable** unless that phase's scope explicitly says so and the claim is verified. Phases 0–6 do not.
5. **AI rules are invariant.** The gateway, privacy gate, and human-review rule apply from Phase 3 onward and are never weakened for speed.
6. **Migrations are linear and tested** (see `DATABASE_SCHEMA.md` §16) in every phase.
7. **Security review at every gate**, not only in Phase 6.

---

## 10. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Tenant-isolation bug leaks data between organisations | Isolation suite (T-01–T-18) in CI on every PR; RLS as defence-in-depth; Phase 6 re-test. |
| AI provider sends confidential content without authorisation | Privacy gate (§7 of `AI_PROVIDER_ARCHITECTURE.md`) tested before any external call is enabled; gate failure = no call. |
| AI output mistaken for approved engineering | Human-review labelling + approval actions; no AI-to-equipment path exists. |
| Scope creep (live integrations, on-premises, microservices) | Non-goals in `FINAL_ARCHITECTURE.md` §16; gates check scope at every phase. |
| Stack version incompatibility | Phase 1 lockfile verification; minimal recorded adjustments only. |
| Provider model retirement / price change | Config-driven routing + price table; gateway fails clearly rather than silently substituting. |
| Enterprise deployment drift (per-customer code/config) | One codebase; deployment automation in Phase 6; same migrations everywhere. |
| Backup never tested | Quarterly restore test from Phase 6; restore is an exit criterion, not an aspiration. |

---

*End of IMPLEMENTATION_ROADMAP.md — Phase 0, 2026-12-09.*
