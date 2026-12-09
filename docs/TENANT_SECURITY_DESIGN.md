# BMS Engineering Pro AI — Tenant Security Design

| Field | Value |
|---|---|
| **Date** | 2026-12-09 |
| **Status** | Phase 0 — Architecture |
| **Version** | 0.1.0 (Phase 0) |
| **Companion docs** | `FINAL_ARCHITECTURE.md` (product/stack), `DATABASE_SCHEMA.md` (tables, RLS notes), `API_SPECIFICATION.md` (endpoints, auth contract), `AI_PROVIDER_ARCHITECTURE.md` (AI privacy gate), `DEPLOYMENT_ARCHITECTURE.md` (deployment isolation) |

> **Core rule, stated once and binding everywhere:** tenant isolation is enforced **server-side** — by authentication, organisation resolution, RBAC, application-level `organisation_id` filtering, and Postgres Row-Level Security (RLS) as defence-in-depth. **Never frontend-only filtering.** The frontend may hide or filter for display; it is never the isolation mechanism.

---

## Table of Contents

1. [Threat Model](#1-threat-model)
2. [Isolation Principles](#2-isolation-principles)
3. [RBAC — Roles and Permissions](#3-rbac--roles-and-permissions)
4. [Row-Level Security (RLS)](#4-row-level-security-rls)
5. [Authentication and Session Handling](#5-authentication-and-session-handling)
6. [Storage Isolation](#6-storage-isolation)
7. [Audit Logging](#7-audit-logging)
8. [Enterprise Private Cloud — Deployment-Level Isolation](#8-enterprise-private-cloud--deployment-level-isolation)
9. [Tenant-Isolation Test Plan](#9-tenant-isolation-test-plan)
10. [Secrets and Credential Handling](#10-secrets-and-credential-handling)
11. [Input Validation, Output, and Transport](#11-input-validation-output-and-transport)
12. [Incident Response (Outline)](#12-incident-response-outline)
13. [Security Checklist by Phase](#13-security-checklist-by-phase)

---

## 1. Threat Model

### 1.1 Assets

| Asset | Why it matters |
|---|---|
| Tenant engineering data (projects, IO points, sequences, test results, documents) | Customer IP; the core value of the product. Leakage between tenants is the highest-severity failure. |
| Credentials (user passwords, provider API keys, AI credentials) | Account takeover; unauthorised AI spend; data exfiltration via a provider. |
| Audit records | Evidence for disputes, compliance, and incident investigation. Tampering destroys trust. |
| Subscription / billing records | Revenue integrity; entitlement bypass is a business risk. |
| AI inputs/outputs (documents sent to providers, generated sequences) | Confidential customer documents must not reach an unauthorised provider; AI output must not be mistaken for approved engineering. |

### 1.2 Actors and threats

| Actor | Threats considered |
|---|---|
| **Authenticated user in Org A** (the primary tenant-isolation threat) | Reads/lists/updates/deletes Org B's records by guessing ids (IDOR), by omitting the tenant filter, or via a shared endpoint; escalates role within their own org; invites themselves into another org. |
| **Unauthenticated attacker** | Accesses tenant data without a token; brute-forces login; exploits an unauthenticated endpoint; enumerates ids. |
| **Malicious / compromised tenant admin** | Exfiltrates their own org's data (in scope for audit, not preventable by isolation); attempts to access other tenants (must be blocked the same as any user). |
| **Compromised / curious AI provider** | Receives confidential documents without authorisation; retains training data. Mitigated by the AI privacy gate (`AI_PROVIDER_ARCHITECTURE.md` §7) and by provider data-processing terms (a commercial/legal control, not a code control — record the provider's terms at onboarding). |
| **Insider / operator** | Direct database access bypassing the application. Mitigated by least-privilege DB roles, RLS (including `FORCE RLS` for the app role — see §4), audit, and access controls on the deployment (see `DEPLOYMENT_ARCHITECTURE.md`). |
| **Supply-chain / dependency** | Vulnerable library. Mitigated by lockfiles, dependency scanning in CI, and prompt patching. |

### 1.3 Out of scope for this threat model

- Physical security of the hosting provider's data centres (inherited from the hoster).
- Security of the customer's own network / devices (including any future Edge Connector site network — the connector's own design must address it when it is specified; see `FINAL_ARCHITECTURE.md` §13).
- Correctness of a customer's engineering decisions based on AI output (addressed by the human-review rule, not by access control).

### 1.4 Security goals

1. **No cross-tenant access** via any API, under any role, by id guessing or filter omission.
2. **Least privilege:** every user, service, and DB role can do only what its role requires.
3. **Complete audit:** every security-relevant event is recorded, append-only, and attributable.
4. **Fail closed:** on any auth/tenant-resolution failure, deny. An ambiguous request is denied, not served.
5. **No secrets in the frontend, in logs, or in the repo.**

---

## 2. Isolation Principles

1. **Organisation is the tenant boundary.** `organisations.id` is the tenant key. Every tenant record carries `organisation_id` directly or via a documented transitive path (`DATABASE_SCHEMA.md` §1.3).
2. **Resolve, then authorise, then query — in that order, on every request:**
   1. Authenticate (JWT — or the interim header in interim mode only; see `API_SPECIFICATION.md` §2.2).
   2. Resolve the active organisation and verify the user is a member with a role that permits the action.
   3. Query with an explicit `organisation_id = <active org>` filter (and set the RLS session variable — see §4).
   4. Return `404` (not `403`) when an item id belongs to another organisation, so existence is not leaked.
3. **Never trust the client for the tenant.** The organisation is derived from the authenticated context / validated membership, never from an unvalidated client-supplied value alone. In interim mode the `X-Organisation-Id` header is accepted only in explicitly interim-configured dev environments and is still checked against a dev-seeded membership.
4. **No shared queries without a tenant filter.** A query builder / repository helper that lists tenant data without an `organisation_id` filter must not exist in the codebase. Code review and the isolation test suite (§9) enforce this.
5. **List endpoints scope silently; item endpoints 404.** `GET /api/v1/projects` returns only the active org's projects. `GET /api/v1/projects/{id-of-org-B}` returns `404` to a caller in Org A.
6. **Writes are scoped the same way.** A `POST` under a project in Org B from a caller in Org A fails (the parent lookup 404s first). A `PATCH`/`DELETE` on another org's record 404s.
7. **Background jobs are tenant-scoped.** Celery tasks carry `organisation_id` (and `user_id`) in their payload and re-establish the tenant context (RLS variable + filter) before touching data. A job must never run with a cross-tenant or unset tenant context.
8. **Exports, downloads, and presigned URLs are tenant-scoped and short-lived.** A download URL for Org A's document must not be usable to fetch Org B's document, and must expire.
9. **Search is tenant-scoped.** Full-text / `search` filters always run inside the organisation filter.
10. **AI is tenant-scoped.** AI sessions, usage, and any document sent to a provider are tied to the requesting organisation; the privacy gate is per-organisation (see `AI_PROVIDER_ARCHITECTURE.md` §7).

---

## 3. RBAC — Roles and Permissions

### 3.1 Roles

Roles are **per-membership** (per organisation). A user can be an `engineer` in Org A and a `viewer` in Org B. There are no global roles in v1.

| Role | Intent |
|---|---|
| `owner` | Owns the organisation. Full control, including membership, billing, deletion, and sign-off. There must always be at least one `owner` per organisation. |
| `admin` | Administers the organisation: members, projects, settings. Cannot delete the organisation (owner-only) or remove the last owner. |
| `engineer` | Day-to-day engineering: creates/edits projects, documents, IO points, sequences, test cases, mappings, graphics, alarms, trends. |
| `qa` | Quality: verifies requirements, runs/records test executions, raises and updates QA/QC issues, acknowledges/resolves alarms. Cannot delete projects or change billing. |
| `viewer` | Read-only: lists and reads everything in the organisation (subject to §3.3). Cannot create, update, delete, approve, or invoke AI sessions. |
| `billing_admin` | Billing only: reads/updates subscription and usage. Cannot read engineering data beyond what is needed for billing summaries. (A user may hold `billing_admin` *in addition to* another role via a second membership? No — v1 has one role per membership. If a person needs both engineering and billing access, they hold the higher engineering role and billing is handled by an `owner`/`admin` with billing rights, or a separate billing membership is created for a billing-only user. Phase 6 may introduce multi-role memberships; do not assume them now.) |

> **Clarification:** `billing_admin` is a *role value* on a membership, not a second role held alongside another. A billing-only person gets a membership with role `billing_admin`. An `owner` or `admin` can also perform billing actions (see matrix).

### 3.2 Permission matrix (minimum — authoritative)

`✓` = allowed. `—` = denied (`403`). `*` = with the noted restriction. The API specification (`API_SPECIFICATION.md`) repeats the per-endpoint roles; this table is the cross-check.

| Capability | owner | admin | engineer | qa | viewer | billing_admin |
|---|---|---|---|---|---|---|
| Read organisation, projects, documents, IO, sequences, tests, graphics, alarms, trends, QA/QC, handover, reports | ✓ | ✓ | ✓ | ✓ | ✓ | —* |
| Create / update projects, buildings, systems, equipment, controllers, IO points | ✓ | ✓ | ✓ | — | — | — |
| Delete projects / equipment / controllers / IO points (soft-delete) | ✓ | ✓ | — | — | — | — |
| Create / update documents and revisions | ✓ | ✓ | ✓ | — | — | — |
| Download documents | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Create / update requirements | ✓ | ✓ | ✓ | * (status/verification only) | — | — |
| Verify requirements | ✓ | ✓ | — | ✓ | — | — |
| Create / update / approve control sequences | ✓ | ✓ | ✓ | — | — | — |
| Create / update HLC records | ✓ | ✓ | ✓ | * (status/result only) | — | — |
| Create test cases | ✓ | ✓ | ✓ | ✓ | — | — |
| Record test executions | ✓ | ✓ | ✓ | ✓ | — | — |
| Manage HVAC profiles, BACnet/Modbus mappings, Siemens/Desigo items | ✓ | ✓ | ✓ | — | — | — |
| Manage graphics, alarms, trends | ✓ | ✓ | ✓ | * (acknowledge/resolve alarms) | — | — |
| Raise / update QA/QC issues | ✓ | ✓ | ✓ | ✓ | — | — |
| Manage handover packages | ✓ | ✓ | ✓ | — | — | — |
| Sign off handover | ✓ | ✓ | — | — | — | — |
| Start / cancel AI sessions | ✓ | ✓ | ✓ | * (`explain-issue` only) | — | — |
| View AI usage / cost | ✓ | ✓ | — | — | — | * (org usage summary via billing) |
| Invite / remove members, change roles | ✓ | ✓ | — | — | — | — |
| Delete organisation | ✓ | — | — | — | — | — |
| Read audit log | ✓ | ✓ | — | — | — | — |
| Read / change subscription & billing | ✓ | * (read) | — | — | — | ✓ |
| Update organisation settings / entitlements | ✓ | ✓ | — | — | — | — |

\* `billing_admin` may read the billing usage summary (which includes aggregate AI/project/seat counts) but not engineering record contents. `admin` may read billing but not change the plan (owner/`billing_admin` only).

### 3.3 Rules

- **Deny by default.** Any capability not listed as allowed for a role is denied.
- **Last-owner protection.** An organisation must always have ≥ 1 `owner`. Demoting or removing the last owner returns `409`. This is enforced in the service layer and by a database check where feasible.
- **Self-service limits.** A user cannot change their own role to a higher one, and cannot remove their own membership if they are the last owner.
- **Role changes are audited** (`role_change` in `audit_records`) with actor, target user, old role, new role.
- **Entitlements are not roles.** A feature denied by entitlements returns `403 entitlement_required` even for an `owner` (see `FINAL_ARCHITECTURE.md` §7).

---

## 4. Row-Level Security (RLS)

### 4.1 Mechanism

- Postgres 16 RLS is **enabled on every tenant table** listed in `DATABASE_SCHEMA.md` §15.
- The application sets a per-transaction session variable from the authenticated context before any tenant query:
  ```sql
  SET LOCAL app.current_organisation_id = '<organisation_uuid>';
  ```
  (`SET LOCAL` scopes the setting to the current transaction; the connection pool must not leak it across requests — Phase 1 must verify the pool/session handling resets it.)
- Policies have the shape:
  ```sql
  -- SELECT / UPDATE / DELETE
  USING (organisation_id = current_setting('app.current_organisation_id', true)::uuid)
  -- INSERT / UPDATE
  WITH CHECK (organisation_id = current_setting('app.current_organisation_id', true)::uuid)
  ```
  For transitive tables (`document_revisions`, `test_executions`, `trend_series`) and link tables, the policy joins to the parent and checks the parent's `organisation_id` (see `DATABASE_SCHEMA.md` §15).
- `users` has the partial policy in `DATABASE_SCHEMA.md` §15 (self + shared-organisation basic profile). Password hashes are never readable through an RLS-visible path.

### 4.2 Roles and `FORCE RLS`

- The application connects to Postgres as a dedicated **application role** (not a superuser, not the migration role).
- The migration role (used by Alembic) is separate and is the only role that may run DDL.
- Phase 1 must decide on `FORCE ROW LEVEL SECURITY` for the application role and record the decision. The recommended default is **enabled** for the application role, so even the table owner cannot bypass RLS by accident. If `FORCE RLS` is not enabled, the reason and the compensating control must be documented.
- **Phase 1 decision (2026-12-09): `FORCE RLS` is NOT enabled** (migration
  0002 header + `DATABASE_SCHEMA.md` §15.1). Reason: the app role is the
  table owner in the current deployment model, and `FORCE RLS` for the
  owner role needs a separate application-role split. Compensating control:
  application-level `organisation_id` filtering on every query (enforced
  by `resolve_tenant` / `require_roles` + the isolation tests) is the
  isolation mechanism in Phase 1; RLS is defence-in-depth. The
  application-role split + `FORCE RLS` is a Phase 6 hardening item.
- **Phase 6 decision (2026-12-09): `FORCE RLS` is STILL NOT enabled**
  (migration 0008 header + `DATABASE_SCHEMA.md` §15.7). Investigated
  in Phase 6: the app still connects as the table owner, and enabling
  `FORCE RLS` for the owner would break bootstrap flows (registration
  inserts an organisation before any tenant context exists) and every
  unauthenticated/system path touching tenant tables. Enabling it
  requires a separate non-owner application role + a migration/seed
  role + exemptions for bootstrap — a deployment-model change, not a
  one-line flag. What Phase 6 *did* verify: RLS enforcement (T-11/T-12)
  as a non-owner role on real PostgreSQL 16 (see §4.4) — the policies
  do enforce isolation for any non-owner role, so the role split is
  the remaining step, not the policies. Compensating controls unchanged:
  application-level `organisation_id` filtering on every query + RLS
  as defence-in-depth for non-owner roles.
- A separate **bypass / admin role** exists only for migrations, seeding, and explicitly authorised operational tasks. It is never used by the API at runtime. Its use is audited at the infrastructure level.

### 4.3 What RLS is and is not

- **RLS is defence-in-depth.** It catches a missed `organisation_id` filter. It is **not** a substitute for writing the filter in application code, and it is **not** a substitute for the RBAC check (RLS knows the organisation, not the user's role — role checks stay in the service layer).
- **RLS does not protect object storage.** Storage isolation is separate (§6).
- **RLS does not protect the AI provider.** The AI privacy gate is separate (`AI_PROVIDER_ARCHITECTURE.md` §7).

### 4.4 Testing RLS

- The isolation test suite (§9) includes tests that run queries with the RLS variable set to Org A and assert that Org B rows are invisible even when the application filter is deliberately omitted in the test query (proving RLS, not just the filter).
- CI runs migrations + RLS policies against a real Postgres 16 before the test suite.
- **Phase 6 verification (2026-12-09, real PostgreSQL 16.16):**
  T-11/T-12 are now verified by `tests/test_rls_postgres.py`
  (gated on `BMSPRO_PG_URL`, skipped otherwise) and the manual
  procedure `scripts/rls_smoke_test.sql`. Both check a directly-scoped
  table (`projects`, plus Phase 6 `subscriptions` and
  `edge_connectors`) and transitively-scoped tables
  (`document_revisions`, `test_executions`).
  **Critical precondition discovered in Phase 6:** RLS only
  enforces for a non-owner role. Migrations run as the table owner
  (`bmspro`) bypass RLS for that role — the first Phase 6 run as
  owner showed 2/2 projects visible as Org A and the cross-org
  insert NOT blocked. The verified setup therefore runs Alembic as
  the `postgres` (migration) role (tables owned by `postgres`, with
  `GRANT SELECT/INSERT/UPDATE/DELETE` to `bmspro`) and checks as
  `bmspro` via `SET ROLE` — then T-11 shows exactly 1 row per table
  as Org A, the cross-org insert is blocked (`new row violates
  row-level security policy`), and T-12 shows 0 rows. This is the
  production deployment shape the role split must reproduce.
  **Second finding:** a session that explicitly sets
  `app.current_organisation_id` to `''` errors inside the policy
  (`invalid input syntax for type uuid: ""` — the `<> ''` guard does
  not protect the cast, because Postgres may evaluate the cast
  regardless of the guard); a session that never sets the variable
  sees 0 rows (fail closed). T-12 therefore uses a fresh session
  that never sets the variable. The app never sets `''`
  (`resolve_tenant` raises before calling `set_tenant_context`
  with no org), so this does not affect runtime. Future hardening:
  `NULLIF(current_setting(...), '')::uuid` in the policies.

---

## 5. Authentication and Session Handling

This section is the **target design for Phase 1**. Phase 0 does not implement auth. Where a decision is still open, it is marked as such — Phase 1 must close it and update this section.

### 5.1 Credentials

- Passwords are hashed with a modern adaptive hash — **Argon2id preferred, bcrypt acceptable**. The choice is a Phase 1 decision; record it here when made. Never MD5/SHA-1/plaintext. Never log a password or hash.
- Password policy (minimum, Phase 1 to confirm numbers): at least 10 characters, with a breached-password check where feasible. Account lockout / throttling after repeated failed logins (exact thresholds are deployment config; lockout must not enable account-enumeration — the login error message is identical for "unknown email" and "wrong password").
- Password reset is via a single-use, time-limited token sent to the user's email. Reset tokens are hashed in storage and expire (e.g. 1 hour). The reset flow must not reveal whether an email exists.

### 5.2 Tokens and sessions

- **Access tokens:** short-lived JWTs (e.g. 15 minutes — Phase 1 to confirm). Signed with a secret/key held in the secret store (see §10), never in the repo. Claims: `sub` (user id), `exp`, `iat`, `jti`, and the organisation scope (single-org token or a list of memberships — Phase 1 decision).
- **Refresh:** token rotation with reuse detection is the recommended design; the exact mechanism (rotating refresh token vs. cookie session) is a Phase 1 decision and must be documented here when chosen. Refresh tokens are stored hashed, are single-use, and are revoked on logout / password change / role removal.
- **Web sessions:** where cookies are used, they are `HttpOnly`, `Secure`, `SameSite=Lax` (or `Strict` where the UX allows), with `__Host-` prefix where feasible. No token material in `localStorage`.
- **Logout** invalidates the refresh token / session server-side. Access tokens expire naturally (short lifetime); a denylist is used only if Phase 1 adopts one — do not assume a denylist exists.
- **Session fixation / hijack mitigations:** tokens are bound to the session record where feasible; concurrent-session limits and "log out everywhere" are Phase 1+ features, not assumed in v1.

### 5.3 Interim mode — REMOVED in Phase 1; Phase 1 decisions (2026-12-09)

- The `X-Organisation-Id` interim header (`API_SPECIFICATION.md` §2.2) is
  **removed as authentication in Phase 1** — there is no interim mode to
  enable (`AUTH_MODE=jwt` is the only mode; no interim config exists).
  The header survives only as an organisation *selection* within an
  authenticated session, validated against memberships. The Phase 1 exit
  criterion "interim header disabled outside dev" is met by removal, and
  the test proving an unauthenticated request returns `401` is
  `tests/test_auth.py::test_me_without_token_is_401` plus the live smoke
  in `IMPLEMENTATION_STATUS.md`.

Decisions closing the open items in §§5.1–5.2:

- **Hash: bcrypt** (bcrypt 4.1.3, pinned). Argon2id was preferred in §5.1;
  bcrypt is the verified Phase 1 choice (`app/core/security.py`).
- **Password policy:** minimum 10 characters (enforced on register).
  Breached-password check: not implemented. **Lockout/throttling after
  failed logins: implemented in Phase 2 (2026-12-09) as rate limits,
  not as account lockout** — login: 5 attempts/minute per IP and per
  account (email); register: 10/hour per IP; exceeding returns `429
  rate_limited` with a `Retry-After` header (see `API_SPECIFICATION.md`
  §33). The limiter is in-memory and per-process only (Redis-backed
  limiting is a Phase 6 item). The login error is identical for unknown
  email / wrong password so the endpoint does not enable enumeration.
- **Access tokens:** JWT, 15 minutes, HS256, claims `sub`, `org_id`,
  `type="access"`, `iat`, `exp`, `jti`. Signed with `SECRET_KEY` from the
  environment (placeholder `change-me-in-production` in `.env.example` —
  must be changed in any real deployment).
- **Refresh:** rotating, single-use refresh tokens stored only as SHA-256
  hashes in `refresh_tokens`; revoked on logout, on rotation, on
  organisation switch, and (all tokens) on logout-without-token. Replay of
  a revoked token returns `401`. Full token-family reuse detection is not
  implemented (Phase 6 hardening).
- **Password reset:** not implemented in Phase 1 (no email sending exists
  yet). No reset endpoint is exposed.
- **Web sessions / token storage — Phase 1 deviation, FIXED in Phase 2
  (2026-12-09):** §5.2 says "No token material in `localStorage`" and
  prefers `HttpOnly` cookies. Phase 1 stored the access + refresh tokens
  in `localStorage` (`apps/web/lib/tokens.ts`, keys `bmspro.access_token` /
  `bmspro.refresh_token`) because the frontend talked directly to the
  FastAPI backend and no Next.js API proxy existed yet. Phase 2 removes
  that deviation: the browser talks to FastAPI only through Next.js route
  handlers (`apps/web/app/api/proxy/[...path]/route.ts`), which store the
  tokens as httpOnly cookies (`bmspro_access`, 15 minutes; `bmspro_refresh`,
  7 days — matching the backend lifetimes), `Secure` in production,
  `SameSite=Lax`, `Path=/`, strip the token fields from every JSON
  response the browser sees, and forward the cookie-stored access token
  as a `Bearer` header to FastAPI. `lib/tokens.ts` is deleted; no token
  material reaches JavaScript or `localStorage`. Verified live (see
  `IMPLEMENTATION_STATUS.md`): proxied login returns no `access_token` /
  `refresh_token` in its body, both cookies carry the `HttpOnly` flag,
  and `/auth/me` through the proxy succeeds with cookies alone.
- **Protected-route guard:** the frontend redirects unauthenticated users
  to `/login` client-side (`lib/auth.tsx::useRequireAuth`). That is a UX
  guard only; the security boundary is the backend (401 on every
  unauthenticated tenant request). With httpOnly cookies the browser
  cannot read a token, so the guard probes the session by calling
  `GET /api/v1/auth/me` through the proxy — a 401 is the normal "not
  signed in" outcome. Pages may briefly show a "Checking sign-in…"
  state while `/me` loads; they show no data in that window.

### 5.4 Authorisation flow (per request)

```
Request
  → TLS (Nginx) 
  → JWT validation (signature, expiry, issuer/audience if used)
  → Load user + memberships (cached per request, not trusted from the token alone
    for role decisions that may have changed — Phase 1 decides the cache TTL)
  → Resolve active organisation; verify membership
  → RBAC check for the endpoint/action
  → Set RLS variable (app.current_organisation_id) for the transaction
  → Service query with explicit organisation_id filter
  → Response (404 for cross-tenant ids, 403 for forbidden actions)
```

On **any** failure in this chain, the request is denied (fail closed). No partial data is returned.

---

## 6. Storage Isolation

- **Key prefixing:** Every object key is prefixed `org/<organisation_id>/…` (see `DATABASE_SCHEMA.md` §5.1). The application constructs keys from the *resolved* organisation, never from a client-supplied prefix.
- **Bucket policy:** SaaS uses one bucket with tenant-prefixed keys; access is via the backend only (no public bucket access, no direct client-to-S3 uploads in v1 unless presigned-POST is introduced with a tenant-scoped policy — a later decision). Enterprise uses a dedicated bucket/prefix per deployment.
- **Presigned URLs:** Download URLs are short-lived (e.g. 15 minutes — Phase 1 to confirm), single-object, and generated only after the RBAC + tenant check for that document. A presigned URL for Org A's object cannot be minted by a caller in Org B because the minting check runs first.
- **No cross-tenant listing:** The application never lists a bucket prefix outside the active organisation.
- **Deletion / retention:** Soft-deleting a document does not immediately delete the object; a retention/GC job (organisation-aware, audited) removes objects after the retention period. The GC job must verify the object's organisation prefix before deleting.
- **Hashes:** Content hashes are used for duplicate detection *within* an organisation only. A hash match in another organisation is never revealed to the caller.

---

## 7. Audit Logging

### 7.1 What is audited (minimum)

Stored in `audit_records` (append-only; see `DATABASE_SCHEMA.md` §14). Each record carries `organisation_id` (nullable only for pre-organisation events), `user_id` (nullable for system actions), `actor_type`, `action`, `resource_type`, `resource_id`, `details` (JSONB, non-confidential), `ip_address`, `user_agent`, `created_at`.

| Category | Events |
|---|---|
| Authentication | `login` (success + failure), `logout`, password reset requested/completed, token refresh failure (if logged — without the token value) |
| Membership / RBAC | membership created/removed, `role_change`, invitation sent/accepted |
| Organisation | organisation created, settings/entitlement change (`entitlement_change`), organisation soft-deleted |
| Data access (write + sensitive read) | document upload/download/delete, report download, export (IO list, mappings, reports), AI session start/completion/failure, external-provider send (with `authorised_to_send_externally`) |
| Data mutation | create/update/delete of projects, requirements, sequences, test cases/executions, alarms, handover sign-off (via the generic `create`/`update`/`delete` actions with `resource_type`) |
| Billing | subscription created/changed/cancelled |

**Not audited as a separate row per read:** ordinary list/get of non-sensitive records (volume). Document *downloads* and report *downloads* are audited because they are exfiltration-relevant.

### 7.2 Rules

- Audit rows are **immutable**: no API update/delete; RLS prevents cross-organisation reads; the application role cannot `UPDATE`/`DELETE` `audit_records` (enforced by grants + RLS + a trigger/revoke in the migration — Phase 1 picks the mechanism).
- `details` must never contain passwords, tokens, provider keys, full document content, or full AI prompts/responses. Summaries and ids only.
- Audit writes are part of the same transaction as the audited action where feasible; if the audit write fails, the action fails (fail closed for audited actions) — Phase 1 confirms the transaction boundary per endpoint.
- Retention: audit records are retained per `organisations.data_retention_days` / deployment config. Purging is a privileged, logged operational task, not an API operation.
- Audit reads are `owner`/`admin` only, cursor-paginated, and themselves do not create audit rows (to avoid recursion).

---

## 8. Enterprise Private Cloud — Deployment-Level Isolation

In addition to every application-level control in this document, Enterprise deployments get **deployment-level** isolation:

| Layer | SaaS | Enterprise Private Cloud |
|---|---|---|
| Application | Shared deployment | Dedicated deployment (own `api`/`web`/`worker` instances) |
| Database | Shared Postgres, tenant rows | **Dedicated Postgres database** (per customer deployment) |
| Object storage | Shared bucket, tenant prefix | **Dedicated bucket / prefix** |
| AI credentials | Platform-managed | **Dedicated AI credentials** (customer's own keys / dedicated sub-account) |
| Cache / queue | Shared Redis (namespaced keys) | Dedicated Redis (or namespaced keys within a dedicated instance) |
| Backup / retention | Platform policy | **Independent backup and retention policy** per deployment |
| Network | Shared ingress | Dedicated ingress / allowlisting per customer where the hoster supports it |

Deployment-level isolation **does not replace** application-level isolation: the same code, the same RLS, the same RBAC, and the same audit run in Enterprise deployments. This matters because a deployment may host more than one organisation in future, and because defence-in-depth must not depend on the deployment topology.

---

## 9. Tenant-Isolation Test Plan

Isolation tests are a **Phase 1 exit criterion** (see `IMPLEMENTATION_ROADMAP.md`). The suite must include, at minimum:

### 9.1 Test fixtures

- Two organisations (Org A, Org B), each with: an `owner`, an `engineer`, a `viewer`; one project each with a full record set (building, system, equipment, controller, IO point, document, requirement, sequence, test case, alarm, trend, QA issue, handover package, AI session).
- A user who belongs to **both** orgs with different roles (to test that role resolution is per-organisation).

### 9.2 Test cases (each asserted for every resource type)

| # | Test | Expected |
|---|---|---|
| T-01 | Org A user lists each collection endpoint | Only Org A records returned; total counts match Org A only |
| T-02 | Org A user `GET`s an Org B record by id (every item endpoint) | `404` (not `403`, not the record) |
| T-03 | Org A user `PATCH`/`DELETE`s an Org B record | `404`; Org B record unchanged |
| T-04 | Org A user `POST`s a child under an Org B parent (e.g. IO point under Org B project) | `404` (parent not found in caller's org) |
| T-05 | Org A user downloads an Org B document | `404`; no presigned URL minted |
| T-06 | Unauthenticated request to any tenant endpoint | `401` |
| T-07 | Authenticated user with **no** membership in the org requests its data | `403` (or `404` for item endpoints per §2) |
| T-08 | `viewer` attempts a write (POST/PATCH/DELETE) | `403`; nothing changed |
| T-09 | `engineer` attempts an admin-only action (e.g. delete project, change role) | `403` |
| T-10 | `engineer` in Org A with `viewer` in Org B: same action succeeds in A, is denied in B | Role is resolved per-organisation |
| T-11 | Direct DB query with RLS variable = Org A, application filter deliberately omitted | Only Org A rows visible (proves RLS) |
| T-12 | Direct DB query with RLS variable unset | No tenant rows visible (fail closed) |
| T-13 | Celery job carrying Org A's context cannot read/write Org B rows | Job fails or returns empty; no cross-tenant write |
| T-14 | AI session in Org A cannot reference a document in Org B | `404` / `422` before any provider call; no provider call is made | **Phase 3 (2026-12-09): implemented and tested.** Every new AI/requirements/sequences/HLC endpoint is org-scoped via `resolve_tenant` + `organisation_id` filters; cross-org item ids → 404. Cross-org document in `analyse-document` → 404 before any provider call (tested). Privacy gate: external provider + no org consent + no per-request authorisation → 422 `ai_authorisation_required`, spy-asserted zero provider calls, session marked `failed`, no usage row. Quota exceeded → 403 `entitlement_required`, also before any provider call. |
| T-15 | Search (`?search=`) in Org A never returns Org B records | Only Org A matches |
| T-16 | Audit log in Org A never contains Org B records, and vice versa | Scoped reads only |
| T-17 | Export/download of a list in Org A contains only Org A rows | File contents scoped |
| T-18 | Soft-deleted records in Org A are not listed, and are not visible to Org B either | Excluded everywhere |

### 9.3 Execution

- The suite runs in CI against a real Postgres 16 (with RLS enabled) and Redis, on every pull request.
- Isolation tests are **not** mocked at the database layer: they exercise the real API (HTTP) and, for T-11/T-12, real SQL.
- A failing isolation test blocks the merge. There is no "known-failing isolation test" state.
- The suite is extended whenever a new resource type or endpoint is added (the checklist in `DATABASE_SCHEMA.md` §18 requires it).

---

## 10. Secrets and Credential Handling

- **No secrets in the repo.** No passwords, API keys, JWT signing keys, or provider credentials in code, config files, or docs. `.env.example` contains placeholder keys only.
- **Secret store:** Provider credentials, JWT signing keys, and database passwords live in environment variables in local dev and in the deployment's secret store in staging/production (see `DEPLOYMENT_ARCHITECTURE.md`). The exact store (cloud secret manager, Docker secrets, etc.) is a deployment decision.
- **AI credentials:** Resolved server-side per deployment (Enterprise: dedicated credentials). Never sent to the frontend, never logged, never returned by any API (see `AI_PROVIDER_ARCHITECTURE.md` §6).
- **Rotation:** JWT signing keys and provider keys must be rotatable without a code deploy. Rotation procedure is documented in `DEPLOYMENT_ARCHITECTURE.md`.
- **Logs:** No secret, token, password, or provider key in any log line. Structured logging redacts `Authorization` headers and any field whose name matches `*token*`, `*secret*`, `*password*`, `*key*` (except where the value is a public key id).

---

## 11. Input Validation, Output, and Transport

| Control | Standard |
|---|---|
| Input validation | Pydantic v2 request models (`extra='forbid'`); Zod on the frontend as a second layer, never the only layer. All ids validated as UUIDs; all enums validated against the allowlist. |
| SQL injection | SQLAlchemy 2.0 parameterised queries only. No string-concatenated SQL. Raw SQL (if ever needed) uses bound parameters and is reviewed. |
| XSS | React escapes by default; no `dangerouslySetInnerHTML` with user content. API returns JSON, not HTML. |
| CSRF | Cookie-based sessions (if used) require CSRF protection (SameSite + token); bearer-token APIs are not CSRF-vulnerable in the same way but must still not accept credentials via cookies without protection. Phase 1 documents the chosen mechanism. |
| File uploads | MIME-type allowlist, size limit, content-hash duplicate check, virus scanning is a later-phase consideration (record the decision in Phase 2). Uploaded files are never executed; they are served with `Content-Disposition: attachment` and a safe MIME type. |
| Transport | TLS 1.2+ (1.3 preferred) everywhere except local dev. HSTS on the reverse proxy in production. |
| Headers | Reverse proxy sets `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` (or `frame-ancestors 'none'`), `Content-Security-Policy` (frontend), `Referrer-Policy`. Exact values are deployment config. |
| Error messages | Generic to the client; detail in server logs with the request id. No stack traces, SQL, or internal paths in responses. |
| Rate limiting | Per-user / per-org limits on auth and AI endpoints; `429` + `Retry-After` (see `API_SPECIFICATION.md` §33). |

---

## 12. Incident Response (Outline)

Phase 0 states the outline only; a full runbook is a Phase 6 deliverable.

1. **Detect:** audit-log anomalies, isolation-test failures, provider alerts, user reports.
2. **Contain:** revoke the affected tokens/keys, disable the affected account or deployment, block the affected provider credential.
3. **Assess:** use `audit_records` (append-only) to determine scope — which organisations, which records, which time window.
4. **Notify:** affected organisation owners per the applicable legal/contractual duty. Do not notify via a channel that leaks the incident to other tenants.
5. **Remediate:** fix, add a regression isolation test for the exact failure, rotate credentials, re-run the full isolation suite.
6. **Review:** post-incident review recorded; `TENANT_SECURITY_DESIGN.md` updated if a control was missing.

---

## 13. Security Checklist by Phase

| Phase | Security deliverable |
|---|---|
| Phase 0 | This document; threat model; RBAC matrix; RLS design; isolation test plan (§9). **Gate:** approval before Phase 1. |
| Phase 1 | JWT auth, RBAC enforcement, `organisation_id` filtering everywhere, RLS enabled, isolation suite green, interim header disabled outside dev, secrets via env/secret store. **Phase 1 outcome (2026-12-09):** JWT auth + RBAC + filtering + RLS policies (migration 0002) are implemented and the HTTP isolation tests are green (38 backend tests); the interim header is removed (not merely disabled). **Not met in full:** RLS *execution* (T-11/T-12) is not verified — no Postgres in the dev VM, so the RLS tests assert migration SQL/linearity only; `docker compose up` was never run (no Docker in the VM); rate limits on auth endpoints are deferred to Phase 2. See `IMPLEMENTATION_STATUS.md` for the exact evidence and the carry-over items. |
| Phase 2 | Upload validation, export scoping, audit for document/download events, rate limits on auth. **Phase 2 backend outcome (2026-12-09):** MIME allowlist + 25 MB limit on uploads, SHA-256 duplicate detection scoped per organisation, export contains only the active organisation's rows (tested, T-17), audit writes for document upload/download/revision/delete, IO import/export and all entity mutations, rate limits on login/register (429 tested). RLS *execution* (T-11/T-12) still not verified — no Postgres in the dev VM; the RLS tests assert migration SQL/linearity only. |
| Phase 3 | AI privacy gate enforced and tested; AI sessions/audit; no provider call without authorisation. **Phase 3 backend outcome (2026-12-09):** privacy gate enforced and spy-tested (zero provider calls on 422, verified live too); all new endpoints org-scoped with cross-org 404 tests (T-14); AI sessions + usage rows audit-logged (`ai_call` actions); per-org monthly AI quota (1000/month/org, 403 when exceeded); no provider credentials in any response or log (tested — real-key leakage test + repo secret grep). RLS *execution* (T-11/T-12) still not verified — no Postgres in the dev VM; migration 0004 RLS tests assert migration SQL/linearity only. |
| Phase 4 | Offline-tool file validation; no live network path introduced without a security review. |
| Phase 5 | Siemens/Desigo workspaces scoped like any other module; no integration claim without verification. **Phase 5 backend outcome (2026-12-09):** all 10 new tables get RLS policies in migration 0007 (direct or transitive via parent); every new endpoint is org-scoped via `resolve_tenant` + `organisation_id` filters with cross-org 404 tests (T-01–T-10 pattern) and viewer-write 403 tests for all seven new resource families; alarm state changes, handover sign-off, QA/QC comments and all creates/updates/deletes are audit-logged; alarm history and trend series are read only within the owning organisation. No live Siemens/Desigo network path exists (AST import-scan test, same pattern as Phase 4). RLS *execution* (T-11/T-12) still not verified — the Postgres checks ran as the table owner, which bypasses RLS without `FORCE RLS`. |
| Phase 6 | Full security review, penetration-style isolation re-test, backup/restore test, incident runbook, dependency audit, production hardening (headers, HSTS, TLS). **Phase 6 backend outcome (2026-12-09):** RLS *execution* (T-11/T-12) **verified** on real PostgreSQL 16 as a non-owner role (see §4.4; precondition: migrations run as the migration role, checks as `bmspro` via `SET ROLE` — owner-run checks bypass RLS and proved it by failing first); `FORCE RLS` investigated and deliberately still NOT enabled (§4.2 — needs the app-role split); billing/deployment/edge tables all get RLS policies in migration 0008 (`subscription_plans` is the documented global-catalogue exception) and org-scoping + cross-org 404 + viewer-write 403 tests for every new resource family; plan limits enforced server-side (403 `entitlement_required`); deployment-config refs validated to name-only (no secrets); Edge Connector is registration/health only with no live network code (AST test, same pattern as Phase 4/5) and `actor_type='edge_connector'` reserved but never emitted; `pip-audit` run — 52 known vulnerabilities in 5 pinned packages (see `IMPLEMENTATION_STATUS.md` Phase 6, not fixed in this phase); backup/restore scripts + runbook tested end-to-end on a scratch DB (dump → restore → head `0008`, storage staging extraction). Not verified in this VM: no Docker host (compose never executed), no live penetration test, no TLS/HSTS production check. |

---

*End of TENANT_SECURITY_DESIGN.md — Phase 0, 2026-12-09.*
