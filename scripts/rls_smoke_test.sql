-- RLS enforcement smoke test (Phase 6, T-11/T-12) — MANUAL PROCEDURE.
--
-- Run against a scratch database migrated to head (0008) as the
-- postgres superuser, e.g.:
--   sudo -u postgres createdb -O bmspro bmspro_p6scratch
--   sudo -u postgres psql -d bmspro_p6scratch -c "..."   (see runbook)
--   DATABASE_URL=<redacted> alembic upgrade head   # as table owner (postgres)
--   sudo -u postgres psql -d bmspro_p6scratch -v ON_ERROR_STOP=1 -f scripts/rls_smoke_test.sql
--
-- The script inserts fixture rows as the owner (which bypasses RLS),
-- then SET ROLE bmspro (non-superuser, non-owner) and checks:
--   T-11  with app.current_organisation_id = Org A: only Org A rows
--         are visible (projects + subscriptions + edge_connectors are
--         directly scoped; document_revisions + test_executions are
--         transitively scoped); an insert for Org B is blocked.
--   T-12  with the variable unset: no tenant rows are visible.
-- Expected output is annotated below each query. The script ends with
-- RESET ROLE and a cleanup TRUNCATE (scratch DB only — never run this
-- against bmspro_dev or any production database).
\set ON_ERROR_STOP on

-- ---------------------------------------------------------------- setup
TRUNCATE test_executions, test_cases, document_revisions, documents,
  edge_connectors, subscriptions, projects, memberships, users,
  organisations RESTART IDENTITY CASCADE;

INSERT INTO users (id, email, full_name, status, created_at, updated_at)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'rls-a@example.com', 'RLS A',
        'active', now(), now());

INSERT INTO organisations (id, name, slug, edition, entitlements,
  ai_consent_external_providers, created_at, updated_at)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'RLS Org A', 'rls-org-a', 'saas', '{}', false, now(), now()),
  ('22222222-2222-4222-8222-222222222222', 'RLS Org B', 'rls-org-b', 'saas', '{}', false, now(), now());

INSERT INTO projects (id, organisation_id, name, status, created_at, updated_at)
VALUES
  ('a0000000-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111', 'Project A', 'active', now(), now()),
  ('b0000000-0000-4000-8000-00000000000b', '22222222-2222-4222-8222-222222222222', 'Project B', 'active', now(), now());

INSERT INTO documents (id, organisation_id, project_id, name, created_at, updated_at)
VALUES
  ('a0000000-0000-4000-8000-0000000000a1', '11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000a', 'Doc A', now(), now()),
  ('b0000000-0000-4000-8000-0000000000b1', '22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-00000000000b', 'Doc B', now(), now());

INSERT INTO document_revisions (id, document_id, revision_number, filename,
  content_type, size_bytes, sha256, storage_path, created_at, updated_at)
VALUES
  ('a0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-0000000000a1', 1, 'a.pdf', 'application/pdf', 10, 'aa', 'org/a/a.pdf', now(), now()),
  ('b0000000-0000-4000-8000-0000000000b2', 'b0000000-0000-4000-8000-0000000000b1', 1, 'b.pdf', 'application/pdf', 10, 'bb', 'org/b/b.pdf', now(), now());

INSERT INTO test_cases (id, organisation_id, project_id, test_type, reference,
  title, status, created_at, updated_at)
VALUES ('a0000000-0000-4000-8000-0000000000a3', '11111111-1111-4111-8111-111111111111',
        'a0000000-0000-4000-8000-00000000000a', 'fat', 'FAT-001', 'Case A', 'draft', now(), now());

INSERT INTO test_executions (id, test_case_id, status, created_at, updated_at)
VALUES ('a0000000-0000-4000-8000-0000000000a4', 'a0000000-0000-4000-8000-0000000000a3', 'passed', now(), now());

INSERT INTO subscriptions (id, organisation_id, plan_key, status,
  billing_provider, subscription_metadata, created_at, updated_at)
VALUES ('a0000000-0000-4000-8000-0000000000a5', '11111111-1111-4111-8111-111111111111',
        'trial', 'trialing', 'stub', '{}', now(), now());

INSERT INTO edge_connectors (id, organisation_id, name, status, outbound_only,
  read_only, allowlist, created_at, updated_at)
VALUES ('a0000000-0000-4000-8000-0000000000a6', '11111111-1111-4111-8111-111111111111',
        'Site A', 'registered', true, true, '[]', now(), now());

-- ------------------------------------------------------- T-11: as Org A
SET ROLE bmspro;
SELECT set_config('app.current_organisation_id', '11111111-1111-4111-8111-111111111111', false);
SELECT set_config('app.current_user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);

-- Expected: 1 row (Project A only).
SELECT 'T11 projects as Org A (expect 1: Project A)' AS check, count(*) FROM projects;
-- Expected: 1 row (Org A subscription only).
SELECT 'T11 subscriptions as Org A (expect 1)' AS check, count(*) FROM subscriptions;
-- Expected: 1 row (Site A only).
SELECT 'T11 edge_connectors as Org A (expect 1)' AS check, count(*) FROM edge_connectors;
-- Expected: 1 row (revision of Doc A only — transitive via documents).
SELECT 'T11 document_revisions as Org A (expect 1)' AS check, count(*) FROM document_revisions;
-- Expected: 1 row (execution of Case A only — transitive via test_cases).
SELECT 'T11 test_executions as Org A (expect 1)' AS check, count(*) FROM test_executions;

-- Expected: the insert is blocked by the policy (WITH CHECK). The DO
-- block catches the error and reports it instead of aborting the script.
DO $$
DECLARE
  blocked boolean := false;
BEGIN
  BEGIN
    INSERT INTO projects (id, organisation_id, name, status, created_at, updated_at)
    VALUES ('c0000000-0000-4000-8000-00000000000c', '22222222-2222-4222-8222-222222222222',
            'Sneaky', 'draft', now(), now());
  EXCEPTION WHEN insufficient_privilege THEN
    blocked := true;
    RAISE NOTICE 'T11 cross-org insert blocked as expected (%)', SQLERRM;
  END;
  IF NOT blocked THEN
    RAISE EXCEPTION 'T11 FAILED: cross-org insert was NOT blocked';
  END IF;
END $$;

-- ------------------------------------------------- T-12: variable unset
-- T-12 needs a FRESH session: once set_config has run in a session the
-- variable cannot be returned to the truly-unset state (RESET leaves
-- it as '', and ''::uuid errors inside the policy — see the note in
-- IMPLEMENTATION_STATUS.md). A fresh session that never sets the
-- variable sees nothing (fail closed).
\connect bmspro_p6scratch
SET ROLE bmspro;
-- NOTE: no set_config calls here — the variable is truly unset.

-- Expected: 0 rows in every tenant table (fail closed).
SELECT 'T12 projects unset (expect 0)' AS check, count(*) FROM projects;
SELECT 'T12 subscriptions unset (expect 0)' AS check, count(*) FROM subscriptions;
SELECT 'T12 edge_connectors unset (expect 0)' AS check, count(*) FROM edge_connectors;
SELECT 'T12 document_revisions unset (expect 0)' AS check, count(*) FROM document_revisions;
SELECT 'T12 test_executions unset (expect 0)' AS check, count(*) FROM test_executions;

RESET ROLE;

-- ---------------------------------------------------------------- cleanup
TRUNCATE test_executions, test_cases, document_revisions, documents,
  edge_connectors, subscriptions, projects, memberships, users,
  organisations RESTART IDENTITY CASCADE;
SELECT 'RLS smoke test complete' AS result;
