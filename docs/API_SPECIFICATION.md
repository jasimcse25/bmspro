# BMS Engineering Pro AI — API Specification

| Field | Value |
|---|---|
| **Date** | 2026-12-09 |
| **Status** | Phase 5 backend — Siemens/Desigo workspaces, graphics, alarms, trends, QA/QC, handover implemented (§§22–27), `explain-issue` resolves real QA/QC issues (§28); the rest of this spec is unchanged from Phase 4 |
| **Version** | 0.6.0 (Phase 5 backend) |
| **API version** | `/api/v1/` |
| **Backend** | FastAPI 0.115+, Pydantic 2.9+ (see `FINAL_ARCHITECTURE.md` §3) |
| **Companion docs** | `FINAL_ARCHITECTURE.md` (stack, modules), `DATABASE_SCHEMA.md` (entities), `TENANT_SECURITY_DESIGN.md` (auth, RBAC, RLS), `AI_PROVIDER_ARCHITECTURE.md` (AI endpoints) |

> **Source of truth.** The OpenAPI schema generated from the FastAPI application is the machine-readable contract. This document is the human-readable specification; if the two disagree, the OpenAPI schema governs the wire format and this document must be corrected in the same change. All examples are illustrative unless marked as a fixed contract (error envelope, pagination envelope, auth header names).

---

## Table of Contents

1. [Conventions](#1-conventions)
2. [Authentication and Tenant Context](#2-authentication-and-tenant-context)
3. [Pagination, Filtering, and Sorting](#3-pagination-filtering-and-sorting)
4. [Error Envelope](#4-error-envelope)
5. [Health and Meta](#5-health-and-meta)
6. [Auth (Placeholder — Phase 1)](#6-auth-placeholder--phase-1)
7. [Organisations](#7-organisations)
8. [Users and Memberships](#8-users-and-memberships)
9. [Projects](#9-projects)
10. [Buildings](#10-buildings)
11. [Systems](#11-systems)
12. [Equipment](#12-equipment)
13. [Controllers](#13-controllers)
14. [IO Points](#14-io-points)
15. [Documents and Revisions](#15-documents-and-revisions)
16. [Requirements](#16-requirements)
17. [Control Sequences (SDS/SOO)](#17-control-sequences-sdssoo)
18. [HLC](#18-hlc)
19. [Test Cases and Executions (FAT/SFAT, SAT)](#19-test-cases-and-executions-fatsfat-sat)
20. [HVAC](#20-hvac)
21. [BACnet and Modbus (Offline Tools)](#21-bacnet-and-modbus-offline-tools)
22. [Siemens and Desigo CC Workspaces](#22-siemens-and-desigo-cc-workspaces)
23. [Graphics](#23-graphics)
24. [Alarms](#24-alarms)
25. [Trends](#25-trends)
26. [QA/QC](#26-qaqc)
27. [Handover](#27-handover)
28. [AI Gateway](#28-ai-gateway)
29. [Billing and Subscriptions](#29-billing-and-subscriptions)
30. [Reporting](#30-reporting)
31. [Audit](#31-audit)
32. [Versioning and Compatibility](#32-versioning-and-compatibility)
33. [Rate Limits and Idempotency](#33-rate-limits-and-idempotency)

---

## 1. Conventions

| Rule | Detail |
|---|---|
| Base URL | `https://<host>/api/v1/` in deployed environments; `http://localhost:8000/api/v1/` in local Docker Compose. |
| Transport | HTTPS in every non-local environment. HTTP is local-dev only. |
| Content type | `application/json` for request and response bodies, except file upload/download endpoints (multipart / binary — see §15). |
| IDs | UUID strings (e.g. `"3fa85f64-5717-4562-b3fc-2c963f66afa6"`). Never sequential integers. |
| Timestamps | ISO 8601 UTC with timezone, e.g. `"2026-12-09T05:00:00Z"`. |
| Field naming | `snake_case` in JSON, matching database columns and Pydantic field names. |
| Trailing slashes | No trailing slash on collection or item URLs (`/api/v1/projects`, not `/api/v1/projects/`). FastAPI should redirect or reject consistently — Phase 1 records the chosen behaviour. |
| Soft delete | `DELETE` sets `deleted_at` (see `DATABASE_SCHEMA.md`). Deleted rows are excluded from list/get by default. There is no `DELETE` that hard-deletes tenant data via the public API in v1, except where an endpoint is explicitly marked otherwise. |
| `created_by` | Set server-side from the authenticated user; never accepted from the client. |
| Unknown fields | Rejected (`extra='forbid'` on request Pydantic models) unless an endpoint documents otherwise. |
| Null vs absent | `null` means "explicitly empty"; an absent field on `PATCH` means "do not change". `POST`/`PUT` treat absent required fields as a validation error. |

### 1.1 Common schemas

**Timestamps / audit (present on every resource response):**

```json
{
  "id": "uuid",
  "organisation_id": "uuid",
  "created_at": "2026-12-09T05:00:00Z",
  "updated_at": "2026-12-09T05:00:00Z",
  "created_by": "uuid | null"
}
```

Project-scoped resources also carry `project_id`. Resources that do not carry `organisation_id` in the database (e.g. `document_revisions`, `test_executions` — see `DATABASE_SCHEMA.md` §1.3) expose the parent's organisation implicitly via the parent resource; their responses still include the parent id (`document_id`, `test_case_id`).

**List envelope** — see §3.

---

## 2. Authentication and Tenant Context

### 2.1 Production auth (target state, Phase 1)

- **Scheme:** JWT bearer token.
  ```
  Authorization: Bearer <access_token>
  ```
- Tokens are short-lived access tokens issued by the `identity` module (`POST /api/v1/auth/login`, §6). Refresh/rotation is a Phase 1 design decision and must be documented in `TENANT_SECURITY_DESIGN.md` when implemented.
- Every protected endpoint requires a valid token. There are no unauthenticated tenant-data endpoints except `/health` (§5).
- The token's claims carry at minimum `sub` (user id) and the organisation(s) the user may act in. The **active organisation for a request** is resolved as follows (in order):
  1. The organisation claim in the token, when the token is scoped to a single organisation; or
  2. An explicit, validated organisation selection for the request (see §2.3), checked against the user's memberships.
- A request for an organisation the user has no membership in returns `403` (`forbidden` / `not_a_member` — see §4).

### 2.2 Interim auth — `X-Organisation-Id` (REMOVED in Phase 1)

> **Phase 1 change (2026-12-09): the interim mechanism is gone.** Real JWT auth
> is implemented (see §6) and `AUTH_MODE=jwt` is the only supported mode
> (`apps/api/app/core/config.py` — there is no interim mode to enable).
> `X-Organisation-Id` is **not** authentication and never was in a shipped
> build; in Phase 1 it survives only as an organisation *selection* header
> within an already-authenticated session (see §2.3), validated against the
> caller's memberships (a header naming a non-member org returns `403`).
> An unauthenticated request carrying only `X-Organisation-Id` returns
> `401`. The Phase 1 exit criterion "interim header disabled outside dev"
> is met by removal, not by a config flag — evidenced by
> `tests/test_auth.py::test_me_without_token_is_401` and the live smoke in
> `IMPLEMENTATION_STATUS.md`.

### 2.3 Tenant header / organisation selection

- In production, the client does **not** need to send an organisation header when the token is single-organisation scoped.
- When a user belongs to multiple organisations, the client selects the active organisation at login / in the UI; the backend records that selection in the token or session and validates it against `memberships` on every request. The exact mechanism (token claim vs. server-side session) is a Phase 1 decision; the API contract for the client is: *after login, the client sends the bearer token and the backend resolves the organisation; if the client wishes to switch organisations it calls the session/organisation-switch endpoint defined in Phase 1.*
- **Phase 1 decision (2026-12-09):** the selection lives in the access token's `org_id` claim. `POST /api/v1/auth/switch-organisation` (§6) issues a fresh token pair scoped to the requested organisation (and revokes all existing refresh tokens). In addition, a request may send `X-Organisation-Id` to select a different one of the caller's memberships for that request only; the header is validated against memberships (`403` if not a member, `400` if not a UUID) and never overrides the token for authentication.
- **Tenant isolation rule (binding):** No endpoint returns, lists, or mutates a record belonging to another organisation. A request that names an id belonging to another organisation returns `404` (not `403`) for item endpoints, so existence is not leaked — see `TENANT_SECURITY_DESIGN.md` §2. List endpoints silently scope to the active organisation.

### 2.4 Roles

Roles are per-membership: `owner`, `admin`, `engineer`, `qa`, `viewer`, `billing_admin`. Each endpoint below lists the minimum role(s) allowed. The full matrix is in `TENANT_SECURITY_DESIGN.md` §3; this document repeats the per-endpoint requirement so implementers do not need to cross-check for the common case. Where the two disagree, `TENANT_SECURITY_DESIGN.md` governs and this document must be corrected.

---

## 3. Pagination, Filtering, and Sorting

### 3.1 Pagination

List endpoints accept **page-based pagination** (the default) unless the endpoint documents cursor pagination.

```
GET /api/v1/projects?page=2&page_size=20
```

| Parameter | Default | Constraints |
|---|---|---|
| `page` | `1` | `>= 1`; anything else returns `400 validation_error` |
| `page_size` | `20` | `1–100`; values outside the range return `400 validation_error` (Phase 2: a `page_size` above 100 is an error, not clamped — the Phase 0/1 "clamped to 100" text is superseded) |

**List envelope (fixed contract — live since Phase 2, 2026-12-09):**

```json
{
  "items": [ { /* resource */ } ],
  "page": 2,
  "page_size": 20,
  "total_items": 57,
  "total_pages": 3
}
```

> **Phase 2 change (2026-12-09):** ALL list endpoints now return the
> envelope above (projects, IO points, buildings, systems, equipment,
> controllers, documents, organisations, memberships, invitations,
> audit). This is a breaking change for the Phase 1 frontend, which
> validated bare arrays — the frontend client must be updated to the
> envelope (Phase 2 frontend work). The Phase 1 deviation note below
> no longer applies.

Cursor pagination (for high-volume lists such as `trend_series` where
it is specified) uses `cursor` (opaque, from the previous response's
`next_cursor`) and `limit` (`1–100`, default `50`):

```json
{
  "items": [ … ],
  "next_cursor": "opaque-string | null",
  "limit": 50
}
```

An endpoint uses one pagination style, stated in its section. Do not mix `page`/`page_size` and `cursor` on the same endpoint.

### 3.2 Filtering and sorting

- Filters are query parameters named after the field (e.g. `?status=active&system_id=<uuid>`). Only the filters listed per endpoint are supported; unknown filter parameters are ignored (not an error) unless the endpoint documents strict validation.
- `search` (where listed) is a case-insensitive substring match over the resource's name/title/reference.
- Sorting: `?sort_by=<field>&sort_dir=asc|desc`. Only the `sort_by` values listed per endpoint are allowed; anything else returns `400` (`invalid_sort`). Default sort is `created_at DESC` unless stated.
- Date filters use ISO 8601 (`created_from`, `created_to` where listed).

---

## 4. Error Envelope

**Fixed contract — every error response has this shape, at every status code:**

```json
{
  "error": {
    "code": "not_found",
    "message": "Project not found.",
    "details": { "project_id": "…" }
  }
}
```

- `code` is a stable machine-readable string (see table). `message` is human-readable and may change; clients must not branch on it.
- `details` is optional, an object with field-level or contextual information. Validation errors put per-field messages in `details.fields`.

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `validation_error` | Request body / query failed Pydantic validation. `details.fields` maps field → list of messages. |
| 400 | `invalid_sort` / `invalid_filter` | Unsupported `sort_by` / filter value. |
| 401 | `unauthenticated` | Missing, malformed, or expired token. |
| 403 | `forbidden` | Authenticated but not permitted (wrong role, not a member). |
| 403 | `entitlement_required` | Feature/limit not included in the organisation's entitlements (see `FINAL_ARCHITECTURE.md` §7). |
| 404 | `not_found` | Resource does not exist **or belongs to another organisation** (see §2.3). |
| 409 | `conflict` | Unique-constraint conflict (e.g. duplicate `tag`, `reference`, `code`) or duplicate file hash (see §15). `details` carries the conflicting field / existing id where safe. |
| 409 | `duplicate_document` | Uploaded file hash matches an existing document in this organisation. `details.existing_document_id` is returned. |
| 413 | `file_too_large` | Upload exceeds the configured limit. |
| 415 | `unsupported_media_type` | Upload MIME type not allowed. |
| 422 | `ai_authorisation_required` | AI call would send content to an external provider without authorisation (see `AI_PROVIDER_ARCHITECTURE.md` §7). The request was not sent to any provider. |
| 429 | `rate_limited` | Too many requests (see §33). |
| 500 | `internal_error` | Unexpected server error. `message` is generic; the detail is logged server-side with a request id. |
| 502/503 | `provider_unavailable` / `service_unavailable` | AI provider or a downstream dependency is unavailable. |

Validation errors return `400` in this API (not `422`); FastAPI's default `422` for request validation is remapped to this envelope in the application. This is a deliberate contract choice — record it in Phase 1 implementation.

---

## 5. Health and Meta

| Endpoint | Method | Auth | Description |
|---|---|---|---|
| `/health` | GET | None | Liveness. Returns `200 {"status":"ok"}`. Unversioned. |
| `/api/v1/health` | GET | None | Readiness: `200 {"status":"ok","database":"ok","storage":"ok",...}` (or `503` with per-dependency status when a dependency is down). **Phase 6 (2026-12-09):** readiness now does real checks — DB `SELECT 1` and storage path exists/writable. (The Phase 0 row also listed `redis`; the implemented response reports `database` + `storage` only.) |
| `/api/v1/openapi.json` | GET | None (dev) / per deployment | Generated OpenAPI schema. |
| `/api/v1/version` | GET | None | `{"api_version":"v1","app_version":"0.1.0","schema_version":"<alembic head>"}`. |

---

## 6. Auth (Implemented — Phase 1)

> **Phase 1 (2026-12-09): real auth is implemented** — in-house JWT (gate
> decision §18 Q1 of `FINAL_ARCHITECTURE.md`), bcrypt passwords (min 10
> chars), 15-minute access tokens, rotating single-use refresh tokens
> stored only as SHA-256 hashes (`refresh_tokens`), revoked on logout /
> rotation / switch-organisation. Login returns the identical 401 message
> for "unknown email" and "wrong password" (no account enumeration).
> Refresh is rotation with reuse detection in the weak sense: presenting a
> revoked/expired refresh token returns `401` (the presented token is
> already revoked on first use, so a replay is rejected). Full reuse
> detection (revoking the whole token family on replay) is not implemented
> — recorded as a Phase 6 hardening item, not claimed here. Validation
> errors are remapped to `400 validation_error` with `details.fields`
> (see §4); the error envelope is implemented in `app/core/errors.py`.

| Endpoint | Method | Auth | Request | Response | Roles |
|---|---|---|---|---|---|
| `/api/v1/auth/register` | POST | None | `{email, full_name, password, organisation_name?}` | `201` user + tokens + organisations (creates the org and an `owner` membership when `organisation_name` is given; registering with an invited email accepts the pending invitations) | — |
| `/api/v1/auth/login` | POST | None | `{email, password}` | `200 {access_token, refresh_token, token_type:"bearer", expires_in, user, organisations[], active_organisation_id}` | — |
| `/api/v1/auth/logout` | POST | JWT | `{refresh_token?}` (revokes that token, or all of the user's refresh tokens when omitted) | `200 {}` | any |
| `/api/v1/auth/me` | GET | JWT | — | `200` current user + memberships + `active_organisation_id` (from the token's `org_id` claim when it names one of the user's orgs) | any |
| `/api/v1/auth/refresh` | POST | Refresh token | `{refresh_token}` | `200 {access_token, refresh_token, …}` (new pair; the presented token is revoked) | any |
| `/api/v1/auth/switch-organisation` | POST | JWT | `{organisation_id}` | `200` fresh token pair scoped to that organisation (all prior refresh tokens revoked). `403` when the caller is not a member. | any member of the target org |

\* Password rules, lockout, and session handling are specified in `TENANT_SECURITY_DESIGN.md` §5. **Phase 2 (2026-12-09): rate limits are now implemented** — login 5 attempts/minute per IP and per account (email), register 10/hour per IP; exceeding returns `429 rate_limited` with a `Retry-After` header (see §33). Account lockout beyond the rate limit, password reset, and refresh-token-family reuse detection are still not implemented — recorded in `IMPLEMENTATION_STATUS.md` as known gaps for later phases.

**Dashboard (Phase 2):** `GET /api/v1/dashboard/summary` (JWT; any member) returns `{projects_count, documents_count, io_points_count, buildings_count, systems_count, equipment_count, controllers_count, recent_activity: [{id, action, resource_type, resource_id, user_id, created_at}]}` — counts scoped to the active organisation, recent activity = latest 10 audit records.

---

## 7. Organisations

Base: `/api/v1/organisations`. An organisation is the tenant root. `organisation_id` in responses is the organisation itself (`id`).

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/organisations` | GET | JWT; any member | List organisations the caller belongs to. Pagination: page-based. |
| `/api/v1/organisations` | POST | JWT; any authenticated user (creates a new org; caller becomes `owner`) | Create organisation. Body: `{name, slug?}`. `201`. |
| `/api/v1/organisations/{organisation_id}` | GET | JWT; any member of that org | Get organisation. `404` if not a member. |
| `/api/v1/organisations/{organisation_id}` | PATCH | JWT; `owner`, `admin` | Update name, entitlements (admin-only fields per Phase 1), `data_retention_days`, `ai_consent_external_providers`. |
| `/api/v1/organisations/{organisation_id}` | DELETE | JWT; `owner` | Soft-delete organisation (privileged, audited; data retained per retention policy). |

**Organisation schema (response):**

```json
{
  "id": "uuid",
  "name": "Acme BMS Ltd",
  "slug": "acme-bms-ltd",
  "edition": "saas",
  "entitlements": {"max_projects": 10, "ai_monthly_quota": 1000},
  "ai_consent_external_providers": false,
  "data_retention_days": null,
  "created_at": "…", "updated_at": "…", "created_by": "uuid | null"
}
```

Filters: `search`. Sort: `name`, `created_at`.

---

## 8. Users and Memberships

### 8.1 Users

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/users/me` | GET | JWT; any | Current user profile. |
| `/api/v1/users/me` | PATCH | JWT; any | Update own `full_name`. Email/password change are separate Phase 1 endpoints. |
| `/api/v1/users/{user_id}` | GET | JWT; any member of a shared org | Basic profile of a user who shares an organisation with the caller. `404` otherwise. Password hash is never returned. |

**User schema (response):** `{id, email, full_name, status, last_login_at, created_at, updated_at}`.

### 8.2 Memberships

Base: `/api/v1/organisations/{organisation_id}/memberships`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/organisations/{organisation_id}/memberships` | GET | JWT; `owner`, `admin`, `engineer`, `qa`, `viewer` (any member) | List members of the organisation. Page-based. Filters: `role`, `search`. |
| `/api/v1/organisations/{organisation_id}/memberships` | POST | JWT; `owner`, `admin` | Invite/add a member. Body: `{email, role}`. `201`. Creates an `invited` membership; invitation delivery is a Phase 1 concern. **Phase 1: no email is sent** — the invitation is recorded only (`email_sent: false`); the invitee registers with that email and the pending invitation is accepted on registration. |
| `/api/v1/organisations/{organisation_id}/memberships/{membership_id}` | GET | JWT; any member | Get a membership. |
| `/api/v1/organisations/{organisation_id}/memberships/{membership_id}` | PATCH | JWT; `owner`, `admin` | Change `role`. Audited (`role_change`). An `owner` cannot demote the last owner (returns `409`). |
| `/api/v1/organisations/{organisation_id}/memberships/{membership_id}` | DELETE | JWT; `owner`, `admin` | Remove a member (soft-delete the membership). Cannot remove the last owner (`409`). |

**Membership schema:** `{id, organisation_id, user_id, user: {id, email, full_name}, role, invited_at, accepted_at, created_at, updated_at}`.

---

## 9. Projects

Base: `/api/v1/projects`. All project endpoints are scoped to the active organisation (§2.3).

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/projects` | GET | JWT; any member | List projects in the active organisation. Filters: `status`, `search`. Sort: `name`, `created_at`. Page-based. |
| `/api/v1/projects` | POST | JWT; `owner`, `admin`, `engineer` | Create project. Body: `{name, code?, description?, client_name?, site_address?, started_at?, target_completion_at?}`. `201`. Enforces entitlement `max_projects`. |
| `/api/v1/projects/{project_id}` | GET | JWT; any member | Get project. |
| `/api/v1/projects/{project_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update project fields. |
| `/api/v1/projects/{project_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete project (cascades to children per `DATABASE_SCHEMA.md` FK rules). Audited. |
| `/api/v1/projects/{project_id}/summary` | GET | JWT; any member | Counts: buildings, systems, documents, IO points, open QA issues, test pass rate. (Phase 2; reserved in Phase 0.) |

**Project schema:** `{id, organisation_id, name, code, description, status, client_name, site_address, started_at, target_completion_at, created_at, updated_at, created_by}`.

---

## 10. Buildings

Base: `/api/v1/projects/{project_id}/buildings`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/buildings` | GET | JWT; any member | List. Filters: `search`. Sort: `name`, `created_at`. |
| `…/buildings` | POST | JWT; `owner`, `admin`, `engineer` | Create. Body: `{name, code?, address?, floors?, floor_area_m2?}`. `201`. |
| `…/buildings/{building_id}` | GET | JWT; any member | Get. |
| `…/buildings/{building_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update. |
| `…/buildings/{building_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Schema:** `{id, organisation_id, project_id, name, code, address, floors, floor_area_m2, created_at, updated_at, created_by}`.

---

## 11. Systems

Base: `/api/v1/projects/{project_id}/systems`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/systems` | GET | JWT; any member | List. Filters: `system_type`, `building_id`, `search`. Sort: `name`, `created_at`. |
| `…/systems` | POST | JWT; `owner`, `admin`, `engineer` | Create. Body: `{name, system_type, building_id?, description?}`. `201`. |
| `…/systems/{system_id}` | GET | JWT; any member | Get. |
| `…/systems/{system_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update. |
| `…/systems/{system_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Schema:** `{id, organisation_id, project_id, building_id, name, system_type, description, created_at, updated_at, created_by}`.

---

## 12. Equipment

Base: `/api/v1/projects/{project_id}/equipment`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/equipment` | GET | JWT; any member | List. Filters: `system_id`, `building_id`, `equipment_type`, `search`. Sort: `name`, `created_at`. |
| `…/equipment` | POST | JWT; `owner`, `admin`, `engineer` | Create. Body: `{name, tag?, equipment_type, system_id?, building_id?, manufacturer?, model?, location?}`. `201`. |
| `…/equipment/{equipment_id}` | GET | JWT; any member | Get. |
| `…/equipment/{equipment_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update. |
| `…/equipment/{equipment_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Schema:** `{id, organisation_id, project_id, system_id, building_id, name, tag, equipment_type, manufacturer, model, location, metadata, created_at, updated_at, created_by}`.

---

## 13. Controllers

Base: `/api/v1/projects/{project_id}/controllers`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/controllers` | GET | JWT; any member | List. Filters: `equipment_id`, `system_id`, `controller_type`, `vendor`, `search`. |
| `…/controllers` | POST | JWT; `owner`, `admin`, `engineer` | Create. Body: `{name, controller_type, equipment_id?, system_id?, vendor?, model?, firmware_version?, network_address?}`. `201`. |
| `…/controllers/{controller_id}` | GET | JWT; any member | Get. |
| `…/controllers/{controller_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update. |
| `…/controllers/{controller_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Schema:** `{id, organisation_id, project_id, equipment_id, system_id, name, controller_type, vendor, model, firmware_version, network_address, metadata, created_at, updated_at, created_by}`.

> `network_address` is informational only in the MVP. No endpoint uses it to open a live connection.

> **Phase 2 implementation (2026-12-09, backend):** §§10–13 are
> implemented. Differences from the tables above: collection routes are
> nested under the project (`/projects/{project_id}/buildings`, …) but
> item routes are flat (`/buildings/{building_id}`,
> `/systems/{system_id}`, `/equipment/{equipment_id}`,
> `/controllers/{controller_id}`); every list returns the §3
> pagination envelope; controllers carry `building_id` and require at
> least one of `building_id` / `system_id` / `equipment_id`; equipment
> requires `system_id`; all four resources carry `code`, `description`
> and `metadata`. Parent ids are validated against the same project and
> organisation (a parent from another project/org returns `404`).

---

## 14. IO Points

Base: `/api/v1/projects/{project_id}/io-points`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/io-points` | GET | JWT; any member | List. Filters: `controller_id`, `equipment_id`, `system_id`, `point_type`, `is_critical`, `search` (tag/name). Sort: `tag`, `name`, `created_at`. Page-based (TanStack Table in the frontend). |
| `…/io-points` | POST | JWT; `owner`, `admin`, `engineer` | Create one point. Body: `{name, tag, point_type, controller_id?, equipment_id?, system_id?, signal_type?, engineering_unit?, description?, is_critical?}`. `201`. |
| `/api/v1/io-points/template` | GET | JWT; any member | Download the CSV import template (header row + one example row). (Phase 2.) |
| `/api/v1/io-points/import` | POST | JWT; `owner`, `admin`, `engineer` | Bulk import from a CSV file (multipart `file`). **CSV only** — XLSX is not implemented (openpyxl is not in `requirements.txt`). Validates all rows first, imports the valid ones, and reports per-row errors for invalid rows without failing the whole file. A tag that already exists in the same org+project updates the point in place. Returns `{imported, updated, skipped, failed, errors: [{row, tag, errors: [...]}]}`. Audited. (Phase 2.) |
| `/api/v1/io-points/export` | POST | JWT; any member | Export the point list as CSV (body: `{project_id?}`). Contains only the active organisation's rows. Audited. (Phase 2.) |
| `…/io-points/{io_point_id}` | GET | JWT; any member | Get. |
| `…/io-points/{io_point_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update. |
| `…/io-points/{io_point_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |
| `/api/v1/io-points/validate` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Validate a point list. **Accepts a JSON body** `{project_id?, rows: [...]}` (JSON was chosen over a CSV upload for this endpoint); each row uses the CSV columns below. Returns `{total_rows, rows_with_issues, issues: [{row, tag, errors: [...]}]}`. A tag that already exists in the DB is reported as an issue here (unlike import, where it updates in place). (Phase 2.) |

**CSV columns** (import template, import file, export file): `tag, project_id, project_code, controller_tag, controller_id, equipment_tag, equipment_id, system_tag, signal_type, engineering_unit, description, is_critical`. `row` in import/validate issues is the 1-based line number in the CSV file (header is row 1); for JSON `/validate` it is the 1-based index in the submitted list. Reference tags resolve by code, then tag, then name, within the same organisation (and project, where applicable).

**Validation rules (import + validate):** `tag` required; `signal_type` required and in the allowlist `AI, AO, DI, DO, AV, BV, MSI, MSO` (note: `MSI`/`MSO` are the import allowlist's multi-state values; the single-point API also accepts the Phase 0 free-form values); `engineering_unit`, when given, in the allowlist `%, °C, °F, Pa, kPa, bar, m3/h, l/s, ppm, V, A, kW, W, kWh, m, mm, Hz, rpm, lux, dB, m/s, kg, —` (unitless); `is_critical` must parse as a boolean (`true/false/1/0/yes/no`); project must resolve via `project_id` or `project_code` within the active organisation; controller/equipment/system references must resolve within the same organisation/project; duplicate tags within the file and (for `/validate`) against existing DB rows in the organisation are errors.

**IO point schema:** `{id, organisation_id, project_id, controller_id, equipment_id, system_id, name, tag, point_type, signal_type, engineering_unit, description, is_critical, metadata, created_at, updated_at, created_by}`.

`point_type` values: `AI`, `AO`, `DI`, `DO`, `AV`, `BV`, `MV`.

---

## 15. Documents and Revisions

Base: `/api/v1/documents` (flat routes — the Phase 0 nested base
`/projects/{project_id}/documents` is not used in Phase 2; the project
is an optional field on upload, and list/get filter by `project_id`).

### 15.1 Documents

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/documents` | GET | JWT; any member | List (pagination envelope). Filters: `project_id`, `search`. |
| `/api/v1/documents` | POST | JWT; `owner`, `admin`, `engineer` | Upload a document (multipart: `file` required; `project_id?`, `name?` defaulting to the filename, `description?`). Creates the document + revision 1. `201`. Duplicate hash in the same org → `409 duplicate_document` (see below). |
| `/api/v1/documents/{document_id}` | GET | JWT; any member | Get metadata + `current_revision` + `revision_count` + `revisions` (newest first). |
| `/api/v1/documents/{document_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update `name`/`description`/`project_id`. |
| `/api/v1/documents/{document_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete document (stored files are removed only by retention/GC). Audited. |
| `/api/v1/documents/{document_id}/download` | GET | JWT; any member | Download the current revision's file (streamed response, `Content-Disposition: attachment`). Audited (`read` + download). |
| `/api/v1/documents/{document_id}/revisions` | GET | JWT; any member | List revisions (newest first, pagination envelope). |
| `/api/v1/documents/{document_id}/revisions` | POST | JWT; `owner`, `admin`, `engineer` | Upload a new revision (multipart: `file`). Always creates a new revision, even for identical bytes (same-document rule). `201`. |
| `/api/v1/documents/{document_id}/revisions/{revision_id}/download` | GET | JWT; any member | Download that revision. Audited. |

**Upload limits:** maximum file size **25 MB** (configurable via
`MAX_UPLOAD_MB`, default 25); exceeding it returns `413
file_too_large`. **MIME allowlist** (by file extension, which is the
authority — the client-supplied multipart content type is not
trusted): `.pdf`, `.docx`, `.xlsx`, `.csv`, `.png`, `.jpg`/`.jpeg`,
`.txt`, `.dwg` (AutoCAD drawings are core BMS artefacts); anything
else returns `415 unsupported_media_type`. Files are stored under
tenant-prefixed keys (`org/<organisation_id>/documents/<document_id>/r<revision_number>/<filename>`)
in local filesystem storage (`STORAGE_PATH`, default `./storage`) in
Phase 2; the storage interface is designed so an S3 implementation can
replace it in Phase 6 — **S3 is NOT live**. The API never returns a raw
storage credential. Uploaded files are never committed (`storage/` is
in `.gitignore`).

**Duplicate rule (roadmap §4 exit criterion):** before storing, the
SHA-256 of the uploaded file is checked against all revisions of all
documents in the active organisation. A match on a *different*
document returns `409 duplicate_document` with
`details.existing_document_id` (and `existing_document_name`) and
nothing is created or stored. A match on the *same* document (via
`POST /{id}/revisions`) creates a new revision. A hash match in
another organisation is never revealed.

**Document schema:** `{id, organisation_id, project_id, name, description, current_revision_id, current_revision, revision_count, created_at, updated_at, created_by}`. (`title`/`document_type`/`status` from the Phase 0 schema are not implemented in Phase 2 — see `DATABASE_SCHEMA.md` §5.1.)

**Revision schema:** `{id, document_id, revision_number, filename, content_type, size_bytes, sha256, storage_path, uploaded_by, created_at}`.

---

## 16. Requirements

Base: `/api/v1/projects/{project_id}/requirements`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/requirements` | GET | JWT; any member | List. Filters: `status`, `category`, `priority`, `ai_extracted`, `search`. Sort: `reference`, `created_at`. |
| `…/requirements` | POST | JWT; `owner`, `admin`, `engineer` | Create. Body: `{reference, title, description?, category?, priority?, source_document_id?}`. `201`. |
| `…/requirements/{requirement_id}` | GET | JWT; any member | Get. |
| `…/requirements/{requirement_id}` | PATCH | JWT; `owner`, `admin`, `engineer`, `qa` | Update. `qa` may update `status` only (enforced in the service layer). **Phase 3 deviation:** PATCH cannot set status `verified` or `rejected` (400 — use `/verify` / `/reject`); `verified_by`/`verified_at` are set only by those endpoints, not by PATCH. |
| `…/requirements/{requirement_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |
| `…/requirements/{requirement_id}/verify` | POST | JWT; `qa`, `owner`, `admin` | Mark verified: sets `verified_by`/`verified_at`, `status=verified`. Body: `{note?}`. |
| `…/requirements/{requirement_id}/reject` | POST | JWT; `qa`, `owner`, `admin` | Mark rejected: sets `verified_by`/`verified_at`, `status=rejected`. Body: `{note?}`. (Phase 3 addition — the reject endpoint is the counterpart to verify.) |
| `…/requirements/extract` | POST | JWT; `owner`, `admin`, `engineer` | AI extraction from a document (creates an `ai_session`; see §28). Body: `{document_id, project_id?, task?, authorised_to_send_externally?}`. `task`, if given, must be `analyse_document`. Returns `202` with the completed session (see §28). (Phase 3 — implemented.) |

**Requirement schema:** `{id, organisation_id, project_id, source_document_id, reference, title, description, category, priority, status, ai_extracted, ai_session_id, verified_by, verified_at, created_at, updated_at, created_by}`.

**Phase 3 implementation notes (2026-12-09):** CRUD, verify, reject and extract are implemented. Extracted references are auto-assigned sequentially per project (`REQ-001`, `REQ-002`, …); manually created requirements supply their own `reference` (duplicate → 409). Review findings from `review_engineering_requirements` (§28) are advisory only and never change a requirement's status. `status` values: `draft`, `in_review`, `approved`, `implemented`, `verified`, `rejected`.

---

## 17. Control Sequences (SDS/SOO)

Base: `/api/v1/projects/{project_id}/control-sequences`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/control-sequences` | GET | JWT; any member | List. Filters: `sequence_type` (`sds`/`soo`), `status`, `system_id`, `search`. Sort: `reference`, `created_at`. |
| `…/control-sequences` | POST | JWT; `owner`, `admin`, `engineer` | Create version 1. Body: `{reference, title, sequence_type, content, system_id?, source_document_id?}`. `201`. |
| `…/control-sequences/{sequence_id}` | GET | JWT; any member | Get (a specific version). |
| `…/control-sequences/{sequence_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update draft fields (`content`, `title`). Approved sequences are not edited in place — create a new version. **Phase 3:** PATCH is allowed only for `draft`/`in_review` sequences; `approved`/`superseded`/`archived` → 409. |
| `…/control-sequences/{sequence_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |
| `…/control-sequences/{sequence_id}/new-version` | POST | JWT; `owner`, `admin`, `engineer` | Create the next version (copies content; version = max+1, status `draft`; the old version becomes `superseded` when the new one is approved). `201`. |
| `…/control-sequences/{sequence_id}/approve` | POST | JWT; `owner`, `admin`, `engineer` | Approve: sets `status=approved`, `approved_by`/`approved_at`, and supersedes other approved versions of the same reference. Body: `{note?}`. Approving an already-approved version → 409. |
| `…/control-sequences/draft` | POST | JWT; `owner`, `admin`, `engineer` | AI-draft a sequence via the gateway. Body: `{reference, title, sequence_type, system_id?, source_document_id?, provider?, model?, authorised_to_send_externally?}`. Returns `202` with the completed session and the created sequence (`ai_generated: true`, status `draft`, unverified). Requires a configured provider — with no provider it returns `422 provider_not_configured` and creates nothing. Duplicate reference → 409 before any provider call. (Phase 3 — implemented.) |

**Schema:** `{id, organisation_id, project_id, system_id, reference, title, sequence_type, version, content, status, source_document_id, ai_generated, ai_session_id, approved_by, approved_at, created_at, updated_at, created_by}`.

> AI-generated sequences are labelled `ai_generated: true` and are unverified assistance until reviewed and approved by a human. Approval is a human action recorded here.

**Phase 3 implementation notes (2026-12-09):** CRUD, `new-version`, `approve` and AI `draft` are implemented (base path is `/api/v1/projects/{project_id}/control-sequences`; the Phase 0 name `/sequences` is not used). Sequence read responses also carry computed `unverified` (true unless `approved`) and `disclaimer` fields for AI-generated rows.

---

## 18. HLC

Base: `/api/v1/projects/{project_id}/hlc`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/hlc` | GET | JWT; any member | List. Filters: `status`, `check_type`, `control_sequence_id`, `search`. |
| `…/hlc` | POST | JWT; `owner`, `admin`, `engineer` | Create. Body: `{reference, title, description?, check_type?, control_sequence_id?, io_point_ids?[], outcome?, performed_by?, performed_at?}`. `201`. |
| `…/hlc/{hlc_id}` | GET | JWT; any member | Get (includes linked `io_point_ids`). |
| `…/hlc/{hlc_id}` | PATCH | JWT; `owner`, `admin`, `engineer`, `qa` | Update (`status`, `result`, `description`, `outcome`, `performed_by`, `performed_at`). `qa` may update `status`/`result`/`description`/`outcome`/`performed_by`/`performed_at` only. Replacing `io_point_ids` is allowed (replaces the link rows). |
| `…/hlc/{hlc_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Schema:** `{id, organisation_id, project_id, control_sequence_id, reference, title, description, check_type, status, result, outcome, performed_by, performed_at, io_point_ids, created_at, updated_at, created_by}`.

**Phase 4 revision (2026-12-09) — HLC = Hot Loop Check (CONFIRMED by Md):** a loop check performed with the control loop energised/live, verifying the full loop sensor/input → controller logic → actuator/output (including interlocks/alarms) for a control sequence, linked to its IO points, with a per-check outcome, tester, date, and notes. `outcome` values: `pass`, `fail`, `partial`, `not_run` (default `not_run`); `performed_by` is the tester (must be an existing user, else 400), `performed_at` the date the live check was performed; `result` remains the notes/outcome text. `check_type` allowlist: `full_loop`, `input`, `output`, `interlock`, `alarm`, `other` — the Phase 3 values `logic`/`energy` are dropped (400). The Phase 3 "high-level check/logic record" wording and the "unconfirmed" note are superseded (migration 0005, `DATABASE_SCHEMA.md` §7.3). `status` uses the issue lifecycle (`open`, `in_progress`, `resolved`, `verified`, `closed`, `rejected`). Create/PATCH validate `control_sequence_id` (same project + org, else 404) and `io_point_ids` (same project + org, else 400); duplicate `reference` per project → 409.

---

## 19. Test Cases and Executions (FAT/SFAT, SAT)

Base: `/api/v1/projects/{project_id}/test-cases`.

### 19.1 Test cases

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/test-cases` | GET | JWT; any member | List. Filters: `test_type` (`fat`/`sfat`/`sat`), `status`, `search`. Sort: `reference`, `created_at`. |
| `…/test-cases` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Create. Body: `{test_type, reference, title, description?, preconditions?, steps[], expected_result?, requirement_ids?[], io_point_ids?[]}`. `201`. |
| `…/test-cases/{test_case_id}` | GET | JWT; any member | Get (includes linked requirement/io-point ids and latest execution summary). |
| `…/test-cases/{test_case_id}` | PATCH | JWT; `owner`, `admin`, `engineer`, `qa` | Update. |
| `…/test-cases/{test_case_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Test-case schema:** `{id, organisation_id, project_id, test_type, reference, title, description, preconditions, steps, expected_result, status, requirement_ids, io_point_ids, created_at, updated_at, created_by}`.

### 19.2 Test executions

Base: `/api/v1/projects/{project_id}/test-cases/{test_case_id}/executions`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/executions` | GET | JWT; any member | List executions (newest first). Cursor pagination (`?cursor=<execution id>&limit=`, response `{items, next_cursor, limit}`). Filters: `status`. |
| `…/executions` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Record an execution. Body: `{status, result_notes?, step_results?[], executed_at?}`. `201`. Executions are immutable — there is no PATCH or DELETE. |
| `…/executions/{execution_id}` | GET | JWT; any member | Get one execution. |
| `…/executions/{execution_id}/sign-off` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Sign off. Body: `{role: "witness"\|"approver"}`. Sets `witnessed_by`/`witnessed_at` or `approved_by`/`approved_at` to the current user — once only per role (second sign-off same role → 409), and only when the execution status is `passed` (else 422). |

**Execution schema:** `{id, test_case_id, executed_by, status, result_notes, step_results, evidence_storage_key, executed_at, witnessed_by, witnessed_at, approved_by, approved_at, created_at, created_by}`.

**Phase 4 additions to §19.2 (2026-12-09):** execution create accepts `step_results` (JSON list of `{step: int, result: pass|fail|skip|blocked, notes?}`) and the execution record carries it; the `sign-off` endpoint above is new; the test-case GET carries a `latest_execution` summary (`{id, status, executed_at, executed_by}`). **"Test plans" = the per-type grouping of test cases** (FAT/SFAT/SAT); there is no separate `test_plans` table or endpoint (see `DATABASE_SCHEMA.md` §8). Test-case `steps` entries are objects `{step, action, expected?}` (validated by the API). The executions list is the one list endpoint using cursor pagination rather than the §3 page envelope (its section states the style, per §3).

---

## 20. HVAC

Base: `/api/v1/projects/{project_id}/hvac-profiles`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/hvac-profiles` | GET | JWT; any member | List. Filters: `system_id`, `equipment_id`, `profile_type`. |
| `…/hvac-profiles` | POST | JWT; `owner`, `admin`, `engineer` | Create. Body: `{name, profile_type, system_id?, equipment_id?, settings{}}`. `201`. |
| `…/hvac-profiles/{profile_id}` | GET | JWT; any member | Get. |
| `…/hvac-profiles/{profile_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update. |
| `…/hvac-profiles/{profile_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Schema:** `{id, organisation_id, project_id, system_id, equipment_id, name, profile_type, settings, created_at, updated_at, created_by}`.

> HVAC profiles are engineering data (schedules, setpoints). They are not a live control path.

**Phase 4 implementation (2026-12-09):** profile CRUD is implemented exactly per the table above. `settings` must be a JSON object (validated by the API).

### 20.1 HVAC templates (Phase 4)

Built-in template definitions in code (AHU, FCU, VAV, chiller plant, pump set) — there is no `hvac_templates` DB table. Applying a template is explicit only, never automatic.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/hvac-templates` | GET | JWT; any member | List built-in templates: `[{key, name, description, system_type, equipment: [...], io_points: [...], sequence_outline}]`. |
| `…/hvac-templates/{key}/apply` | POST | JWT; `owner`, `admin`, `engineer` | Apply a template. Body: `{name_prefix?, building_id?, system_name?}`. Creates, in one transaction, a system + equipment + IO points + hvac_profiles + one control-sequence DRAFT (SDS). Returns `201 {system_id, equipment_ids, io_point_ids, profile_ids, control_sequence_id}`. A tag clash (e.g. re-applying with the same prefix) → 409 and nothing is created. Unknown template → 404; unknown `building_id` → 404. |

`name_prefix` defaults to the template's default prefix (e.g. `AHU-01`); `{prefix}` in template names/tags is replaced by it. `system_name` defaults to `"<Template name> System"`. The SDS draft reference is `SEQ-<KEY>-01` (incremented on clash). Created rows are labelled template-derived (`template_key` in the system/equipment/IO-point `metadata` JSON; the sequence content carries a template header).

---

## 21. BACnet and Modbus (Offline Tools)

These endpoints support **offline** import/export/validation of mapping files. **No endpoint in this section opens a live network connection to a device.**

### 21.1 BACnet mappings

Base: `/api/v1/projects/{project_id}/bacnet-mappings`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/bacnet-mappings` | GET | JWT; any member | List. Filters: `io_point_id`, `object_type`, `search` (object_name). |
| `…/bacnet-mappings` | POST | JWT; `owner`, `admin`, `engineer` | Create one mapping. Body: `{io_point_id?, device_instance?, object_type?, object_instance?, object_name?}`. Duplicate key in the project → 409; other validation errors → 400. `201`. |
| `…/bacnet-mappings/import` | POST | JWT; `owner`, `admin`, `engineer` | Import mappings from a CSV file (multipart `file`). Returns `{created, skipped, errors[]}` (per-row errors, no whole-file failure). (Phase 4.) |
| `…/bacnet-mappings/export` | GET | JWT; any member | Export mappings as CSV. Audited. (Phase 4.) |
| `…/bacnet-mappings/validate` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Validate a JSON list of rows. Body: `{rows: [...]}`. Returns `{total_rows, rows_with_issues, issues: [{row, tag?, errors: [...]}]}`. (Phase 4.) |
| `…/bacnet-mappings/{mapping_id}` | GET / PATCH / DELETE | JWT; as per §14 roles | Get / update / soft-delete one mapping. |

**Schema:** `{id, organisation_id, project_id, io_point_id, device_instance, object_type, object_instance, object_name, source_file_storage_key, created_at, updated_at, created_by}`.

**CSV columns:** `io_point_id, device_instance, object_type, object_instance, object_name`.

**Validation rules (import + validate + single create/PATCH):** `device_instance` / `object_instance` integers ≥ 0; `object_type` in (`analog-input`, `analog-output`, `analog-value`, `binary-input`, `binary-output`, `binary-value`, `multi-state-input`, `multi-state-output`, `other`); duplicate (`device_instance`, `object_type`, `object_instance`) within the project (DB rows) and within the submitted file → error; a supplied `io_point_id` must resolve to an IO point in the same organisation + project. `row` in import/validate issues is the 1-based line number in the CSV file (header is row 1); for JSON `/validate` it is the 1-based index in the submitted list.

### 21.2 Modbus mappings

Base: `/api/v1/projects/{project_id}/modbus-mappings`. Same shape as §21.1, with fields `{io_point_id, device_address, register_type, register_address, data_type, source_file_storage_key}`. `register_type` values: `coil`, `discrete_input`, `holding_register`, `input_register`. Import/export/validate are Phase 4.

**CSV columns:** `io_point_id, device_address, register_type, register_address, data_type`.

**Validation rules:** `device_address` 0–247; `register_type` in (`coil`, `discrete_input`, `holding_register`, `input_register`); `register_address` ≥ 0; `data_type` in (`uint16`, `int16`, `uint32`, `int32`, `float32`, `bool`); duplicate (`device_address`, `register_type`, `register_address`) within the project and within the file → error; `io_point_id` must resolve in the same organisation + project.

**Phase 4 no-live-network evidence (2026-12-09):** no code path in this phase opens a live network connection to a device — verified by `tests/test_protocols.py::test_no_live_network_client_in_protocols`, which asserts (AST import scan) that the protocols modules import no socket/network client and no `bacpypes`/`pymodbus` library.

---

## 22. Siemens and Desigo CC Workspaces

> **No native Siemens ABT Site or Desigo CC integration is claimed or implied by these endpoints.** They organise project data for Siemens/Desigo work (Phase 5). Any future verified integration would be a separate, documented addition.

### 22.1 Siemens items

Base: `/api/v1/projects/{project_id}/siemens-items`. CRUD: `GET` (list; filters `item_type`, `io_point_id`, `equipment_id`, `search`), `POST` (`owner`/`admin`/`engineer`; `{reference, title?, item_type?, io_point_id?, equipment_id?, source?, payload{}}`), `GET /{id}`, `PATCH`, `DELETE` (soft-delete). Roles as per §14.

**Schema:** `{id, organisation_id, project_id, io_point_id, equipment_id, reference, title, item_type, source, payload, created_at, updated_at, created_by}`.

**Phase 5 implementation (2026-12-09):** CRUD is implemented exactly per the table above, plus (like the Phase 4 protocol tools) CSV import / CSV export / JSON validate. `item_type` values: `datapoint`, `program`, `device`, `note` (anything else → 400). Import/export/validate:

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/siemens-items/import` | POST | JWT; `owner`, `admin`, `engineer` | Import items from a CSV file (multipart `file`). Returns `{created, skipped, errors[]}` (per-row errors, no whole-file failure). |
| `…/siemens-items/export` | GET | JWT; any member | Export items as CSV. Audited. |
| `…/siemens-items/validate` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Validate a JSON list of rows. Body: `{rows: [...]}`. Returns `{total_rows, rows_with_issues, issues: [{row, tag?, errors: [...]}]}`. |

**CSV columns:** `reference, title, item_type, io_point_tag, io_point_id, equipment_tag, equipment_id, source`. An item is linked to an IO point / equipment by **tag within the same project + organisation** (the tag wins when both tag and id are given); an unknown tag is a per-row error, never a cross-organisation lookup. `reference` is required. `row` in import/validate issues is the 1-based line number in the CSV file (header is row 1); for JSON `/validate` it is the 1-based index in the submitted list. `source` defaults to `"imported file"` on import and `"manual"` on single create.

### 22.2 Desigo CC items

Base: `/api/v1/projects/{project_id}/desigo-items`. Identical shape to §22.1, including import/export/validate. `item_type` values: `datapoint`, `graphic`, `trend`, `alarm`, `note`.

---

## 23. Graphics

Base: `/api/v1/projects/{project_id}/graphics`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/graphics` | GET | JWT; any member | List. Filters: `graphic_type`, `system_id`, `status`, `search`. |
| `…/graphics` | POST | JWT; `owner`, `admin`, `engineer` | Create. Body: `{name, graphic_type, system_id?, definition{}, status?}`. `201`. |
| `…/graphics/{graphic_id}` | GET | JWT; any member | Get. |
| `…/graphics/{graphic_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update (`definition` is replaced wholesale; versioning is a later-phase concern). |
| `…/graphics/{graphic_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Schema:** `{id, organisation_id, project_id, system_id, name, graphic_type, definition, status, created_at, updated_at, created_by}`.

**Phase 5 implementation (2026-12-09):** CRUD is implemented exactly per the table above. Item routes are flat (`/graphics/{graphic_id}`), collection routes nested under the project. `definition` is `{elements: [{element_id, label, x, y, io_point_id?}]}`. Validation on create/PATCH (400): every bound `io_point_id` must exist in the same project + organisation; no duplicate `element_id`; no duplicate `io_point_id` binding within one graphic. **There is no rendering engine — the definition + bindings list IS the deliverable** (a frontend renders it).

---

## 24. Alarms

Base: `/api/v1/projects/{project_id}/alarms`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/alarms` | GET | JWT; any member | List. Filters: `state`, `severity`, `io_point_id`, `equipment_id`. Sort: `severity`, `created_at`. |
| `…/alarms` | POST | JWT; `owner`, `admin`, `engineer` | Create definition. Body: `{name, severity?, io_point_id?, equipment_id?, condition?, threshold_value?}`. `201`. |
| `…/alarms/{alarm_id}` | GET | JWT; any member | Get. |
| `…/alarms/{alarm_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update definition/state fields (except via acknowledge/resolve below). |
| `…/alarms/{alarm_id}/acknowledge` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Acknowledge: `state=acknowledged`, sets `acknowledged_by`/`acknowledged_at`. |
| `…/alarms/{alarm_id}/resolve` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Resolve: `state=resolved`, sets `resolved_at`. |
| `…/alarms/{alarm_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Schema:** `{id, organisation_id, project_id, io_point_id, equipment_id, name, severity, state, condition, threshold_value, acknowledged_by, acknowledged_at, resolved_at, created_at, updated_at, created_by}`.

**Phase 5 implementation (2026-12-09):** implemented exactly per the table above, with the state rules: `acknowledge` only from `active` (else 409) — sets `acknowledged_by`/`acknowledged_at`; `resolve` only from `active`/`acknowledged` (else 409) — sets `resolved_at`. PATCH updates definition fields only; `state` is not settable via PATCH (a `state` key is rejected by `extra='forbid'` → 400), so the state machine cannot be bypassed. History: `GET …/alarms/{alarm_id}/history` returns the alarm's state transitions derived from `audit_records` (`raised` on create, `acknowledged`, `resolved` — each with `from_state`/`to_state`, actor and timestamp), newest first, envelope-paginated. All state changes are audit-logged.

---

## 25. Trends

Base: `/api/v1/projects/{project_id}/trends`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/trends` | GET | JWT; any member | List trend definitions. Filters: `io_point_id`, `search`. |
| `…/trends` | POST | JWT; `owner`, `admin`, `engineer` | Create definition. Body: `{name, io_point_id?, interval_seconds?, unit?}`. `201`. |
| `…/trends/{trend_id}` | GET | JWT; any member | Get definition (+ latest `analysis_result`). |
| `…/trends/{trend_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update definition. |
| `…/trends/{trend_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |
| `…/trends/{trend_id}/series` | GET | JWT; any member | List sampled values. Cursor pagination. Query: `from`, `to` (ISO 8601), `limit`. Returns `{items: [{sampled_at, value, quality}], next_cursor}`. |
| `…/trends/{trend_id}/series` | POST | JWT; `owner`, `admin`, `engineer` | Ingest samples (bulk JSON `{samples: [{sampled_at, value, quality?}]}`) or upload a CSV file (multipart) — Phase 1 fixes the accepted shape; bulk JSON is the default. `201/202`. |
| `…/trends/{trend_id}/analyse` | POST | JWT; `owner`, `admin`, `engineer` | Run analysis (min/max/mean, anomaly flags). Updates `analysis_result`. Returns `202` if async. (Phase 5.) |

**Trend schema:** `{id, organisation_id, project_id, io_point_id, name, interval_seconds, unit, analysis_result, created_at, updated_at, created_by}`.

**Phase 5 implementation (2026-12-09):** definitions CRUD + series + analysis are implemented. Ingest (`POST .../series`) accepts bulk JSON `{samples: [{sampled_at, value, quality?}]}` (default) OR a multipart CSV upload (columns `sampled_at,value,quality`); per-row errors are reported without failing the file, and the response is `{created, updated, skipped, errors[]}`. **Duplicate `(trend_id, sampled_at)` is an UPSERT**: the later sample updates the stored `value`/`quality` (enforced by the unique index in migration 0007). Series listing is cursor pagination as §3 states (`cursor` is an opaque encoding of the last returned `sampled_at`; rows oldest first; `from`/`to` ISO 8601 filters; `limit` 1–100, default 50). `POST .../analyse` returns the analysis, storing it in `trends.analysis_result`: `{count, min, max, mean, stddev, bad_quality_count, gaps[], anomalies[]}`. Gap rule: an interval between consecutive samples longer than 2× `interval_seconds` (or, when no interval is configured, 2× the median observed interval), capped at the first 50 gaps (`{from, to, gap_seconds}`). Anomaly rule: a non-NULL sample whose value lies outside mean ± 3× standard deviation (`{sampled_at, value, reason}`); rows with `quality='bad'` are counted in `bad_quality_count` and are not treated as anomalies by themselves. All offline — no live polling, no polling code.

**Phase 6 implementation (2026-12-09):** `POST .../analyse` is now
wired into Celery (`analyse_trend_task`, `trends` queue): with a
reachable Redis broker the task runs in a worker and the endpoint
awaits the result (up to 30 s); if the broker is unreachable the
endpoint falls back to the same shared computation in-process
(`app/core/trend_analysis.py`), so the response contract is
unchanged. A real worker run was verified live in Phase 6 (see
`IMPLEMENTATION_STATUS.md`).

---

## 26. QA/QC

Base: `/api/v1/projects/{project_id}/qa-qc-issues`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/qa-qc-issues` | GET | JWT; any member | List. Filters: `status`, `severity`, `category`, `assigned_to`, `search`. Sort: `severity`, `created_at`. |
| `…/qa-qc-issues` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Create. Body: `{reference, title, description?, severity?, category?, related_io_point_id?, related_equipment_id?, related_test_case_id?, assigned_to?, due_at?}`. `201`. |
| `…/qa-qc-issues/{issue_id}` | GET | JWT; any member | Get. |
| `…/qa-qc-issues/{issue_id}` | PATCH | JWT; `owner`, `admin`, `engineer`, `qa` | Update (status transitions, assignment, resolution notes). `qa` may update any field on an issue. |
| `…/qa-qc-issues/{issue_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |
| `…/qa-qc-issues/{issue_id}/comments` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Add a comment. Body: `{text}`. Records author + timestamp in `qa_qc_comments`, audit-logged. `201`. |
| `…/qa-qc-issues/{issue_id}/comments` | GET | JWT; any member | List comments (envelope, oldest first). |

**Schema:** `{id, organisation_id, project_id, reference, title, description, severity, status, category, related_io_point_id, related_equipment_id, related_test_case_id, assigned_to, due_at, resolved_at, verified_at, created_at, updated_at, created_by}`.

**Comment schema:** `{id, issue_id, author_id, text, created_at, updated_at, created_by}`.

**Phase 5 implementation (2026-12-09):** CRUD + comments are implemented. Status lifecycle (enforced in code; illegal transition → 422):

| From | May go to |
|---|---|
| `open` | `in_progress`, `rejected` |
| `in_progress` | `resolved`, `rejected` |
| `resolved` | `verified`, `in_progress` |
| `verified` | `closed`, `resolved` |
| `closed`, `rejected` | — (terminal) |

Entering `resolved` stamps `resolved_at`; entering `verified` stamps `verified_at`. `reference` is unique per project (409 on clash). `related_*` ids must belong to the same project + organisation (else 400); `assigned_to` must be a member of the organisation (else 400). Severity uses `issue_severity` (`critical`, `major`, `minor`, `observation`).

---

## 27. Handover

Base: `/api/v1/projects/{project_id}/handover-packages`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `…/handover-packages` | GET | JWT; any member | List. Filters: `status`, `search`. |
| `…/handover-packages` | POST | JWT; `owner`, `admin`, `engineer` | Create. Body: `{name, checklist?[], document_ids?[]}`. `201`. |
| `…/handover-packages/{package_id}` | GET | JWT; any member | Get (includes linked `document_ids` and checklist). |
| `…/handover-packages/{package_id}` | PATCH | JWT; `owner`, `admin`, `engineer` | Update (name, checklist, linked documents). |
| `…/handover-packages/{package_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |
| `…/handover-packages/{package_id}/sign-off` | POST | JWT; `owner`, `admin` | Sign off: `status=signed_off`, sets `signed_off_by`/`signed_off_at`. Body: `{note?}`. |
| `…/handover-packages/{package_id}/manifest` | GET | JWT; any member | JSON manifest `{package, documents[], checklist, qa_qc_summary, test_summary, hlc_summary, readiness}`. |
| `…/handover-packages/{package_id}/manifest.csv` | GET | JWT; any member | The same manifest as CSV (audited download). |

**Schema:** `{id, organisation_id, project_id, name, status, checklist, document_ids, signed_off_by, signed_off_at, notes, readiness, created_at, updated_at, created_by}`.

**Phase 5 implementation (2026-12-09):** CRUD + sign-off + manifest are implemented. Sign-off only from `ready` (else 422), once only (a second sign-off → 409), audit-logged. PATCH cannot set status `signed_off` directly (422 — use the sign-off endpoint). PATCH replaces the checklist and the linked documents; when a checklist item is marked `done=true` via PATCH and carries no stamp, the server stamps `done_by` (current user) and `done_at` (now). Linked documents must exist in the organisation and belong to this project (or be organisation-level, `project_id` null); a deleted document cannot be linked (400). **Readiness rule** (computed on every package GET, in `readiness: {ready, missing}`): `ready` is true only when `missing` is empty. `missing` lists: `"no linked documents"` when the package links no documents; `"linked document <id> is deleted"` for any soft-deleted linked document; `"QA/QC issue <reference> is not verified/closed (status is '<status>')"` for any QA/QC issue in the project whose status is not `verified` or `closed`; `"test case <reference> has no passed execution"` for any test case in the project with no `passed` execution; `"HLC <reference> outcome is '<outcome>' (not 'pass')"` for any HLC record in the project whose outcome is not `pass`.

---

## 28. AI Gateway

Base: `/api/v1/ai`. Full behaviour: `AI_PROVIDER_ARCHITECTURE.md`. All AI endpoints are entitlement-checked (AI quota) and audit-logged. **No AI endpoint accepts or returns provider credentials.**

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/ai/providers` | GET | JWT; any member | List configured providers and health: `[{provider, model?, healthy, latency_ms?, last_checked_at}]`. No credentials. **Only configured providers are listed** — a provider with no key/base URL is not listed at all (use `GET /api/v1/ai/health`, which reports all four providers with `configured`/`not_configured` status). |
| `/api/v1/ai/providers/{provider}/health` | GET | JWT; `owner`, `admin` | Health check for one provider (calls `IAiProvider.check_health`). Unknown provider → 404. |
| `/api/v1/ai/sessions` | GET | JWT; any member | List AI sessions in the active org/project. Filters: `project_id`, `task_type`, `status`, `provider`. Page-based. |
| `/api/v1/ai/sessions` | POST | JWT; `owner`, `admin`, `engineer` | Start an AI session. Body: `{task_type, project_id?, document_id?, input, provider? (optional preference — routing may override), model?, structured_schema?, authorised_to_send_externally?}`. **Phase 3: sessions run inline (no Celery), so the response is `202` with the session's FINAL status (`completed` / `failed` / `cancelled`) and `ai_session_id`, not only `"running"`.** Clients may still poll `GET /ai/sessions/{id}`. The privacy gate (§28.1) runs before any provider call. Pre-call refusals (privacy gate 422 `ai_authorisation_required`, quota 403 `entitlement_required`, not-configured 422 `provider_not_configured`) are returned as error responses with `details.ai_session_id` and the session already marked `failed`; a failure during/after a provider call returns `202` with the session status `failed`. |
| `/api/v1/ai/sessions/{session_id}` | GET | JWT; any member | Get session status + result summary. Full AI output is returned here once completed; it is labelled `ai_generated: true` / `unverified: true` until human review. |
| `/api/v1/ai/sessions/{session_id}/cancel` | POST | JWT; `owner`, `admin`, `engineer` | Cancel a running session. Cancelling a terminal session → 409. |
| `/api/v1/ai/sessions/{session_id}/usage` | GET | JWT; `owner`, `admin` | Usage/cost records for the session. **Phase 3 deviation:** returns the standard pagination envelope (`{items, total_items, page, page_size, total_pages}`), not the bare array in the Phase 0 example. |
| `/api/v1/ai/analyse-document` | POST | JWT; `owner`, `admin`, `engineer` | Convenience endpoint for `analyse_document`: `{document_id, project_id?, task?, authorised_to_send_externally?}` → `202` with the completed session. `task`, if given, must be `analyse_document`. Two modes: (a) a provider is configured — provider extraction, requirements stored with `ai_extracted: true`; (b) no provider configured — deterministic local text parsing, clearly labelled `extraction_mode: "local"` / `"local extraction, no AI provider"`, requirements stored with `ai_extracted: false` and `ai_generated: false`. A document with no extractable text (e.g. a binary PDF — no PDF/DOCX text parser in Phase 3) → 422 `no_extractable_text`. (Phase 3 — implemented.) |
| `/api/v1/ai/review-requirements` | POST | JWT; `owner`, `admin`, `engineer` | Convenience endpoint for `review_engineering_requirements`: `{project_id, requirement_ids?[]}` → `202` with the completed session. Findings are advisory only and never change requirement status. Requires a configured provider (no local review in Phase 3) → 422 `provider_not_configured` otherwise. (Phase 3 — implemented.) |
| `/api/v1/ai/explain-issue` | POST | JWT; `owner`, `admin`, `engineer`, `qa` | Convenience endpoint for `explain_engineering_issue`: `{project_id, issue_id? \| description}` → `202` with the completed session. **Phase 5: `issue_id` is now resolved to the real QA/QC issue** — the endpoint fetches the issue's `reference`/`title`/`description`/`severity`/`status` (same project + organisation; unknown or cross-org id → 404 before any provider call) and uses them as the session input; `description` is optional extra context when `issue_id` is given and required when it is not. Requires a configured provider → 422 `provider_not_configured` otherwise. The AI result stays advisory, labelled `unverified`. (Phase 3 — implemented; Phase 5 — issue resolution.) |

**Phase 5 (2026-12-09):** `POST /ai/explain-issue` now resolves a real `issue_id` to the QA/QC issue (§28 table) instead of treating it as a reference-only string (Phase 3 deviation 8 — closed). The endpoint's role set is also corrected to the §28 table (`owner`/`admin`/`engineer`/`qa` — Phase 3 code allowed only owner/admin/engineer). No live provider call was verified in Phase 5 through the app; see `IMPLEMENTATION_STATUS.md` for the Gemini key status. **Phase 5 (2026-12-09) — default model change:** the Gemini adapter's built-in default model is now `gemini-3.5-flash-lite` (was `gemini-2.0-flash`, verified 404 "no longer available"; `gemini-2.5-flash` 404 for new AI Studio users; `generateContent` on `gemini-3.5-flash-lite` verified live HTTP 200 by the parent via direct curl, not through the app — the app's adapter cannot reach Google from this VM; Phase 6 explicit-proxy item). `AI_DEFAULT_MODEL` stays empty; Md can change the model with one config line. **Phase 4 (2026-12-09): the default provider is Gemini, decided by Md** (`AI_DEFAULT_PROVIDER=gemini` in `.env.example`, `ai_default_provider="gemini"` in `app/core/config.py`); `AI_DEFAULT_MODEL` stays empty so an unset model falls back to the Gemini adapter's built-in default model `gemini-2.0-flash` (see `app/ai/providers/gemini.py`) — no model version is hardcoded in config. The fallback list stays empty (no approved fallback yet). `GET /api/v1/ai/health` reports the default provider (`default_provider`) alongside each provider's `configured`/`not_configured` status; with no key it reports Gemini `not_configured` and refuses AI work honestly. Per-org monthly AI call quota: default **1000 calls/month/org** (`AI_MONTHLY_CALL_QUOTA_PER_ORG`), exceeded → 403 `entitlement_required`. The org AI consent flag (`organisations.ai_consent_external_providers`) is settable via `PATCH /organisations/{org_id}/ai-consent` (owner/admin). See `AI_PROVIDER_ARCHITECTURE.md` §17 for the routing table, fallback list, timeouts/retry and health-check numbers.

### 28.1 Privacy / authorisation gate

- If the request would send document content (or other confidential content) to an **external** provider, the gateway requires authorisation: either the organisation's `ai_consent_external_providers` flag, or an explicit per-request confirmation (`authorised_to_send_externally: true` in the request body, recorded on the `ai_sessions` row). Without it the API returns `422 ai_authorisation_required` and **no provider call is made**.
- The optional OpenAI-compatible **local** adapter is not an external provider for this gate; the gate still records the routing decision.
- See `AI_PROVIDER_ARCHITECTURE.md` §7 for the full rule.

### 28.2 AI response labelling

Every AI result in an API response carries:

```json
{
  "ai_generated": true,
  "unverified": true,
  "disclaimer": "AI-generated engineering assistance. Verify before use. Do not deploy to live equipment."
}
```

The exact disclaimer wording is fixed in Phase 3; the fields above are the contract.

---

## 29. Billing and Subscriptions

Base: `/api/v1/billing`. Payment processing is a Phase 6 concern; these endpoints model subscription records and entitlements. **No endpoint in this section accepts or returns card data or payment tokens.** No live billing provider exists — `BILLING_PROVIDER=stub` only (`IBillingProvider` + `StubBillingProvider`, `app/billing/__init__.py`); the stub is in-memory, test-mode only, no network, no card data.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/billing/plans` | GET | JWT; any member | List the plan catalogue (`subscription_plans`): `{id, key, name, seats, max_projects, max_io_points, ai_calls_per_month, is_active}`. Seeded plans: trial / starter / professional / enterprise (limits in `DATABASE_SCHEMA.md` §13.2). |
| `/api/v1/billing/subscriptions` | GET | JWT; `owner`, `billing_admin`, `admin` | Get the active subscription for the active organisation (single object, not a list). **Lazily creates a 14-day trial** when the org has no live subscription. |
| `/api/v1/billing/subscriptions` | POST | JWT; `owner`, `billing_admin` | Create / start a subscription. Body: `{plan_key}`. `201`. If a live subscription already exists on a different plan it changes plan; same plan → `409`. Unknown plan → `400`. |
| `/api/v1/billing/subscriptions/{subscription_id}` | PATCH | JWT; `owner`, `billing_admin` | Change plan / cancel (API §29 compat). Body: `{plan_key? \| status:"cancelled"?}`. |
| `/api/v1/billing/subscriptions/{subscription_id}/change-plan` | POST | JWT; `owner`, `billing_admin` | Change plan. Body: `{plan_key}`. |
| `/api/v1/billing/subscriptions/{subscription_id}/cancel` | POST | JWT; `owner`, `billing_admin` | Cancel (sets `status=cancelled`, `cancelled_at`). Re-cancel → `409`. |
| `/api/v1/billing/usage` | GET | JWT; `owner`, `billing_admin`, `admin` | Usage summary for the current month: `{plan_key, status, ai_calls, ai_calls_quota, ai_calls_remaining, ai_tokens, cost_estimate, currency, projects_used, projects_limit, seats_used, seats_limit, io_points_used, io_points_limit}`. |

**Subscription schema:** `{id, organisation_id, plan_key, status, seats, current_period_start, current_period_end, trial_ends_at, cancelled_at, external_subscription_id, external_customer_id, metadata, created_at, updated_at, created_by}`.

**Entitlement enforcement (Phase 6, 2026-12-09):** plan limits are
enforced server-side (`app/core/entitlements.py`) — project creation
(`check_project_limit`), IO point creation + CSV import
(`check_io_point_limit`), member invitation (`check_seat_limit`),
and the AI gateway monthly quota (the gateway uses the live
subscription's plan `ai_calls_per_month` when a live subscription
exists, else the global `AI_MONTHLY_CALL_QUOTA_PER_ORG` setting).
Exceeding a limit returns `403 entitlement_required` with
`details {limit, used, plan}`. All billing mutations are
audit-logged (`resource_type: subscription`).

---

## 30. Reporting

Base: `/api/v1/projects/{project_id}/reports` and `/api/v1/reports` (organisation-level).

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/projects/{project_id}/reports` | GET | JWT; any member | List reports for the project. Filters: `report_type`, `status`. |
| `/api/v1/projects/{project_id}/reports` | POST | JWT; `owner`, `admin`, `engineer` | Request a report (async). Body: `{name, report_type, parameters{}}`. Returns `202 {id, status:"pending"}`. Generation runs in Celery; the client polls `GET /{id}`. |
| `/api/v1/projects/{project_id}/reports/{report_id}` | GET | JWT; any member | Get report status/metadata. |
| `/api/v1/projects/{project_id}/reports/{report_id}/download` | GET | JWT; any member | Download the generated file (once `status=completed`). Audited. |
| `/api/v1/projects/{project_id}/reports/{report_id}` | DELETE | JWT; `owner`, `admin` | Soft-delete report record (file removed by retention/GC). |
| `/api/v1/reports` | GET | JWT; any member | List organisation-level reports (those with `project_id=null`). |

**Report schema:** `{id, organisation_id, project_id, name, report_type, status, storage_key, parameters, generated_by, generated_at, created_at, updated_at, created_by}`.

**Phase 6 implementation (2026-12-09):** report generation is now
wired into Celery (`generate_report_task`, `reports` queue) with
the same pattern as §25: with a reachable Redis broker the task
runs in a worker (verified live — see
`IMPLEMENTATION_STATUS.md`); if the broker is unreachable the
endpoint falls back to the same in-process generators, so the 202
response contract is unchanged. A real worker run was verified in
Phase 6. Report types `project_summary`, `io_list`, `test_summary`.
**Deviation closed:** the Phase 4 "generated in-process" note no
longer applies when a worker is running; it remains the fallback
when no broker is reachable. **Download format: CSV for all three types** (CSV for `io_list`/`test_summary`; CSV for `project_summary` too — one format). Download is audited. Files are stored under `org/<organisation_id>/reports/<report_id>.csv` in local storage (S3 replacement is a Phase 6 item). Organisation-level reports (`project_id=null`) are listed at `GET /api/v1/reports`; flat `GET /api/v1/reports/{report_id}` and `GET /api/v1/reports/{report_id}/download` also exist (Phase 4 addition, for org-level reports). A download before `completed` returns 409.

---

## 31. Audit

Base: `/api/v1/audit`.

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/audit` | GET | JWT; `owner`, `admin` | List audit records for the active organisation. **Page-based pagination envelope (Phase 2)** — the Phase 0 spec said cursor pagination for audit; the envelope is the Phase 2 rule for every list endpoint. Filters: `action`, `resource_type`, `resource_id`, `user_id`. Sort: `created_at DESC` only. |
| `/api/v1/audit/{audit_id}` | GET | JWT; `owner`, `admin` | Get one audit record. |

Audit records are **read-only** via the API. There is no POST/PATCH/DELETE for audit records. See `DATABASE_SCHEMA.md` §14 and `TENANT_SECURITY_DESIGN.md` §7.

---

## 32. Versioning and Compatibility

- **Current version:** `v1` (`/api/v1/`). All endpoints in this document are v1.
- **Additive changes** (new optional fields, new endpoints, new enum values that clients must tolerate) stay in v1 and are noted in the API changelog (maintained from Phase 1).
- **Breaking changes** (removing/renaming a field, changing a type, changing auth, changing the error envelope) require a new version (`/api/v2/`) and a migration window; v1 continues to be served for a documented deprecation period.
- **Clients** (web frontend, future WinUI 3 desktop) must send no version other than the one they were built against, and must tolerate unknown fields in responses (forward compatibility).
- **OpenAPI:** The generated schema is versioned with the API; the frontend's generated client (if any) is regenerated from it in CI.

---

## 33. Rate Limits and Idempotency

- **Rate limits** (implemented in Phase 2, 2026-12-09 — in-memory
  sliding-window limiter, `app/core/rate_limit.py`): `POST
  /auth/login` — **5 attempts/minute per IP and 5 attempts/minute per
  account (email)** (either dimension trips the limit; every attempt
  counts, success or failure); `POST /auth/register` — **10
  attempts/hour per IP**. Exceeding a limit returns `429 rate_limited`
  with a `Retry-After` header (seconds). Limits are configurable via
  `LOGIN_RATE_LIMIT_PER_MINUTE` (default 5) and
  `REGISTER_RATE_LIMIT_PER_HOUR` (default 10). **Limitation:** the
  limiter is per-process only — in a multi-process deployment each
  process has its own counters, so the limit is approximate. A
  Redis-backed limiter is a Phase 6 item. (slowapi 0.1.9 is compatible
  with FastAPI 0.115.6 in principle, but the login policy is
  two-dimensional — per-IP *and* per-account — which slowapi's single
  key function per endpoint does not express cleanly, and the in-memory
  limiter avoids a new dependency; recorded here, not silently chosen.)
- **AI quota** (Phase 3, updated Phase 6): per-org monthly AI call quota. **Phase 6:** the quota is the live subscription's plan `ai_calls_per_month` when a live subscription exists (trial 100, starter 500, professional 5,000, enterprise 50,000 — `DATABASE_SCHEMA.md` §13.2), else the global default **1000 calls/month/org** (`AI_MONTHLY_CALL_QUOTA_PER_ORG`). Enforced in the gateway by counting `ai_usage_records` in the current UTC month; exceeded → `403 entitlement_required` with the session marked `failed`, and no provider call is made. This is an entitlement limit, not a rate limit — it is not a sliding window and has no `Retry-After` header.
- **Idempotency:** `POST` endpoints that create resources accept an optional `Idempotency-Key` header (Phase 1+). Replaying the same key within the retention window returns the original response instead of creating a duplicate. AI session creation and file uploads are the first endpoints where this matters; Phase 1 records which endpoints support it.
- **Request ids:** Every response carries an `X-Request-Id` header; clients should include it in bug reports. Server logs include it on every line for that request.

---

## 34. Deployment Configs and Edge Connectors (Phase 6)

### 34.1 Deployment configs

Base: `/api/v1/deployment-configs`. One active config per
organisation (second create → `409`). Config refs are **names
only** — the API rejects any ref containing `://`, `=`, `sk-`,
`ghp_`, `AKIA`, `password`/`secret`/`token`/`bearer` or spaces
(`400`). `backup_schedule_cron` must be a 5-field cron (`400`
otherwise). Writes are `owner`/`admin` only; all mutations are
audit-logged (`resource_type: deployment_config`).

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/deployment-configs` | POST | JWT; `owner`, `admin` | Create. Body: `{edition, database_ref?, storage_bucket_ref?, redis_ref?, ai_credentials_ref?, backup_schedule_cron?, backup_retention_days?, notes?}`. `201`. |
| `/api/v1/deployment-configs/current` | GET | JWT; any member | Get the active config for the active organisation. |
| `/api/v1/deployment-configs/{id}` | GET | JWT; any member | Get one config. |
| `/api/v1/deployment-configs/{id}` | PATCH | JWT; `owner`, `admin` | Update (same validation as create). |
| `/api/v1/deployment-configs/{id}` | DELETE | JWT; `owner`, `admin` | Soft-delete. |

**Schema:** `{id, organisation_id, edition, database_ref, storage_bucket_ref, redis_ref, ai_credentials_ref, backup_schedule_cron, backup_retention_days, notes, created_at, updated_at, created_by}`.

### 34.2 Edge Connectors (registration + health only)

Base: `/api/v1/edge-connectors`. **Scaffolding only — no live
network code, no device path.** Connectors are outbound-only and
read-only by default. Audit `actor_type='edge_connector'` is
reserved in the schema but **never emitted** (no connector exists
yet; asserted by `tests/test_phase6.py`).

| Endpoint | Method | Auth / Roles | Description |
|---|---|---|---|
| `/api/v1/edge-connectors` | POST | JWT; `owner`, `admin` | Register. Body: `{name, allowlist?}` — allowlist entries must be `domain:action` (`400` otherwise). `201`. Defaults: `status=registered`, `outbound_only=true`, `read_only=true`. |
| `/api/v1/edge-connectors` | GET | JWT; any member | List (envelope). |
| `/api/v1/edge-connectors/{id}` | GET | JWT; any member | Get one. |
| `/api/v1/edge-connectors/{id}` | PATCH | JWT; `owner`, `admin` | Update name/allowlist/status. |
| `/api/v1/edge-connectors/{id}` | DELETE | JWT; `owner`, `admin` | Soft-delete (revokes). |
| `/api/v1/edge-connectors/{id}/health` | POST | JWT; `owner`, `admin`, `engineer` | Connector reports health. Body: `{status?, details?}`. Records `last_seen_at` + `last_health`; revoked connector → `409`. |
| `/api/v1/edge-connectors/{id}/commands` | POST | JWT; `owner`, `admin` | Store a command (`{command, payload?}`) — **stored only, never executed**. Read-only connector → `403`; command not in the allowlist → `403`. `201 {status: "pending"}`. |
| `/api/v1/edge-connectors/{id}/commands` | GET | JWT; any member | List stored commands. |

**Schema:** `{id, organisation_id, name, status, outbound_only, read_only, allowlist, last_seen_at, last_health, created_at, updated_at, created_by}`.

---

*End of API_SPECIFICATION.md — Phase 1, 2026-12-09.*
