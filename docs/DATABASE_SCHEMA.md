# BMS Engineering Pro AI — Database Schema

| Field | Value |
|---|---|
| **Date** | 2026-12-09 |
| **Status** | Phase 5 backend — migration 0007 (Siemens/Desigo, graphics, alarms, trends, QA/QC incl. comments, handover) implemented (see §§9.4–9.5, 10, 11, 15.6); the rest of this schema is unchanged from Phase 4 |
| **Version** | 0.6.0 (Phase 5 backend) |
| **Database** | PostgreSQL 16 |
| **ORM / Migrations** | SQLAlchemy 2.0, Alembic 1.13+ |
| **Companion docs** | `FINAL_ARCHITECTURE.md` (product/stack), `TENANT_SECURITY_DESIGN.md` (RLS, RBAC), `API_SPECIFICATION.md` (how these tables are exposed) |

> All tables in this document are part of the single shared schema used by **both** editions (SaaS and Enterprise Private Cloud). Enterprise isolation is by separate database per deployment, not by a different schema — see `FINAL_ARCHITECTURE.md` §2 and `DEPLOYMENT_ARCHITECTURE.md`.

---

## Table of Contents

1. [Conventions](#1-conventions)
2. [Entity-Relationship Overview](#2-entity-relationship-overview)
3. [Core / Identity Tables](#3-core--identity-tables)
4. [Organisation and Project Tables](#4-organisation-and-project-tables)
5. [Document Tables](#5-document-tables)
6. [IO Engineering Tables](#6-io-engineering-tables)
7. [Requirements, SDS/SOO, and HLC Tables](#7-requirements-sdssoo-and-hlc-tables)
8. [Testing Tables (FAT/SFAT, SAT)](#8-testing-tables-fatsfat-sat)
9. [HVAC, Protocol, Siemens, and Desigo Tables](#9-hvac-protocol-siemens-and-desigo-tables)
10. [Graphics, Alarms, and Trends Tables](#10-graphics-alarms-and-trends-tables)
11. [QA/QC, Handover, and Reporting Tables](#11-qaqc-handover-and-reporting-tables)
12. [AI Tables](#12-ai-tables)
13. [Billing Tables](#13-billing-tables)
14. [Audit Table](#14-audit-table)
15. [Row-Level Security (RLS) Notes](#15-row-level-security-rls-notes)
16. [Migration Strategy](#16-migration-strategy)
17. [Seeding and Reference Data](#17-seeding-and-reference-data)
18. [Schema Change Checklist](#18-schema-change-checklist)

---

## 1. Conventions

### 1.1 Universal rules

| Rule | Detail |
|---|---|
| Primary keys | `id UUID PRIMARY KEY DEFAULT gen_random_uuid()` on every table. `pgcrypto` (or Postgres 16 built-in `gen_random_uuid()`) is enabled in the initial migration. Sequential ids are never exposed. |
| Audit fields | Every tenant table has `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `created_by UUID NULL REFERENCES users(id) ON DELETE SET NULL` (nullable for system/seed actions). `updated_at` is maintained by application code and/or a trigger; Phase 1 must pick one mechanism and use it everywhere. |
| Soft delete | `deleted_at TIMESTAMPTZ NULL` where listed as "soft-delete: yes" below. Soft-deleted rows are excluded from all list queries by default and are restorable by an admin. Hard delete is used only where listed, and only via a privileged operation. |
| Tenant scoping | Every tenant-owned table carries `organisation_id UUID NOT NULL REFERENCES organisations(id) ON DELETE CASCADE` **directly**, except the child tables listed in §1.3, which carry it transitively via a project FK. Direct `organisation_id` is the default; exceptions need a comment in the migration. |
| Timestamps | `TIMESTAMPTZ` everywhere. Application code stores UTC; presentation converts to the user's timezone. |
| Text | `TEXT` for free text, `VARCHAR(n)` only where a real length limit is a domain rule. |
| Enums | Postgres `ENUM` types for small, stable value sets (status, test type, role); a `CHECK` constraint or a lookup table where the set is expected to grow. New enum values require a migration. |
| JSON | `JSONB` for genuinely schemaless payloads only (e.g. `metadata`, provider raw usage). Anything queried regularly or needing a FK gets a real column/table. |
| Money | `NUMERIC(19,4)` for amounts; currency as ISO 4217 `CHAR(3)`. Cost estimates from AI usage are `NUMERIC(19,6)` (see §12). |
| Foreign keys | Real FKs everywhere. `ON DELETE` is stated per table below. `RESTRICT` is the default for master/reference data; `CASCADE` only where the child has no meaning without the parent. |
| Indexes | Every FK used in a list/filter query is indexed. `organisation_id` is indexed on every table that carries it. Composite indexes follow the common query pattern `(organisation_id, <parent_id>, created_at DESC)` or similar. |
| Uniqueness | Declared as `UNIQUE` constraints in the schema, not enforced only in application code. |
| Naming | Tables: plural `snake_case` (`io_points`). Columns: `snake_case`. FK columns: `<referenced_table_singular>_id` (e.g. `project_id`, `organisation_id`). Junction tables: `<a>_<b>` (e.g. none required in v1 beyond `memberships`). |

### 1.2 Status / enum types (defined in the initial migration)

```sql
CREATE TYPE user_status AS ENUM ('active', 'invited', 'suspended', 'deleted');
CREATE TYPE membership_role AS ENUM ('owner', 'admin', 'engineer', 'qa', 'viewer', 'billing_admin');
CREATE TYPE project_status AS ENUM ('draft', 'active', 'on_hold', 'completed', 'archived');
CREATE TYPE document_status AS ENUM ('draft', 'in_review', 'approved', 'superseded', 'archived');
CREATE TYPE requirement_status AS ENUM ('draft', 'in_review', 'approved', 'implemented', 'verified', 'rejected');
CREATE TYPE test_type AS ENUM ('fat', 'sfat', 'sat');
CREATE TYPE test_case_status AS ENUM ('draft', 'ready', 'deprecated');
CREATE TYPE test_execution_status AS ENUM ('not_run', 'in_progress', 'passed', 'failed', 'blocked', 'skipped');
CREATE TYPE alarm_severity AS ENUM ('critical', 'high', 'medium', 'low', 'info');
CREATE TYPE alarm_state AS ENUM ('active', 'acknowledged', 'resolved', 'suppressed');
CREATE TYPE issue_status AS ENUM ('open', 'in_progress', 'resolved', 'verified', 'closed', 'rejected');
CREATE TYPE issue_severity AS ENUM ('critical', 'major', 'minor', 'observation');
CREATE TYPE handover_status AS ENUM ('draft', 'in_review', 'ready', 'signed_off', 'rejected');
CREATE TYPE ai_session_status AS ENUM ('running', 'completed', 'failed', 'cancelled');
CREATE TYPE subscription_status AS ENUM ('trialing', 'active', 'past_due', 'cancelled', 'expired');
CREATE TYPE audit_action AS ENUM ('create', 'read', 'update', 'delete', 'login', 'logout',
  'export', 'ai_call', 'role_change', 'entitlement_change', 'restore');
```

> Role semantics are defined in `TENANT_SECURITY_DESIGN.md` §3. The enum above is the storage representation; the API exposes the same strings.

### 1.3 Tenant-scoping exceptions (transitive `organisation_id`)

The following child tables do **not** carry `organisation_id` directly. They are scoped through their parent, and the application must always join through the parent and filter by the parent's `organisation_id`. RLS policies for these tables (see §15) join to the parent. This exception exists only to avoid redundant denormalised columns on high-volume, strictly project-owned children; if a query pattern ever needs to filter these tables by organisation without joining the parent, the exception must be revisited and `organisation_id` added by migration.

| Table | Scoped via |
|---|---|
| `document_revisions` | `documents.organisation_id` via `document_id` |
| `test_executions` | `test_cases` → `projects.organisation_id` via `test_case_id` |
| `trend_series` (raw series rows, if stored in Postgres) | `trends` → `projects.organisation_id` via `trend_id` |
| `qa_qc_comments` (Phase 5) | `qa_qc_issues` → `projects.organisation_id` via `issue_id` |
| `handover_documents` (Phase 5 link table) | `handover_packages` → `projects.organisation_id` via `handover_package_id` |

All other tables in this document carry `organisation_id` directly. No other exceptions are permitted in Phase 1 without a recorded decision.

---

## 2. Entity-Relationship Overview

```
organisations ──< memberships >── users
     │                 │
     │                 └── (roles: owner/admin/engineer/qa/viewer/billing_admin)
     │
     ├──< projects ──< buildings
     │       │  └─< systems ──< equipment ──< controllers ──< io_points
     │       │  └─< documents ──< document_revisions
     │       │  └─< requirements
     │       │  └─< control_sequences ──< hlc_records
     │       │  └─< test_cases ──< test_executions
     │       │  └─< hvac_profiles, bacnet_mappings, modbus_mappings,
     │       │      siemens_items, desigo_items
     │       │  └─< graphics, alarms, trends ──< trend_series
     │       │  └─< qa_qc_issues, handover_packages
     │       │  └─< ai_sessions ──< ai_usage_records
     │       │  └─< reports
     │       │
     │       └── (every project child carries organisation_id)
     │
     ├──< subscription_records
     └──< audit_records (also global: user-level events with organisation_id nullable)
users ──< ai_sessions (as requester)
```

**Cardinalities (summary):** One organisation has many users (via memberships), many projects, and at most one *active* subscription record at a time (history is retained). One project has many buildings, systems, documents, requirements, sequences, test cases, graphics, alarms, trends, issues, and handover packages. One system has many equipment items; one equipment item has many controllers (or controllers belong to equipment — see §6); one controller has many IO points. One document has many revisions. One test case has many executions. One AI session has many usage records (one per provider call).

---

## 3. Core / Identity Tables

### 3.1 `users`

One row per human user. A user may belong to multiple organisations (via `memberships`). Authentication credentials are stored here in Phase 1's auth design; password hashes must use a modern adaptive hash (Argon2id preferred, bcrypt acceptable) — the exact choice is a Phase 1 decision and must be recorded.

> **Phase 1 decision (2026-12-09): bcrypt** (bcrypt 4.1.3, pinned). Argon2id
> was the preference in the Phase 0 text, but bcrypt is the pinned, verified
> choice for Phase 1 — recorded here and in `app/core/security.py`, not
> silently substituted. Migration 0002 adds `status`, `last_login_at` and
> `deleted_at` to this table.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK, `DEFAULT gen_random_uuid()` |
| `email` | CITEXT (or `TEXT` with lower-case unique index) | `NOT NULL`, unique (case-insensitive). Login identifier. |
| `full_name` | TEXT | `NOT NULL` |
| `password_hash` | TEXT | `NULL` allowed only for SSO/invited users without a password yet; never return in API responses. |
| `status` | `user_status` | `NOT NULL DEFAULT 'invited'` |
| `last_login_at` | TIMESTAMPTZ | NULL |
| `created_at` / `updated_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` |
| `created_by` | UUID → `users(id)` | NULL for self-registration / seed |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `UNIQUE (email)` (case-insensitive), `idx_users_status (status)`.
**RLS:** Users are readable by members of a shared organisation (for member lists) and by themselves; see `TENANT_SECURITY_DESIGN.md` §4. A user row itself has no `organisation_id` (a user spans organisations); scoping is via `memberships`.

### 3.2 `memberships`

Junction: user ↔ organisation, with a role. This is the RBAC anchor.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `user_id` | UUID → `users(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `role` | `membership_role` | `NOT NULL` |
| `invited_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `invited_at` | TIMESTAMPTZ | NULL |
| `accepted_at` | TIMESTAMPTZ | NULL |
| `created_at` / `updated_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` |
| `created_by` | UUID → `users(id)` | NULL |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** (removing a member soft-deletes the membership; re-invite restores it) |

**Constraints:** `UNIQUE (organisation_id, user_id)` where `deleted_at IS NULL` (partial unique index — a user has at most one active membership per organisation).
**Indexes:** `idx_memberships_org (organisation_id)`, `idx_memberships_user (user_id)`, `idx_memberships_org_user (organisation_id, user_id)`.

### 3.3 `roles` — representation note

Roles are stored as the `membership_role` enum on `memberships` (see §3.2). There is **no separate `roles` table in v1**. If per-organisation custom roles are ever required, that is a schema change (new `roles` + `role_permissions` tables) and must go through the Phase 6 / later-roadmap process — it is not assumed here. The entity list in `FINAL_ARCHITECTURE.md` names "Roles" as a concept; this section documents that the concept is realised as the enum on `memberships` in v1.

---

## 4. Organisation and Project Tables

### 4.1 `organisations`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `name` | TEXT | `NOT NULL` |
| `slug` | TEXT | `NOT NULL`, unique. URL-safe identifier, generated from name. |
| `edition` | TEXT | `NOT NULL DEFAULT 'saas'`, `CHECK (edition IN ('saas','enterprise'))` — deployment edition this org belongs to; informational, the deployment itself is selected by config (see `FINAL_ARCHITECTURE.md` §7). |
| `entitlements` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` — feature flags / limits (max projects, max seats, AI quota, enabled modules). Server-enforced; see `TENANT_SECURITY_DESIGN.md`. |
| `ai_consent_external_providers` | BOOLEAN | `NOT NULL DEFAULT FALSE` — organisation-level authorisation to send documents/content to external AI providers. The AI privacy gate reads this (see `AI_PROVIDER_ARCHITECTURE.md` §7). |
| `data_retention_days` | INTEGER | NULL = platform default; Enterprise may set per deployment. |
| `created_at` / `updated_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` |
| `created_by` | UUID → `users(id)` | NULL |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** (organisation deletion is a privileged, audited operation; data is retained per retention policy before hard purge) |

**Indexes:** `UNIQUE (slug)`, `idx_organisations_name (name)`.

### 4.2 `projects`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `name` | TEXT | `NOT NULL` |
| `code` | TEXT | NULL — customer project code / reference. Unique per organisation (see below). |
| `description` | TEXT | NULL |
| `status` | `project_status` | `NOT NULL DEFAULT 'draft'` |
| `client_name` | TEXT | NULL |
| `site_address` | TEXT | NULL |
| `started_at` / `target_completion_at` | DATE | NULL |
| `created_at` / `updated_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` |
| `created_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Constraints:** `UNIQUE (organisation_id, code)` where `code IS NOT NULL AND deleted_at IS NULL`.
**Indexes:** `idx_projects_org (organisation_id)`, `idx_projects_org_status (organisation_id, status)`, `idx_projects_org_created (organisation_id, created_at DESC)`.

### 4.3 `buildings`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `name` | TEXT | `NOT NULL` |
| `code` | TEXT | NULL |
| `address` | TEXT | NULL |
| `floors` | INTEGER | NULL, `CHECK (floors IS NULL OR floors >= 0)` |
| `floor_area_m2` | NUMERIC(12,2) | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_buildings_org (organisation_id)`, `idx_buildings_project (project_id)`, `UNIQUE (project_id, code)` where `code IS NOT NULL AND deleted_at IS NULL`.

> **Phase 2 implementation (2026-12-09, migration 0003):** `description`
> and `metadata` JSONB are added (the Phase 0 table had neither). The
> `UNIQUE (project_id, code)` constraint is NOT created in migration
> 0003 — code uniqueness is not enforced in Phase 2; it is a later
> hardening item, recorded here rather than silently omitted.

### 4.4 `systems`

A "system" is a BMS/HVAC system within a project (e.g. AHU system, chilled-water system). Optionally linked to a building.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `building_id` | UUID → `buildings(id)` | NULL, `ON DELETE SET NULL` |
| `name` | TEXT | `NOT NULL` |
| `system_type` | TEXT | `NOT NULL` — e.g. `hvac`, `chilled_water`, `ahu`, `lighting`, `access`, `other`. A `CHECK` or enum is a Phase 1 decision; free text with an API-validated allowlist is acceptable in v1. |
| `description` | TEXT | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_systems_org (organisation_id)`, `idx_systems_project (project_id)`, `idx_systems_building (building_id)`.

> **Phase 2 implementation (2026-12-09, migration 0003):** `code` and
> `metadata` JSONB are added (the Phase 0 table had neither).
> `system_type` is free text with an API-validated default of `other`
> (no enum/CHECK in Phase 2).

---

## 5. Document Tables

Original files live in S3-compatible object storage. Postgres stores metadata, the storage key, and the hash. **Never store file bytes in Postgres.**

### 5.1 `documents`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `title` | TEXT | `NOT NULL` |
| `document_type` | TEXT | `NOT NULL` — e.g. `specification`, `drawing`, `datasheet`, `sequence`, `manual`, `report`, `other`. API-validated allowlist in v1. |
| `status` | `document_status` | `NOT NULL DEFAULT 'draft'` |
| `current_revision_id` | UUID → `document_revisions(id)` | NULL — set after the first revision is created; `ON DELETE SET NULL`. Deferred FK (created after revisions table). |
| `storage_key` | TEXT | NULL until the first file is uploaded; tenant-prefixed (`org/<organisation_id>/projects/<project_id>/documents/<document_id>/…`). |
| `content_hash_sha256` | CHAR(64) | NULL until upload; used for duplicate detection (see §5.3). |
| `file_size_bytes` | BIGINT | NULL, `CHECK (file_size_bytes IS NULL OR file_size_bytes >= 0)` |
| `mime_type` | TEXT | NULL |
| `metadata` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` — extracted metadata (author, pages, source) |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** (storage object is removed only by a retention/GC job, not by the API delete) |

**Indexes:** `idx_documents_org (organisation_id)`, `idx_documents_project (project_id)`, `idx_documents_project_status (project_id, status)`, `idx_documents_hash (content_hash_sha256)` (for duplicate detection within an organisation — queries always add `organisation_id`).

> **Phase 2 implementation (2026-12-09, migration 0003) — deviations
> from the Phase 0 table above, recorded here:** the document row
> carries `name` + `description` (not `title` / `document_type` /
> `status`); `project_id` is NULLABLE (organisation-level documents
> exist); there is no `storage_key` / `content_hash_sha256` /
> `file_size_bytes` / `mime_type` on the document row — those per-file
> facts live on `document_revisions` (filename, content_type,
> size_bytes, sha256, storage_path); `current_revision_id` is a plain
> UUID string with **no FK** (avoids a circular DDL dependency between
> the two tables; the application sets it after each revision); the
> `metadata` JSONB column is not created in Phase 2. `document_type` /
> `status` / `metadata` are later-phase additions. Duplicate detection
> (§5.3) is implemented against `document_revisions.sha256` joined to
> `documents.organisation_id` (see `API_SPECIFICATION.md` §15).

### 5.2 `document_revisions`

One row per uploaded version of a document. Scoped transitively via `documents` (§1.3).

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `document_id` | UUID → `documents(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `revision_number` | INTEGER | `NOT NULL`, `CHECK (revision_number >= 1)` |
| `storage_key` | TEXT | `NOT NULL` — object-storage key for this revision's file |
| `content_hash_sha256` | CHAR(64) | `NOT NULL` |
| `file_size_bytes` | BIGINT | `NOT NULL`, `CHECK (file_size_bytes >= 0)` |
| `mime_type` | TEXT | NULL |
| `change_note` | TEXT | NULL |
| `created_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` |
| `created_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `updated_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` (revisions are immutable in practice; `updated_at` is retained for uniformity) |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **no** (revisions are immutable history; removal is via document deletion / retention only) |

**Constraints:** `UNIQUE (document_id, revision_number)`.
**Indexes:** `idx_doc_revisions_doc (document_id, revision_number DESC)`.

> **Phase 2 implementation (2026-12-09, migration 0003):** the
> revision row carries `filename`, `content_type`, `size_bytes`,
> `sha256`, `storage_path` and `uploaded_by` (the Phase 0 `storage_key`
> is implemented as `storage_path`; `change_note` is not created in
> Phase 2). Storage in Phase 2 is the local filesystem under
> `STORAGE_PATH` (default `./storage`); the storage interface is
> designed for an S3 replacement in Phase 6 — S3 is NOT live.

### 5.3 Duplicate detection

Before creating a revision, the service computes the SHA-256 of the uploaded file and queries `documents` (and `document_revisions`) for the same `organisation_id` + `content_hash_sha256`. On a match the API returns the existing document/revision (or a `409` with the duplicate's id, per `API_SPECIFICATION.md`) instead of storing a second copy. The hash is never treated as proof of identical *meaning* — only of identical bytes.

---

## 6. IO Engineering Tables

### 6.1 `equipment`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `system_id` | UUID → `systems(id)` | NULL, `ON DELETE SET NULL` |
| `building_id` | UUID → `buildings(id)` | NULL, `ON DELETE SET NULL` |
| `name` | TEXT | `NOT NULL` |
| `tag` | TEXT | NULL — equipment tag (e.g. `AHU-01`). Unique per project where set. |
| `equipment_type` | TEXT | `NOT NULL` — e.g. `ahu`, `chiller`, `pump`, `fan`, `vav`, `sensor`, `other` (API-validated allowlist in v1) |
| `manufacturer` | TEXT | NULL |
| `model` | TEXT | NULL |
| `location` | TEXT | NULL |
| `metadata` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Constraints:** `UNIQUE (project_id, tag)` where `tag IS NOT NULL AND deleted_at IS NULL`.
**Indexes:** `idx_equipment_org (organisation_id)`, `idx_equipment_project (project_id)`, `idx_equipment_system (system_id)`.

> **Phase 2 implementation (2026-12-09, migration 0003):** `code` and
> `description` are added. `system_id` is required at the API level
> (equipment belongs to a system) but stays nullable in the database.
> The `UNIQUE (project_id, tag)` constraint is NOT created in
> migration 0003 — tag uniqueness is enforced in application code on
> create only in Phase 2; the DB constraint is a later hardening item.

### 6.2 `controllers`

A controller belongs to a project and, where known, to an equipment item and a system.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `equipment_id` | UUID → `equipment(id)` | NULL, `ON DELETE SET NULL` |
| `system_id` | UUID → `systems(id)` | NULL, `ON DELETE SET NULL` |
| `name` | TEXT | `NOT NULL` |
| `controller_type` | TEXT | `NOT NULL` — e.g. `ddc`, `plc`, `room_controller`, `other` (API-validated allowlist in v1) |
| `vendor` | TEXT | NULL — e.g. `Siemens`, `Honeywell`, `Schneider`, `other` |
| `model` | TEXT | NULL |
| `firmware_version` | TEXT | NULL |
| `network_address` | TEXT | NULL — informational only in the MVP (no live connection is made from it) |
| `metadata` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_controllers_org (organisation_id)`, `idx_controllers_project (project_id)`, `idx_controllers_equipment (equipment_id)`.

> **Phase 2 implementation (2026-12-09, migration 0003) — decisions:**
> `building_id` is added (the Phase 0 table had no building link): a
> controller belongs to a building and/or a system (and optionally an
> equipment item); at least one of `building_id` / `system_id` /
> `equipment_id` is required at the API level. `code` and `description`
> are added. `project_id` is required. `network_address` remains
> informational only — no endpoint uses it to open a live connection.

### 6.3 `io_points`

The IO point list. Each point belongs to a controller (where known) and to equipment/system/project.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `controller_id` | UUID → `controllers(id)` | NULL, `ON DELETE SET NULL` |
| `equipment_id` | UUID → `equipment(id)` | NULL, `ON DELETE SET NULL` |
| `system_id` | UUID → `systems(id)` | NULL, `ON DELETE SET NULL` |
| `name` | TEXT | `NOT NULL` |
| `tag` | TEXT | `NOT NULL` — point tag, unique per project (see below) |
| `point_type` | TEXT | `NOT NULL`, `CHECK (point_type IN ('AI','AO','DI','DO','AV','BV','MV'))` — analogue/digital input/output, value points |
| `signal_type` | TEXT | NULL — e.g. `0-10V`, `4-20mA`, `dry_contact`, `modbus`, `bacnet` |
| `engineering_unit` | TEXT | NULL — e.g. `°C`, `%`, `Pa`, `kW` |
| `description` | TEXT | NULL |
| `is_critical` | BOOLEAN | `NOT NULL DEFAULT FALSE` |
| `metadata` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Constraints:** `UNIQUE (project_id, tag)` where `deleted_at IS NULL`.
**Indexes:** `idx_io_points_org (organisation_id)`, `idx_io_points_project (project_id)`, `idx_io_points_controller (controller_id)`, `idx_io_points_equipment (equipment_id)`, `idx_io_points_project_type (project_id, point_type)`.

---

## 7. Requirements, SDS/SOO, and HLC Tables

### 7.1 `requirements`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `source_document_id` | UUID → `documents(id)` | NULL, `ON DELETE SET NULL` — document the requirement was extracted from (AI or manual) |
| `reference` | TEXT | `NOT NULL` — human reference, e.g. `REQ-001`. Unique per project. |
| `title` | TEXT | `NOT NULL` |
| `description` | TEXT | NULL |
| `category` | TEXT | NULL — e.g. `functional`, `performance`, `safety`, `interface`, `other` |
| `priority` | TEXT | NULL, `CHECK (priority IS NULL OR priority IN ('critical','high','medium','low'))` |
| `status` | `requirement_status` | `NOT NULL DEFAULT 'draft'` |
| `ai_extracted` | BOOLEAN | `NOT NULL DEFAULT FALSE` — TRUE if created by AI extraction; always requires human review (see `AI_PROVIDER_ARCHITECTURE.md`) |
| `ai_session_id` | UUID → `ai_sessions(id)` | NULL, `ON DELETE SET NULL` |
| `verified_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `verified_at` | TIMESTAMPTZ | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Constraints:** `UNIQUE (project_id, reference)` where `deleted_at IS NULL`.
**Indexes:** `idx_requirements_org (organisation_id)`, `idx_requirements_project (project_id)`, `idx_requirements_project_status (project_id, status)`, `idx_requirements_source_doc (source_document_id)`.

**Phase 3 implementation (migration 0004, 2026-12-09):** table created as specified. References are auto-assigned sequentially per project (`REQ-001`, `REQ-002`, …) by the extraction task — one base number is computed, then incremented in memory per item (see `app/ai/tasks.py::_create_requirement_rows`); querying the next reference per item would return the same value for every row because unflushed rows are invisible to the query, and the insert then violates the unique index — that bug was found live and fixed. The partial unique index is declared in the SQLAlchemy model (`__table_args__`) as well as in the migration, so `create_all`-based tests enforce it too.

### 7.2 `control_sequences`

SDS (Sequence Description) / SOO (Sequence of Operation) records. One row per sequence (per version — see `version`).

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `system_id` | UUID → `systems(id)` | NULL, `ON DELETE SET NULL` |
| `reference` | TEXT | `NOT NULL` — e.g. `SEQ-AHU-01`. Unique per project per version-set (see below). |
| `title` | TEXT | `NOT NULL` |
| `sequence_type` | TEXT | `NOT NULL`, `CHECK (sequence_type IN ('sds','soo'))` |
| `version` | INTEGER | `NOT NULL DEFAULT 1`, `CHECK (version >= 1)` |
| `content` | TEXT | `NOT NULL` — the sequence text (Markdown/plain text in v1) |
| `status` | `document_status` | `NOT NULL DEFAULT 'draft'` — reuses the document lifecycle (draft → in_review → approved → superseded) |
| `source_document_id` | UUID → `documents(id)` | NULL, `ON DELETE SET NULL` |
| `ai_generated` | BOOLEAN | `NOT NULL DEFAULT FALSE` — TRUE if drafted by AI; requires human review |
| `ai_session_id` | UUID → `ai_sessions(id)` | NULL, `ON DELETE SET NULL` |
| `approved_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `approved_at` | TIMESTAMPTZ | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Constraints:** `UNIQUE (project_id, reference, version)` where `deleted_at IS NULL`.
**Indexes:** `idx_sequences_org (organisation_id)`, `idx_sequences_project (project_id)`, `idx_sequences_project_ref (project_id, reference, version DESC)`.

**Phase 3 implementation (migration 0004, 2026-12-09):** table created as specified. The partial unique index is declared in the SQLAlchemy model as well as in the migration. New versions are created explicitly (`POST /control-sequences/{id}/new-version` copies content, version = max+1, status `draft`); approving a version supersedes other approved versions of the same reference.

### 7.3 `hlc_records`

HLC records. **HLC = Hot Loop Check — CONFIRMED by Md 2026-12-09**
(Phase 4; see §15.4). A Hot Loop Check is a loop check performed
with the control loop energised/live, verifying the full loop
sensor/input → controller logic → actuator/output (including
interlocks/alarms) for a control sequence, linked to its IO points,
with a per-check outcome, tester, date, and notes.

**Phase 3 note (superseded):** the exact expansion of "HLC" was
unconfirmed by Md as of 2026-12-09, and the table was implemented as
a generic "high-level check/logic record" in migration 0004. Md
confirmed Hot Loop Check on 2026-12-09; migration 0005 revises the
table to Hot Loop Check semantics (it does NOT rewrite 0004).

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `control_sequence_id` | UUID → `control_sequences(id)` | NULL, `ON DELETE SET NULL` |
| `reference` | TEXT | `NOT NULL` — e.g. `HLC-001`. Unique per project. |
| `title` | TEXT | `NOT NULL` |
| `description` | TEXT | NULL |
| `check_type` | TEXT | NULL — Hot Loop Check type: `full_loop`, `input`, `output`, `interlock`, `alarm`, `other` (Phase 4 allowlist; the Phase 3 values `logic`/`energy` are dropped) |
| `status` | `issue_status` | `NOT NULL DEFAULT 'open'` — reuses the issue lifecycle |
| `result` | TEXT | NULL — notes / outcome text of the check |
| `outcome` | TEXT | `NOT NULL DEFAULT 'not_run'`, `CHECK (outcome IN ('pass','fail','partial','not_run'))` — the per-check result (Phase 4, migration 0005) |
| `performed_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` — the tester who performed the live check (Phase 4, migration 0005) |
| `performed_at` | TIMESTAMPTZ | NULL — when the live check was performed (Phase 4, migration 0005) |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Constraints:** `UNIQUE (project_id, reference)` where `deleted_at IS NULL`.
**Indexes:** `idx_hlc_org (organisation_id)`, `idx_hlc_project (project_id)`, `idx_hlc_sequence (control_sequence_id)`.

**Link table `hlc_io_points`** (many-to-many: an HLC record may reference many IO points):

| Column | Type | Constraints |
|---|---|---|
| `hlc_record_id` | UUID → `hlc_records(id)` | PK part 1, `ON DELETE CASCADE` |
| `io_point_id` | UUID → `io_points(id)` | PK part 2, `ON DELETE CASCADE` |
| `created_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` |

PK: `(hlc_record_id, io_point_id)`. No `organisation_id` on the link table — scoping is via the joined parents; queries must join through `hlc_records` and filter by its `organisation_id`.

**Phase 3 implementation (migration 0004, 2026-12-09):** `hlc_records` and `hlc_io_points` created as specified; the partial unique index on `hlc_records` is declared in the SQLAlchemy model as well as in the migration.

**Phase 4 revision (migration 0005, 2026-12-09):** Md confirmed HLC = Hot Loop Check. Migration 0005 adds `outcome` (`pass`/`fail`/`partial`/`not_run`, default `not_run`, CHECK), `performed_by` (FK users, SET NULL) and `performed_at` (TIMESTAMPTZ, NULL); the `check_type` allowlist becomes `full_loop`, `input`, `output`, `interlock`, `alarm`, `other` (API-enforced; the column stays free text, so no DDL is needed for the allowlist change). The Phase 3 "high-level check/logic record" wording is superseded — see §15.4.

---

## 8. Testing Tables (FAT/SFAT, SAT)

### 8.1 `test_cases`

One table for FAT, SFAT, and SAT, discriminated by `test_type`. A test case belongs to a project and may link to requirements and IO points.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `test_type` | `test_type` | `NOT NULL` — `fat`, `sfat`, or `sat` |
| `reference` | TEXT | `NOT NULL` — e.g. `FAT-001`, `SAT-014`. Unique per project + test_type. |
| `title` | TEXT | `NOT NULL` |
| `description` | TEXT | NULL |
| `preconditions` | TEXT | NULL |
| `steps` | JSONB | `NOT NULL DEFAULT '[]'::jsonb` — ordered list of step objects `{step, action, expected}` |
| `expected_result` | TEXT | NULL |
| `status` | `test_case_status` | `NOT NULL DEFAULT 'draft'` |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Constraints:** `UNIQUE (project_id, test_type, reference)` where `deleted_at IS NULL`.
**Indexes:** `idx_test_cases_org (organisation_id)`, `idx_test_cases_project (project_id)`, `idx_test_cases_project_type (project_id, test_type)`.

**Link tables:** `test_case_requirements (test_case_id, requirement_id)` and `test_case_io_points (test_case_id, io_point_id)` — both composite PKs, `ON DELETE CASCADE` on both sides, `created_at` only, no `organisation_id` (scoped via `test_cases`).

**"Test plans" interpretation (Phase 4):** the roadmap/brief's "test plans" are the per-type grouping of test cases (FAT/SFAT/SAT) — there is **no separate `test_plans` table**. A test plan is the set of test cases of one `test_type` in a project, listed/filtered by `test_type`.

**Phase 4 implementation (migration 0006, 2026-12-09):** table created as specified; the partial unique index is declared in the SQLAlchemy model as well as in the migration. `steps` entries are validated by the API as objects with an integer `step` and a non-empty `action`.

### 8.2 `test_executions`

One row per run of a test case. Scoped transitively via `test_cases` (§1.3). Executions are **immutable history** — a failed run is not edited, a new execution is created.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `test_case_id` | UUID → `test_cases(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `executed_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `status` | `test_execution_status` | `NOT NULL DEFAULT 'not_run'` |
| `result_notes` | TEXT | NULL |
| `step_results` | JSONB | `NOT NULL DEFAULT '[]'::jsonb` — per-step results `[{step, result: pass|fail|skip|blocked, notes?}]` (Phase 4 addition to API §19.2) |
| `evidence_storage_key` | TEXT | NULL — object-storage key for evidence (photos/files); tenant-prefixed |
| `executed_at` | TIMESTAMPTZ | NULL — when the test was actually run (may differ from `created_at`) |
| `witnessed_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` — set once by sign-off with role `witness` (Phase 4) |
| `witnessed_at` | TIMESTAMPTZ | NULL (Phase 4) |
| `approved_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` — set once by sign-off with role `approver` (Phase 4) |
| `approved_at` | TIMESTAMPTZ | NULL (Phase 4) |
| `created_at` / `updated_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` |
| `created_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **no** |

**Indexes:** `idx_test_executions_case (test_case_id, executed_at DESC)`, `idx_test_executions_case_status (test_case_id, status)`.

**Phase 4 implementation (migration 0006, 2026-12-09):** table created as specified, plus `step_results` and the four sign-off columns. Sign-off rules (API §19.2): only when status is `passed`, once per role (second sign-off same role → 409). Executions are immutable — no PATCH/DELETE endpoint exists.

---

## 9. HVAC, Protocol, Siemens, and Desigo Tables

These tables store **engineering data and offline artefacts**. None of them implies a live connection to equipment.

### 9.1 `hvac_profiles`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `system_id` | UUID → `systems(id)` | NULL, `ON DELETE SET NULL` |
| `equipment_id` | UUID → `equipment(id)` | NULL, `ON DELETE SET NULL` |
| `name` | TEXT | `NOT NULL` |
| `profile_type` | TEXT | `NOT NULL` — e.g. `schedule`, `setpoint`, `operating_mode`, `other` |
| `settings` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` — setpoints, schedules, modes (validated by the API) |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_hvac_org (organisation_id)`, `idx_hvac_project (project_id)`, `idx_hvac_system (system_id)`.

**Phase 4 implementation (migration 0006, 2026-12-09):** table created as specified.

**HVAC templates (Phase 4):** built-in template definitions live in code (`apps/api/app/hvac/templates.py`) — AHU, FCU, VAV, chiller plant, pump set — NOT in a `hvac_templates` DB table. Applying a template (`POST /hvac-templates/{key}/apply`, API §20) creates, in one transaction, a system + equipment + IO points + hvac_profiles + one control-sequence DRAFT (SDS); applying is explicit only, never automatic. Created rows are labelled template-derived (`template_key` in the system/equipment/IO-point `metadata` JSON; the sequence content carries a template header).

### 9.2 `bacnet_mappings`

Offline BACnet object/point mapping (import/export/validation only in the MVP — no live BACnet traffic).

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `io_point_id` | UUID → `io_points(id)` | NULL, `ON DELETE SET NULL` |
| `device_instance` | INTEGER | NULL, `CHECK (device_instance IS NULL OR device_instance >= 0)` |
| `object_type` | TEXT | NULL — e.g. `analog-input`, `binary-output` |
| `object_instance` | INTEGER | NULL, `CHECK (object_instance IS NULL OR object_instance >= 0)` |
| `object_name` | TEXT | NULL |
| `source_file_storage_key` | TEXT | NULL — the imported file this mapping came from |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_bacnet_org (organisation_id)`, `idx_bacnet_project (project_id)`, `idx_bacnet_io_point (io_point_id)`, `UNIQUE (project_id, device_instance, object_type, object_instance)` where all are NOT NULL and `deleted_at IS NULL`.

**Phase 4 implementation (migration 0006, 2026-12-09):** table created as specified; the partial unique index is declared in the SQLAlchemy model as well as in the migration. Offline only — no live BACnet traffic (see API §21).

### 9.3 `modbus_mappings`

Offline Modbus register mapping (import/export/validation only in the MVP — no live Modbus traffic).

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `io_point_id` | UUID → `io_points(id)` | NULL, `ON DELETE SET NULL` |
| `device_address` | INTEGER | NULL, `CHECK (device_address IS NULL OR (device_address >= 0 AND device_address <= 247))` |
| `register_type` | TEXT | NULL, `CHECK (register_type IS NULL OR register_type IN ('coil','discrete_input','holding_register','input_register'))` |
| `register_address` | INTEGER | NULL, `CHECK (register_address IS NULL OR register_address >= 0)` |
| `data_type` | TEXT | NULL — e.g. `uint16`, `int16`, `float32` |
| `source_file_storage_key` | TEXT | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_modbus_org (organisation_id)`, `idx_modbus_project (project_id)`, `idx_modbus_io_point (io_point_id)`, `UNIQUE (project_id, device_address, register_type, register_address)` where all are NOT NULL and `deleted_at IS NULL`.

**Phase 4 implementation (migration 0006, 2026-12-09):** table created as specified; the partial unique index is declared in the SQLAlchemy model as well as in the migration. Offline only — no live Modbus traffic (see API §21).

### 9.4 `siemens_items` (Phase 5 workspace)

Project data organised for Siemens work. **This table does not represent a native Siemens ABT Site integration.** No such integration has been verified.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `io_point_id` | UUID → `io_points(id)` | NULL, `ON DELETE SET NULL` |
| `equipment_id` | UUID → `equipment(id)` | NULL, `ON DELETE SET NULL` |
| `reference` | TEXT | `NOT NULL` |
| `title` | TEXT | NULL |
| `item_type` | TEXT | NULL — e.g. `datapoint`, `program`, `device`, `note` |
| `source` | TEXT | NULL — where the item came from (manual, imported file) |
| `payload` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_siemens_org (organisation_id)`, `idx_siemens_project (project_id)`, `idx_siemens_io_point (io_point_id)`.

**Phase 5 implementation (migration 0007, 2026-12-09):** table created as specified. Offline / import-based only — CSV import maps items to IO points/equipment by tag within the same project + organisation (unknown tag → per-row error, never cross-org); JSON validate and CSV export share the same validation. No live Siemens integration exists (see API §22).

### 9.5 `desigo_items` (Phase 5 workspace)

Project data organised for Desigo CC work. **This table does not represent a native Desigo CC integration.** No such integration has been verified.

Same columns as `siemens_items` (§9.4), with `item_type` examples `datapoint`, `graphic`, `trend`, `alarm`, `note`. Indexes: `idx_desigo_org`, `idx_desigo_project`, `idx_desigo_io_point`. The two tables are deliberately separate (not one generic table) so Siemens and Desigo semantics can diverge without coupling.

**Phase 5 implementation (migration 0007, 2026-12-09):** table created as specified; same offline/import-based rules as §9.4. No live Desigo CC integration exists (see API §22).

---

## 10. Graphics, Alarms, and Trends Tables

### 10.1 `graphics`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `system_id` | UUID → `systems(id)` | NULL, `ON DELETE SET NULL` |
| `name` | TEXT | `NOT NULL` |
| `graphic_type` | TEXT | `NOT NULL` — e.g. `floor_plan`, `system_schematic`, `dashboard`, `other` |
| `definition` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` — the graphic definition (elements, positions, bindings to `io_points` by id) |
| `status` | `document_status` | `NOT NULL DEFAULT 'draft'` |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_graphics_org (organisation_id)`, `idx_graphics_project (project_id)`, `idx_graphics_system (system_id)`.

**Phase 5 implementation (migration 0007, 2026-12-09):** table created as specified. No rendering engine — the `definition` + bindings list IS the deliverable. The API validates on create/PATCH (API §23): every bound `io_point_id` must exist in the same project + organisation (else 400), no duplicate `element_id`, no duplicate `io_point_id` binding within one graphic (else 400).

### 10.2 `alarms`

Alarm **definitions** and their current state. Alarm *history* (state transitions) is recorded in `audit_records` and, where volume requires it, in a separate append-only history table added by a later migration — not assumed in v1.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `io_point_id` | UUID → `io_points(id)` | NULL, `ON DELETE SET NULL` |
| `equipment_id` | UUID → `equipment(id)` | NULL, `ON DELETE SET NULL` |
| `name` | TEXT | `NOT NULL` |
| `severity` | `alarm_severity` | `NOT NULL DEFAULT 'medium'` |
| `state` | `alarm_state` | `NOT NULL DEFAULT 'active'` |
| `condition` | TEXT | NULL — human-readable trigger condition |
| `threshold_value` | NUMERIC(19,4) | NULL |
| `acknowledged_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `acknowledged_at` | TIMESTAMPTZ | NULL |
| `resolved_at` | TIMESTAMPTZ | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_alarms_org (organisation_id)`, `idx_alarms_project (project_id)`, `idx_alarms_project_state (project_id, state)`, `idx_alarms_io_point (io_point_id)`.

**Phase 5 implementation (migration 0007, 2026-12-09):** table created as specified. Alarm history is derived from `audit_records` (no separate history table): create writes `details.event='raised'`, acknowledge writes `'acknowledged'`, resolve writes `'resolved'`, each with `from_state`/`to_state` (API §24).

### 10.3 `trends`

Trend **definitions** (what is trended, over what period). Raw series data is stored as defined in §10.4.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `io_point_id` | UUID → `io_points(id)` | NULL, `ON DELETE SET NULL` |
| `name` | TEXT | `NOT NULL` |
| `interval_seconds` | INTEGER | NULL, `CHECK (interval_seconds IS NULL OR interval_seconds > 0)` |
| `unit` | TEXT | NULL |
| `analysis_result` | JSONB | NULL — latest analysis summary (min/max/mean, anomalies) computed by the trends module |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_trends_org (organisation_id)`, `idx_trends_project (project_id)`, `idx_trends_io_point (io_point_id)`.

**Phase 5 implementation (migration 0007, 2026-12-09):** table created as specified.

### 10.4 `trend_series`

Raw sampled values for a trend. Scoped transitively via `trends` (§1.3). **Volume note:** if series volume grows beyond what Postgres handles comfortably, this table's contents move to object storage (Parquet/CSV exports keyed by trend) by a later migration; the `trends` definition table and the API do not change. Do not design Phase 1 code to assume series rows are always in Postgres — access them through the trends service.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `trend_id` | UUID → `trends(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `sampled_at` | TIMESTAMPTZ | `NOT NULL` |
| `value` | NUMERIC(19,4) | NULL (NULL = missing sample) |
| `quality` | TEXT | NULL — e.g. `good`, `suspect`, `bad` |

**Indexes:** `idx_trend_series_trend_time (trend_id, sampled_at DESC)` (primary query path). No `created_at`/`created_by` on this high-volume table; ingestion time is `sampled_at` plus the trend's own audit fields. No soft-delete.

**Phase 5 implementation (migration 0007, 2026-12-09):** table created as specified, plus a `UNIQUE (trend_id, sampled_at)` index (Phase 5 addition — not in the Phase 0 table above) so ingest can upsert a duplicate sample (the later sample updates `value`/`quality`) instead of inserting a second row (API §25). All offline — no live polling.

---

## 11. QA/QC, Handover, and Reporting Tables

### 11.1 `qa_qc_issues`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `reference` | TEXT | `NOT NULL` — e.g. `QC-001`. Unique per project. |
| `title` | TEXT | `NOT NULL` |
| `description` | TEXT | NULL |
| `severity` | `issue_severity` | `NOT NULL DEFAULT 'minor'` |
| `status` | `issue_status` | `NOT NULL DEFAULT 'open'` |
| `category` | TEXT | NULL — e.g. `installation`, `wiring`, `labelling`, `documentation`, `other` |
| `related_io_point_id` | UUID → `io_points(id)` | NULL, `ON DELETE SET NULL` |
| `related_equipment_id` | UUID → `equipment(id)` | NULL, `ON DELETE SET NULL` |
| `related_test_case_id` | UUID → `test_cases(id)` | NULL, `ON DELETE SET NULL` |
| `assigned_to` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `due_at` | TIMESTAMPTZ | NULL |
| `resolved_at` / `verified_at` | TIMESTAMPTZ | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Constraints:** `UNIQUE (project_id, reference)` where `deleted_at IS NULL`.
**Indexes:** `idx_qa_org (organisation_id)`, `idx_qa_project (project_id)`, `idx_qa_project_status (project_id, status)`, `idx_qa_assigned (assigned_to)`.

**Phase 5 implementation (migration 0007, 2026-12-09):** table created as specified; the partial unique index is declared in the SQLAlchemy model as well as in the migration. Status lifecycle open → in_progress → resolved → verified → closed (plus `rejected` from open / in_progress) is enforced in code (API §26); entering `resolved` stamps `resolved_at`, entering `verified` stamps `verified_at`.

**`qa_qc_comments` (Phase 5 addition — not in the Phase 0 schema):** one row per comment on a QA/QC issue — a real comments mechanism, not a PATCH-notes append.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `issue_id` | UUID → `qa_qc_issues(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `author_id` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` — the commenting user |
| `text` | TEXT | `NOT NULL` — the comment body |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 (`created_by` = author) |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **no** (comments are history) |

Scoped transitively via the issue (§1.3). RLS policy joins to `qa_qc_issues` (§15.6). No PATCH/DELETE endpoint — comments are append-only in practice.

### 11.2 `handover_packages`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `name` | TEXT | `NOT NULL` |
| `status` | `handover_status` | `NOT NULL DEFAULT 'draft'` |
| `checklist` | JSONB | `NOT NULL DEFAULT '[]'::jsonb` — ordered checklist items `{item, done, done_by, done_at}` |
| `signed_off_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `signed_off_at` | TIMESTAMPTZ | NULL |
| `notes` | TEXT | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_handover_org (organisation_id)`, `idx_handover_project (project_id)`, `idx_handover_project_status (project_id, status)`.

**Link table `handover_documents (handover_package_id, document_id)`** — composite PK, `ON DELETE CASCADE` both sides, `created_at` only.

**Phase 5 implementation (migration 0007, 2026-12-09):** table + link table created as specified. Sign-off is an API action (`POST .../sign-off`, only from `ready`, once only); PATCH cannot set status `signed_off` directly (422). When a checklist item is marked `done=true` via PATCH without a stamp, the server stamps `done_by`/`done_at` (API §27).

### 11.3 `reports`

A report is a generated artefact (metadata in Postgres, file in object storage).

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | NULL (organisation-level reports have no project), `ON DELETE CASCADE` |
| `name` | TEXT | `NOT NULL` |
| `report_type` | TEXT | `NOT NULL` — e.g. `project_summary`, `io_list`, `test_summary`, `handover`, `custom` |
| `status` | TEXT | `NOT NULL DEFAULT 'pending'`, `CHECK (status IN ('pending','running','completed','failed'))` |
| `storage_key` | TEXT | NULL until generated |
| `parameters` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` — the filters/options the report was generated with |
| `generated_by` | UUID → `users(id)` | NULL, `ON DELETE SET NULL` |
| `generated_at` | TIMESTAMPTZ | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **yes** |

**Indexes:** `idx_reports_org (organisation_id)`, `idx_reports_project (project_id)`, `idx_reports_org_type (organisation_id, report_type)`.

**Phase 4 implementation (migration 0006, 2026-12-09):** table created as specified. Report types in Phase 4: `project_summary`, `io_list`, `test_summary`. Generation is in-process in the POST request (no Celery worker runs in this VM) — see API §30. Download returns a generated CSV file for all three types.

---

## 12. AI Tables

### 12.1 `ai_sessions`

One row per AI task/session initiated by a user (document analysis, requirement review, explanation, generation). The session is the audit and cost anchor.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `project_id` | UUID → `projects(id)` | NULL, `ON DELETE CASCADE` |
| `user_id` | UUID → `users(id)` | `NOT NULL`, `ON DELETE CASCADE` — the requesting user |
| `task_type` | TEXT | `NOT NULL` — e.g. `generate_text`, `generate_structured_output`, `analyse_document`, `review_requirements`, `explain_issue` (mirrors `IAiProvider` methods) |
| `provider` | TEXT | NULL until routed — e.g. `openai`, `anthropic`, `gemini`, `local` |
| `model` | TEXT | NULL until routed |
| `status` | `ai_session_status` | `NOT NULL DEFAULT 'running'` |
| `input_summary` | TEXT | NULL — non-confidential summary of the input (never the full confidential content) |
| `output_summary` | TEXT | NULL — non-confidential summary / the structured result id |
| `document_id` | UUID → `documents(id)` | NULL, `ON DELETE SET NULL` — document analysed, if any |
| `authorised_to_send_externally` | BOOLEAN | `NOT NULL DEFAULT FALSE` — the privacy-gate decision for this session (see `AI_PROVIDER_ARCHITECTURE.md` §7) |
| `error_message` | TEXT | NULL — sanitised error (no credentials, no raw provider payloads) |
| `started_at` / `completed_at` | TIMESTAMPTZ | NULL |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 (`created_by` = requesting user) |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **no** for the session row itself in v1 (usage/cost audit must survive); retention is by the retention policy, not by user delete |

**Indexes:** `idx_ai_sessions_org (organisation_id)`, `idx_ai_sessions_project (project_id)`, `idx_ai_sessions_user (user_id)`, `idx_ai_sessions_org_created (organisation_id, created_at DESC)`.

**Phase 3 implementation (migration 0004, 2026-12-09):** table created as specified, with three additions to this section — `result_json` (JSON, NULL — the session's structured result / extraction payload), `fallback_used` (BOOLEAN, `NOT NULL DEFAULT FALSE` — TRUE when an approved fallback provider completed the call), and `prompt_template_version` (TEXT, NULL — e.g. `extraction/v1`; the template version actually used). All three are needed by the gateway's retry/fallback and audit behaviour in `AI_PROVIDER_ARCHITECTURE.md` §17. No `deleted_at` — sessions are never soft-deleted.

### 12.2 `ai_usage_records`

One row per provider call within a session (a session may retry or fall back, producing multiple usage rows).

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `ai_session_id` | UUID → `ai_sessions(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `provider` | TEXT | `NOT NULL` |
| `model` | TEXT | `NOT NULL` |
| `prompt_tokens` | INTEGER | NULL, `CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0)` |
| `completion_tokens` | INTEGER | NULL, `CHECK (completion_tokens IS NULL OR completion_tokens >= 0)` |
| `total_tokens` | INTEGER | NULL, generated or computed in application code |
| `cost_estimate` | NUMERIC(19,6) | NULL — estimated cost in the billing currency; currency in `currency` |
| `currency` | CHAR(3) | NULL |
| `latency_ms` | INTEGER | NULL |
| `status` | TEXT | `NOT NULL`, `CHECK (status IN ('success','failed','fallback','cancelled'))` |
| `created_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` |
| `created_by` | UUID → `users(id)` | NULL |

**Indexes:** `idx_ai_usage_org (organisation_id)`, `idx_ai_usage_session (ai_session_id)`, `idx_ai_usage_org_created (organisation_id, created_at DESC)` (cost reporting query path). No `updated_at`/`deleted_at` — usage rows are immutable.

**Phase 3 implementation (migration 0004, 2026-12-09):** table created as specified. One usage row is written per provider attempt (success / failed / fallback / cancelled), including the gate-blocked and quota-blocked cases only when a provider call was actually attempted — refusals before any call (privacy gate, quota, not-configured) write no usage row, because no provider call happened. `cost_estimate` is an estimate from the gateway's price table (USD), NULL when the provider/model price is unknown; the local provider records `0.0`.

---

## 13. Billing Tables (Phase 6 — implemented 2026-12-09)

The Phase 0 sketch called the subscription table
`subscription_records`; the implemented table is **`subscriptions`**
(migration 0008, `apps/api/app/models/billing.py`). The plan
catalogue is a real table, `subscription_plans`, seeded by the
migration with the four plans in §13.2. **No card data, no payment
tokens, no payment-provider secrets are stored in this database.**
The billing provider is a stub (`BILLING_PROVIDER=stub`,
`IBillingProvider` in `app/billing/__init__.py`) — no live billing
provider has been chosen by Md; see `IMPLEMENTATION_STATUS.md`
Phase 6.

### 13.1 `subscription_plans` (global catalogue — no tenant rows)

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `key` | TEXT | `NOT NULL UNIQUE` — `trial`, `starter`, `professional`, `enterprise` |
| `name` | TEXT | `NOT NULL` — display name |
| `seats` | INTEGER | `NOT NULL` — included seats |
| `max_projects` | INTEGER | `NOT NULL` |
| `max_io_points` | INTEGER | `NOT NULL` |
| `ai_calls_per_month` | INTEGER | `NOT NULL` — AI calls/month/org (gateway quota) |
| `is_active` | BOOLEAN | `NOT NULL DEFAULT TRUE` (Python-side default only; no text `"0"`/`"1"` server default — the Phase 4 bug) |
| `created_at` / `updated_at` | — | As §1.1; no soft-delete, no `organisation_id` |

**RLS exception:** `subscription_plans` is the one table with RLS
deliberately NOT enabled — it is a global catalogue with no tenant
rows, so there is nothing to scope (recorded in migration 0008).

### 13.2 Plan limits (seeded by migration 0008)

| Plan | Seats | Projects | IO points | AI calls/month |
|---|---|---|---|---|
| `trial` | 3 | 5 | 500 | 100 |
| `starter` | 5 | 5 | 1,000 | 500 |
| `professional` | 25 | 25 | 10,000 | 5,000 |
| `enterprise` | 100 | 100 | 100,000 | 50,000 |

Trial is 14 days, created lazily on first read (`GET
/billing/subscriptions` creates the trial row when none exists).
Limits are enforced server-side (`app/core/entitlements.py`):
exceeding a limit returns `403 entitlement_required`. The trial
project limit (5, not 2) was set so the trial does not break the
existing pagination tests, which create 3 projects per organisation.

### 13.3 `subscriptions`

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `plan_key` | TEXT → `subscription_plans(key)` | `NOT NULL` — the plan is a FK to the catalogue, not a free-text field |
| `status` | `subscription_status` | `NOT NULL DEFAULT 'trialing'` — `trialing`, `active`, `past_due`, `cancelled` |
| `seats` | INTEGER | NULL, `CHECK (seats IS NULL OR seats > 0)` — purchased seats override the plan default when set |
| `current_period_start` / `current_period_end` | TIMESTAMPTZ | NULL |
| `trial_ends_at` | TIMESTAMPTZ | NULL — 14 days from the lazy trial creation |
| `cancelled_at` | TIMESTAMPTZ | NULL |
| `external_subscription_id` | TEXT | NULL — id in the payment provider; NULL while the stub is the only provider |
| `external_customer_id` | TEXT | NULL |
| `metadata` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` |
| `created_at` / `updated_at` / `created_by` | — | As §1.1 |
| `deleted_at` | TIMESTAMPTZ | NULL — soft-delete: **no** (subscription history is retained; status changes mark cancellation/expiry) |

**Constraints:** At most one live record per organisation — enforced
by a partial unique index `UNIQUE (organisation_id) WHERE status IN
('trialing','active','past_due')`.
**Indexes:** `idx_subscriptions_org (organisation_id)`,
`idx_subscriptions_status (status)`.

## 13A. Deployment Configs and Edge Connectors (Phase 6)

### 13A.1 `deployment_configs`

One active deployment config per organisation (partial unique index
`UNIQUE (organisation_id) WHERE deleted_at IS NULL`).

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `edition` | TEXT | `NOT NULL` — `saas` or `enterprise` |
| `database_ref` | TEXT | NULL — **resource name only, never a connection string or secret** (validated by the API: rejects `://`, `=`, `sk-`, `ghp_`, `AKIA`, `password`/`secret`/`token`/`bearer`, spaces) |
| `storage_bucket_ref` | TEXT | NULL — name only, same validation |
| `redis_ref` | TEXT | NULL — name only, same validation |
| `ai_credentials_ref` | TEXT | NULL — name only, same validation |
| `backup_schedule_cron` | TEXT | NULL — 5-field cron, validated server-side |
| `backup_retention_days` | INTEGER | NULL |
| `notes` | TEXT | NULL |
| `created_at` / `updated_at` / `created_by` / `deleted_at` | — | As §1.1 (soft-delete) |

### 13A.2 `edge_connectors` (registration only — no live device path)

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `name` | TEXT | `NOT NULL` |
| `status` | TEXT | `NOT NULL DEFAULT 'registered'` — `registered`, `active`, `offline`, `revoked` |
| `outbound_only` | BOOLEAN | `NOT NULL DEFAULT TRUE` |
| `read_only` | BOOLEAN | `NOT NULL DEFAULT TRUE` |
| `allowlist` | JSON | `NOT NULL DEFAULT '[]'` — entries are `domain:action` strings, e.g. `bacnet:read` |
| `last_seen_at` | TIMESTAMPTZ | NULL — set by the health-report endpoint |
| `last_health` | JSON | NULL — last health payload |
| `created_at` / `updated_at` / `created_by` / `deleted_at` | — | As §1.1 (soft-delete; delete revokes) |

### 13A.3 `edge_connector_commands`

Commands are **stored only** — nothing in the server executes them
(no connector exists yet). A command to a read-only connector is
rejected (`403`), as is a command outside the connector's allowlist
(`403`).

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `edge_connector_id` | UUID → `edge_connectors(id)` | `NOT NULL`, `ON DELETE CASCADE` |
| `command` | TEXT | `NOT NULL` |
| `payload` | JSON | NULL |
| `status` | TEXT | `NOT NULL DEFAULT 'pending'` — `pending`, `acknowledged`, `rejected`, `completed` |
| `created_at` / `updated_at` / `created_by` | — | As §1.1; no soft-delete |

---

## 14. Audit Table

### 14.1 `audit_records`

Append-only. **No update or delete API.** Rows are written by the application (and, for RLS-relevant events, by triggers where Phase 1 chooses to add them). Retention is governed by `organisations.data_retention_days` / deployment config.

| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | UUID | PK |
| `organisation_id` | UUID → `organisations(id)` | NULL — NULL for user-level events with no organisation context (e.g. failed login before org resolution); `ON DELETE SET NULL` so audit survives org deletion where the retention policy requires it |
| `user_id` | UUID → `users(id)` | NULL (system actions), `ON DELETE SET NULL` |
| `actor_type` | TEXT | `NOT NULL DEFAULT 'user'`, `CHECK (actor_type IN ('user','system','api_key','edge_connector'))` — `edge_connector` is reserved for the future (§13 of `FINAL_ARCHITECTURE.md`); do not emit it before the connector exists |
| `action` | `audit_action` | `NOT NULL` |
| `resource_type` | TEXT | `NOT NULL` — e.g. `document`, `project`, `membership`, `ai_session` |
| `resource_id` | UUID | NULL |
| `details` | JSONB | `NOT NULL DEFAULT '{}'::jsonb` — structured, non-confidential details (never passwords, tokens, provider keys, or full document content) |
| `ip_address` | INET | NULL |
| `user_agent` | TEXT | NULL |
| `created_at` | TIMESTAMPTZ | `NOT NULL DEFAULT now()` |

**Indexes:** `idx_audit_org_created (organisation_id, created_at DESC)`, `idx_audit_user (user_id, created_at DESC)`, `idx_audit_resource (resource_type, resource_id)`, `idx_audit_action (action, created_at DESC)`.
**No** `updated_at`, `created_by`, or `deleted_at` — audit rows are immutable.

**Events that must be audited** (minimum): login/logout (success and failure), membership creation/removal, role changes, entitlement changes, organisation creation, document upload/download/delete, AI session start/completion/failure and any external-provider send (with the authorisation flag), export/download of reports, project deletion, and subscription changes. Full list: `TENANT_SECURITY_DESIGN.md` §7.

---

## 15. Row-Level Security (RLS) Notes

This section states **which tables get RLS and the policy shape**. The exact SQL lives in migrations and is specified in `TENANT_SECURITY_DESIGN.md` §4 — this document states the data-model consequences.

| Table group | RLS | Policy shape (summary) |
|---|---|---|
| All tables with direct `organisation_id` (`projects`, `buildings`, `systems`, `equipment`, `controllers`, `io_points`, `documents`, `requirements`, `control_sequences`, `hlc_records`, `test_cases`, `hvac_profiles`, `bacnet_mappings`, `modbus_mappings`, `siemens_items`, `desigo_items`, `graphics`, `alarms`, `trends`, `qa_qc_issues`, `handover_packages`, `reports`, `ai_sessions`, `ai_usage_records`, `subscription_records`, `memberships`, `organisations`) | **Yes** | `USING (organisation_id = current_setting('app.current_organisation_id')::uuid)` for `SELECT`/`UPDATE`/`DELETE`; `WITH CHECK` of the same for `INSERT`/`UPDATE`. The application sets `app.current_organisation_id` per request/transaction from the authenticated context. Service/seed connections that legitimately span organisations must set the setting explicitly or use a bypass role — documented in the migration, never in application request code. |
| `document_revisions`, `test_executions`, `trend_series`, `qa_qc_comments` (transitive) | **Yes, via join** | Policy joins to the parent (`documents` / `test_cases` / `trends` / `qa_qc_issues`) and checks the parent's `organisation_id` against the setting. |
| Link tables (`hlc_io_points`, `test_case_requirements`, `test_case_io_points`, `handover_documents`) | **Yes, via join** | Policy joins to the owning parent and checks its `organisation_id`. |
| `users` | **Partial** | A user can read their own row; members of an organisation can read the basic profile (`id`, `full_name`, `email`, `status`) of users who share that organisation (via `memberships`). No RLS bypass for password hashes — those columns are never selected by RLS-visible queries; the auth service reads them through a dedicated, restricted path. |
| `audit_records` | **Yes** | Readable only within the row's `organisation_id` (NULL-org rows readable only by platform admins via the bypass role). Inserts allowed for the application role; updates/deletes denied for all application roles. |

**Important:** RLS is defence-in-depth. The application **must still filter by `organisation_id` in every query** (see `TENANT_SECURITY_DESIGN.md`). RLS catches a missed filter; it is not a substitute for writing the filter.

### 15.1 Phase 1 implementation — migration 0002 (`0002_phase1_auth_rls`, 2026-12-09)

Migration 0002 is the Phase 1 migration. It is linear (`0001` → `0002`,
reversible `downgrade()` implemented) and verified against SQLite only —
**RLS execution against Postgres 16 is NOT verified** (no Postgres in the
dev VM; see `IMPLEMENTATION_STATUS.md`).

New tables (all UUID PKs, `created_at`/`updated_at` where applicable):

| Table | Purpose | Key columns |
|---|---|---|
| `refresh_tokens` | Rotating refresh tokens, stored only as SHA-256 hash | `user_id` FK, `token_hash` (unique, indexed), `expires_at`, `revoked_at` |
| `invitations` | Membership invitations (recorded only — no email sent in Phase 1) | `organisation_id` FK, `email`, `role`, `token`, `status` (`pending`/`accepted`), `accepted_at` |
| `audit_records` | Append-only audit (§14) | `organisation_id` (nullable), `user_id`, `actor_type`, `action`, `resource_type`, `resource_id`, `details` JSONB, `ip_address`, `user_agent` |

Column additions in 0002: `users.status`, `users.last_login_at`,
`users.deleted_at`; `memberships.invited_by`, `invited_at`, `accepted_at`;
`organisations.ai_consent_external_providers`, `data_retention_days`;
`projects` / `io_points` audit-field alignment. (The full column list is
in the migration file; the tables above are the only new tables.)

RLS enabled in 0002 (Postgres only; the SQL is skipped on SQLite) on:
`organisations`, `users`, `memberships`, `projects`, `io_points`,
`refresh_tokens`, `invitations`, `audit_records` — with one policy per
table following the §15 shapes (member/shared-org/owner/tenant policies;
see the migration for the exact SQL). Tables for later phases (documents,
requirements, sequences, etc.) do not exist yet, so they have no policies
yet — each phase's migration adds its tables and their RLS policies.

**`FORCE ROW LEVEL SECURITY` is deliberately NOT enabled** for the
application role in this migration (recorded in the migration header):
the app role is the table owner in the current deployment model, and
`FORCE RLS` for the owner role needs a separate application-role split
that is a Phase 6 hardening item. Application-level `organisation_id`
filtering is the enforced isolation in Phase 1; RLS is defence-in-depth
on top of it. The application sets `app.current_organisation_id` /
`app.current_user_id` per transaction via `SET LOCAL`
(`app/core/security.py::set_tenant_context`) — a no-op on SQLite.

**Migration order note:** RLS policies are created in the same migration as the table (or in a dedicated follow-up migration in Phase 1), and are enabled (`ALTER TABLE … ENABLE ROW LEVEL SECURITY`) with `FORCE ROW LEVEL SECURITY` considered for the application role in Phase 1 — the exact choice is recorded in the migration and in `TENANT_SECURITY_DESIGN.md`.

### 15.2 Phase 2 implementation — migration 0003 (`0003_phase2_entities_documents`, 2026-12-09)

Migration 0003 is the Phase 2 migration. It is linear (`0002` →
`0003`, reversible `downgrade()` implemented) and verified against
SQLite only — **RLS execution against Postgres 16 is NOT verified**
(no Postgres in the dev VM; see `IMPLEMENTATION_STATUS.md`).

New tables (all UUID PKs, `created_at`/`updated_at`, `created_by`,
`deleted_at` soft-delete unless noted):

| Table | Purpose | Key columns |
|---|---|---|
| `buildings` | Buildings within a project | `organisation_id`, `project_id`, `name`, `code`, `address`, `floors`, `floor_area_m2`, `description`, `metadata` JSON |
| `systems` | BMS/HVAC systems within a project | `organisation_id`, `project_id`, `building_id` (nullable), `name`, `code`, `system_type`, `description`, `metadata` JSON |
| `equipment` | Equipment items | `organisation_id`, `project_id`, `system_id` (nullable in DB, required at API), `building_id` (nullable), `name`, `code`, `tag`, `equipment_type`, `manufacturer`, `model`, `location`, `description`, `metadata` JSON |
| `controllers` | Controllers | `organisation_id`, `project_id`, `building_id` (nullable, Phase 2 addition), `system_id`, `equipment_id` (both nullable), `name`, `code`, `controller_type`, `vendor`, `model`, `firmware_version`, `network_address`, `description`, `metadata` JSON |
| `documents` | Document metadata | `organisation_id`, `project_id` (nullable), `name`, `description`, `current_revision_id` (plain UUID, no FK) |
| `document_revisions` | Immutable revision history | `document_id` FK, `revision_number`, `filename`, `content_type`, `size_bytes`, `sha256`, `storage_path`, `uploaded_by`; `UNIQUE (document_id, revision_number)`; no soft-delete |

RLS enabled in 0003 (Postgres only; the SQL is skipped on SQLite) on:
`buildings`, `systems`, `equipment`, `controllers`, `documents` (one
tenant policy each, same shape as 0002) and `document_revisions`
(scoped transitively via a join to `documents`). `FORCE RLS` is
deliberately NOT enabled, same reason as 0002.

Not done in 0003 (recorded, not hidden): no FK constraints are added
to the existing `io_points.controller_id` / `equipment_id` /
`system_id` columns (they remain plain UUID strings; reference
validity is enforced in application code); the `UNIQUE (project_id,
code)` (buildings) and `UNIQUE (project_id, tag)` (equipment)
constraints from the Phase 0 schema are not created — uniqueness is
enforced in application code where the API requires it.

### 15.3 Phase 3 implementation — migration 0004 (`0004_phase3_ai_requirements_sequences_hlc`, 2026-12-09)

Migration 0004 is the Phase 3 migration. It is linear (`0003` →
`0004`, reversible `downgrade()` implemented) and verified against
SQLite only — **RLS execution against Postgres 16 is NOT verified**
(no Postgres in the dev VM; see `IMPLEMENTATION_STATUS.md`).

New tables (all UUID PKs, `created_at`/`updated_at`, `created_by`,
`deleted_at` soft-delete unless noted):

| Table | Purpose | Key columns |
|---|---|---|
| `ai_sessions` | One row per AI task/session (audit + cost anchor) | `organisation_id`, `project_id`, `user_id`, `task_type`, `provider`, `model`, `status`, `result_json`, `fallback_used`, `prompt_template_version`, `authorised_to_send_externally`, `error_message`; no soft-delete |
| `ai_usage_records` | One row per provider call attempt | `organisation_id`, `ai_session_id`, `provider`, `model`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `cost_estimate` NUMERIC(19,6), `currency`, `latency_ms`, `status`; immutable (no `updated_at`/`deleted_at`) |
| `requirements` | Requirements (manual or AI-extracted) | `organisation_id`, `project_id`, `source_document_id`, `reference`, `title`, `category`, `priority`, `status`, `ai_extracted`, `ai_session_id`, `verified_by`, `verified_at` |
| `control_sequences` | SDS/SOO records, one row per version | `organisation_id`, `project_id`, `system_id`, `reference`, `sequence_type`, `version`, `content`, `status`, `source_document_id`, `ai_generated`, `ai_session_id`, `approved_by`, `approved_at` |
| `hlc_records` | High-level check/logic records | `organisation_id`, `project_id`, `control_sequence_id`, `reference`, `title`, `check_type`, `status`, `result` |
| `hlc_io_points` | Link table HLC ↔ IO points | `hlc_record_id`, `io_point_id` (composite PK); no `organisation_id` — scoped via parent |

Creation order in the migration is `ai_sessions` first — `requirements`
and `control_sequences` have FKs to it, and Postgres requires the
referenced table to exist. Partial unique indexes (`deleted_at IS NULL`)
are created in the migration AND declared in the SQLAlchemy models, so
`create_all`-based tests enforce them too: `requirements
(project_id, reference)`, `control_sequences (project_id, reference,
version)`, `hlc_records (project_id, reference)`.

RLS enabled in 0004 (Postgres only; the SQL is skipped on SQLite) on:
`ai_sessions`, `ai_usage_records`, `requirements`, `control_sequences`,
`hlc_records` (one tenant policy each, same shape as 0002) and
`hlc_io_points` (scoped transitively via a join to `hlc_records`).
`FORCE RLS` is deliberately NOT enabled, same reason as 0002/0003.

No org AI quota fields were added in 0004 — the quota is config-only
(`AI_MONTHLY_CALL_QUOTA_PER_ORG`, default 1000/month/org), enforced in
the gateway by counting `ai_usage_records` in the current UTC month.
`organisations.ai_consent_external_providers` already existed (Phase 1
schema) and is exposed via the org settings API in Phase 3.

### 15.4 Phase 4 (Step 0a) implementation — migration 0005 (`0005_phase4_hlc_hot_loop_check`, 2026-12-09)

Migration 0005 is the HLC revision migration. It is linear (`0004` →
`0005`, reversible `downgrade()` implemented) and verified against
SQLite only — **RLS execution against Postgres 16 is NOT verified**
(no Postgres in the dev VM; see `IMPLEMENTATION_STATUS.md`).

Md confirmed on 2026-12-09 that **HLC = Hot Loop Check**. Migration
0005 revises `hlc_records` in place (it does NOT rewrite 0004):

| Change | Detail |
|---|---|
| `outcome` | New column, TEXT NOT NULL DEFAULT `'not_run'`, CHECK IN (`'pass'`,`'fail'`,`'partial'`,`'not_run'`) — the per-check result |
| `performed_by` | New column, UUID → `users(id)`, SET NULL — the tester |
| `performed_at` | New column, TIMESTAMPTZ NULL — when the live check was performed |
| `check_type` allowlist | `full_loop`, `input`, `output`, `interlock`, `alarm`, `other` (API-enforced; the column stays free text, so no DDL is needed; the Phase 3 values `logic`/`energy` are dropped) |

SQLite note: plain `op.add_column()` cannot add a column carrying a
FK on SQLite (no ALTER for constraints), so 0005 uses batch mode
(copy-and-move) on SQLite; Postgres uses plain `ALTER TABLE`. The
CHECK is Postgres-only (SQLite cannot ADD a CHECK to an existing
table); the SQLAlchemy model declares the CHECK too, so
`create_all`-based tests enforce it on fresh tables.

### 15.5 Phase 4 implementation — migration 0006 (`0006_phase4_testing_hvac_protocols_reports`, 2026-12-09)

Migration 0006 is the Phase 4 entities migration. It is linear
(`0005` → `0006`, reversible `downgrade()` implemented) and verified
against SQLite only — **RLS execution against Postgres 16 is NOT
verified** (no Postgres in the dev VM; see `IMPLEMENTATION_STATUS.md`).

New tables (all UUID PKs, `created_at`/`updated_at`, `created_by`,
`deleted_at` soft-delete unless noted):

| Table | Purpose | Key columns |
|---|---|---|
| `test_cases` | FAT/SFAT/SAT cases, discriminated by `test_type` | `organisation_id`, `project_id`, `test_type`, `reference`, `title`, `steps` JSON, `status` |
| `test_executions` | Immutable runs of a test case (no soft-delete) | `test_case_id` FK, `executed_by`, `status`, `step_results` JSON, `witnessed_by`/`witnessed_at`, `approved_by`/`approved_at` |
| `test_case_requirements` | Link table test case ↔ requirement | composite PK, `ON DELETE CASCADE` both sides; no `organisation_id` (scoped via parent) |
| `test_case_io_points` | Link table test case ↔ IO point | composite PK, `ON DELETE CASCADE` both sides; no `organisation_id` (scoped via parent) |
| `hvac_profiles` | HVAC schedules/setpoints/operating modes | `organisation_id`, `project_id`, `system_id`, `equipment_id`, `name`, `profile_type`, `settings` JSON |
| `bacnet_mappings` | Offline BACnet mappings | `organisation_id`, `project_id`, `io_point_id`, `device_instance`, `object_type`, `object_instance`, `object_name` |
| `modbus_mappings` | Offline Modbus mappings | `organisation_id`, `project_id`, `io_point_id`, `device_address`, `register_type`, `register_address`, `data_type` |
| `reports` | Generated report metadata | `organisation_id`, `project_id` (nullable), `name`, `report_type`, `status`, `storage_key`, `parameters` JSON, `generated_by`, `generated_at` |

Partial unique indexes (deleted_at IS NULL), created in the migration
AND declared in the SQLAlchemy models: `test_cases
(project_id, test_type, reference)`, `bacnet_mappings
(project_id, device_instance, object_type, object_instance)` where all
key columns are NOT NULL, `modbus_mappings (project_id,
device_address, register_type, register_address)` where all key
columns are NOT NULL.

RLS enabled in 0006 (Postgres only; the SQL is skipped on SQLite) on:
`test_cases`, `hvac_profiles`, `bacnet_mappings`, `modbus_mappings`,
`reports` (one tenant policy each, same shape as 0002) and
`test_executions`, `test_case_requirements`, `test_case_io_points`
(scoped transitively via a join to `test_cases`). `FORCE RLS` is
deliberately NOT enabled, same reason as 0002–0005.

### 15.6 Phase 5 implementation — migration 0007 (`0007_phase5_siemens_desigo_graphics_alarms_trends_qaqc_handover`, 2026-12-09)

Migration 0007 is the Phase 5 migration.

Migration 0007 is the Phase 5 migration. It is linear (`0006` →
`0007`, reversible `downgrade()` implemented) and verified against
SQLite **and** real PostgreSQL 16.16 (see `IMPLEMENTATION_STATUS.md` —
scratch DB owned by the non-superuser `bmspro` user, 0001→0007 clean,
head `0007`, 39 tables; RLS policies present on all 10 new tables).

New tables (all UUID PKs, `created_at`/`updated_at`, `created_by`,
`deleted_at` soft-delete unless noted):

| Table | Purpose | Key columns |
|---|---|---|
| `siemens_items` | Offline Siemens workspace items | `organisation_id`, `project_id`, `io_point_id`, `equipment_id`, `reference`, `title`, `item_type`, `source`, `payload` JSON |
| `desigo_items` | Offline Desigo CC workspace items | Same shape as `siemens_items` |
| `graphics` | Graphic definitions | `organisation_id`, `project_id`, `system_id`, `name`, `graphic_type`, `definition` JSON, `status` |
| `alarms` | Alarm definitions + state | `organisation_id`, `project_id`, `io_point_id`, `equipment_id`, `name`, `severity`, `state`, `condition`, `threshold_value`, `acknowledged_by`/`acknowledged_at`, `resolved_at` |
| `trends` | Trend definitions | `organisation_id`, `project_id`, `io_point_id`, `name`, `interval_seconds`, `unit`, `analysis_result` JSON |
| `trend_series` | Raw sampled values (no soft-delete) | `trend_id` FK, `sampled_at`, `value` NUMERIC(19,4), `quality`; `UNIQUE (trend_id, sampled_at)` for ingest upsert |
| `qa_qc_issues` | QA/QC issues | `organisation_id`, `project_id`, `reference`, `title`, `severity`, `status`, `category`, `related_*` ids, `assigned_to`, `due_at`, `resolved_at`, `verified_at` |
| `qa_qc_comments` | Comments on QA/QC issues (Phase 5 addition, §11.1) | `issue_id` FK CASCADE, `author_id`, `text`; no soft-delete |
| `handover_packages` | Handover packages | `organisation_id`, `project_id`, `name`, `status`, `checklist` JSON, `signed_off_by`/`signed_off_at`, `notes` |
| `handover_documents` | Link table package ↔ document | composite PK, `ON DELETE CASCADE` both sides; no `organisation_id` (scoped via parent) |

Partial unique index (`deleted_at IS NULL`), created in the migration
AND declared in the SQLAlchemy model: `qa_qc_issues
(project_id, reference)`. No Boolean column exists in this migration,
so the Phase 4 `server_default=sa.text("0")` bug class cannot recur
here (verified by a repo-wide grep — the only remaining match is the
0004 migration's own docstring describing the fixed bug).

RLS enabled in 0007 (Postgres only; the SQL is skipped on SQLite) on
all 10 tables (one tenant policy each, same shape as 0002–0006):
`siemens_items`, `desigo_items`, `graphics`, `alarms`, `trends`,
`qa_qc_issues`, `handover_packages` directly, and `trend_series`
(via `trends`), `qa_qc_comments` (via `qa_qc_issues`),
`handover_documents` (via `handover_packages`) transitively.
`FORCE RLS` is deliberately NOT enabled, same reason as 0002–0006.
RLS *execution* (enforcement as a non-owner role, T-11/T-12) is still
not verified — the Postgres checks ran as the table owner, which
bypasses RLS without `FORCE RLS`; application-level
`organisation_id` filtering remains the enforced isolation.

---

### 15.7 Phase 6 implementation — migration 0008 (`0008_phase6_billing_deployment_edge`, 2026-12-09)

Migration 0008 is the Phase 6 migration. It is linear (`0007` →
`0008`, reversible `downgrade()` implemented) and verified against
SQLite **and** real PostgreSQL 16.16 (see `IMPLEMENTATION_STATUS.md`
— scratch DB, 0001→0008 clean, head `0008`, 44 tables on SQLite;
plans seeded: 4 rows).

New tables (all UUID PKs, `created_at`/`updated_at`, `created_by`):

| Table | Purpose | Key columns |
|---|---|---|
| `subscription_plans` | Global plan catalogue (no tenant rows) | `key` UNIQUE, `name`, `seats`, `max_projects`, `max_io_points`, `ai_calls_per_month`, `is_active` |
| `subscriptions` | Org subscription (see §13.3) | `organisation_id`, `plan_key` FK → `subscription_plans(key)`, `status`, `seats`, `trial_ends_at`, `cancelled_at`, `external_*_id`, `metadata` JSONB |
| `deployment_configs` | Per-org deployment config (see §13A.1) | `organisation_id`, `edition`, `*_ref` name-only refs, `backup_schedule_cron`, `backup_retention_days`, `notes`; soft-delete |
| `edge_connectors` | Edge Connector registration (see §13A.2) | `organisation_id`, `name`, `status`, `outbound_only`/`read_only` (default TRUE), `allowlist` JSON, `last_seen_at`, `last_health`; soft-delete |
| `edge_connector_commands` | Stored commands, never executed (see §13A.3) | `organisation_id`, `edge_connector_id`, `command`, `payload` JSON, `status` |

Partial unique indexes: `subscriptions (organisation_id) WHERE
status IN ('trialing','active','past_due')` (one live subscription
per org) and `deployment_configs (organisation_id) WHERE deleted_at
IS NULL` (one active config per org). Booleans use `sa.true()`
server defaults or Python-side defaults only — no `sa.text("0")` /
`sa.text("1")` anywhere (repo-wide grep, see
`IMPLEMENTATION_STATUS.md` Phase 6).

RLS enabled in 0008 (Postgres only; the SQL is skipped on SQLite)
on the four organisation-scoped tables (one tenant policy each,
same shape as 0002–0007): `subscriptions`, `deployment_configs`,
`edge_connectors` directly, and `edge_connector_commands`
(direct `organisation_id`). `subscription_plans` is the documented
RLS exception (global catalogue, §13.1). `FORCE RLS` is deliberately
NOT enabled — see the Phase 6 decision in
`TENANT_SECURITY_DESIGN.md` §4.2.

RLS *execution* (T-11/T-12) was **verified on real PostgreSQL 16
in Phase 6** — see `IMPLEMENTATION_STATUS.md` Phase 6 and
`scripts/rls_smoke_test.sql` / `tests/test_rls_postgres.py`.
Key result: enforcement only applies to a **non-owner** role.
Tables created by Alembic as the `bmspro` role are owned by
`bmspro`, and the owner bypasses RLS — so the verified setup runs
migrations as the `postgres` (migration) role and checks as
`bmspro` with `SET ROLE` + `app.current_organisation_id`. A
second Phase 6 finding: a session that explicitly sets the RLS
variable to `''` errors (`invalid input syntax for type uuid`)
inside the policy cast, while a session that never sets it sees 0
rows (fail closed). The app never sets `''` (`resolve_tenant`
raises before calling `set_tenant_context` with no org), so this
does not affect runtime; a future hardening fix is
`NULLIF(current_setting(...), '')::uuid` in the policies.

---

## 16. Migration Strategy

1. **Alembic only.** Every schema change is an Alembic migration under `apps/api/alembic/versions/`. No manual DDL on shared/staging/production databases. Local dev may use `alembic upgrade head` after pulling.
2. **One change, one migration.** A migration does one logical thing (create a table, add a column + index, add an RLS policy). Its `revision`/`down_revision` chain is linear.
3. **Reversible where feasible.** Every migration implements `downgrade()` unless the change is genuinely irreversible (e.g. dropping a column with data loss) — in which case the migration documents why and the data is backed up first.
4. **Initial migration (Phase 1):** extensions (`pgcrypto`), enum types (§1.2), core tables (`organisations`, `users`, `memberships`), then project/document/IO tables, then the remaining modules in dependency order (§6 of `FINAL_ARCHITECTURE.md`). RLS policies are added in the same or an immediately following migration.
5. **Expand-and-contract for breaking changes:** add the new column/table → deploy code that writes both / reads the new one → backfill → deploy code that reads only the new one → drop the old column in a later migration. Never drop a column in the same release that stops writing it.
6. **CI check:** CI runs `alembic upgrade head` against a fresh Postgres 16, then `alembic downgrade -1` + `upgrade head` for the latest migration, then the test suite. A migration that fails any of these blocks the merge.
7. **Data migrations** (backfills) are separate migrations or Celery jobs, clearly labelled, idempotent, and batched for large tables.
8. **Versioning:** The schema version is the Alembic head revision. `API_SPECIFICATION.md` documents how the API reports its version; the two are not the same number and must not be conflated.
9. **Enterprise:** The same migrations run against every Enterprise database. No per-customer schema divergence is permitted.

---

## 17. Seeding and Reference Data

- **Seed script (dev only):** `scripts/seed.py` (or equivalent) creates one demo organisation, users for each role, one demo project with buildings/systems/equipment/controllers/IO points, and a handful of documents/requirements/test cases. Seed data is **labelled as demo** and never runs automatically in staging/production.
- **No production seed** contains real customer data, real credentials, or real provider keys.
- **Enum/reference data** (point types, document types) lives in code (Pydantic/Zod allowlists) in v1, not in lookup tables — see the per-table notes above.

---

## 18. Schema Change Checklist

Before merging any schema change, confirm:

- [ ] Alembic migration exists, is linear, and has a `downgrade()` or a documented reason not to.
- [ ] New/changed table follows §1.1 (UUID PK, audit fields, `organisation_id` or a documented §1.3 exception, soft-delete decision stated).
- [ ] FKs have an explicit `ON DELETE`; indexes exist for every FK and for the common list query.
- [ ] Unique constraints are in the schema, not only in code.
- [ ] RLS policy added/updated (or an explicit note that the table is intentionally without RLS, with a reason).
- [ ] `DATABASE_SCHEMA.md` updated in the same change (this document is the schema's human-readable source of truth alongside the migrations).
- [ ] `API_SPECIFICATION.md` updated if the change affects an endpoint's request/response shape.
- [ ] Migration passes CI (`upgrade head`, `downgrade`/`upgrade`, tests).
- [ ] No secrets, credentials, or real customer data in the migration or seed.

---

*End of DATABASE_SCHEMA.md — Phase 1, 2026-12-09.*
