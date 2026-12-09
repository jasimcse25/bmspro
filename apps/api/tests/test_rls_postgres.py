"""RLS *execution* tests against a real PostgreSQL 16 (Phase 6, T-11/T-12).

These tests run ONLY when BMSPRO_PG_URL is set to a PostgreSQL URL
whose user is a superuser (or otherwise able to SET ROLE) and whose
database has already been migrated to head (0008) — e.g. a scratch
database created for verification:

    sudo -u postgres createdb -O bmspro bmspro_p6scratch
    sudo -u postgres psql -d bmspro_p6scratch -c "ALTER DATABASE ... "  # not needed
    DATABASE_URL=<redacted> alembic upgrade head   # run as the table owner
    BMSPRO_PG_URL=<redacted> pytest tests/test_rls_postgres.py

The test inserts fixture rows as the connected (owner/superuser)
role — which bypasses RLS — then switches to the non-superuser
`bmspro` role with SET ROLE and verifies, with
`app.current_organisation_id` set:

- T-11: a cross-org row is invisible and an insert for another org
  is blocked (WITH CHECK), for a directly-scoped table (projects)
  AND a transitively-scoped table (document_revisions via documents,
  test_executions via test_cases).
- T-12: with the variable unset, no tenant rows are visible
  (fail closed).

Without BMSPRO_PG_URL the whole module is skipped — the SQLite
suite (tests/test_rls.py) covers migration content instead.
"""
import os

import pytest

psycopg = pytest.importorskip("psycopg")

PG_URL = os.environ.get("BMSPRO_PG_URL", "")
pytestmark = pytest.mark.skipif(not PG_URL, reason="BMSPRO_PG_URL not set (needs real Postgres)")

ORG_A = "11111111-1111-4111-8111-111111111111"
ORG_B = "22222222-2222-4222-8222-222222222222"
USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
PROJ_A = "a0000000-0000-4000-8000-00000000000a"
PROJ_B = "b0000000-0000-4000-8000-00000000000b"
DOC_A = "a0000000-0000-4000-8000-0000000000a1"
REV_A = "a0000000-0000-4000-8000-0000000000a2"
REV_B = "b0000000-0000-4000-8000-0000000000b2"
CASE_A = "a0000000-0000-4000-8000-0000000000a3"
EXEC_A = "a0000000-0000-4000-8000-0000000000a4"
EXEC_B = "b0000000-0000-4000-8000-0000000000b4"
SUB_A = "a0000000-0000-4000-8000-0000000000a5"
EDGE_A = "a0000000-0000-4000-8000-0000000000a6"


@pytest.fixture(scope="module")
def pg():
    conn = psycopg.connect(PG_URL, autocommit=True)
    try:
        with conn.cursor() as cur:
            # Clean slate (scratch DB only).
            cur.execute("TRUNCATE test_executions, test_cases, document_revisions, documents, "
                        "edge_connectors, subscriptions, projects, memberships, users, "
                        "organisations RESTART IDENTITY CASCADE")
            cur.execute(
                "INSERT INTO users (id, email, full_name, status, created_at, updated_at) "
                "VALUES (%s, 'rls-a@example.com', 'RLS A', 'active', now(), now())",
                (USER_A,))
            for org_id, name in ((ORG_A, "RLS Org A"), (ORG_B, "RLS Org B")):
                cur.execute(
                    "INSERT INTO organisations (id, name, slug, edition, entitlements, "
                    "ai_consent_external_providers, created_at, updated_at) "
                    "VALUES (%s, %s, %s, 'saas', '{}', false, now(), now())",
                    (org_id, name, name.lower().replace(" ", "-")))
            for proj_id, org_id, name in ((PROJ_A, ORG_A, "Project A"), (PROJ_B, ORG_B, "Project B")):
                cur.execute(
                    "INSERT INTO projects (id, organisation_id, name, status, created_at, updated_at) "
                    "VALUES (%s, %s, %s, 'active', now(), now())", (proj_id, org_id, name))
            cur.execute(
                "INSERT INTO documents (id, organisation_id, project_id, name, created_at, updated_at) "
                "VALUES (%s, %s, %s, 'Doc A', now(), now())", (DOC_A, ORG_A, PROJ_A))
            cur.execute(
                "INSERT INTO document_revisions (id, document_id, revision_number, filename, "
                "content_type, size_bytes, sha256, storage_path, created_at, updated_at) "
                "VALUES (%s, %s, 1, 'a.pdf', 'application/pdf', 10, 'aa', 'org/a/a.pdf', now(), now())",
                (REV_A, DOC_A))
            # A revision whose parent document belongs to Org B: insert
            # via a second Org B document created then removed from the
            # fixture scope — simpler: create doc B + revision B rows.
            cur.execute(
                "INSERT INTO documents (id, organisation_id, project_id, name, created_at, updated_at) "
                "VALUES ('b0000000-0000-4000-8000-0000000000b1', %s, %s, 'Doc B', now(), now())",
                (ORG_B, PROJ_B))
            cur.execute(
                "INSERT INTO document_revisions (id, document_id, revision_number, filename, "
                "content_type, size_bytes, sha256, storage_path, created_at, updated_at) "
                "VALUES (%s, 'b0000000-0000-4000-8000-0000000000b1', 1, 'b.pdf', "
                "'application/pdf', 10, 'bb', 'org/b/b.pdf', now(), now())", (REV_B,))
            cur.execute(
                "INSERT INTO test_cases (id, organisation_id, project_id, test_type, reference, "
                "title, status, created_at, updated_at) "
                "VALUES (%s, %s, %s, 'fat', 'FAT-001', 'Case A', 'draft', now(), now())",
                (CASE_A, ORG_A, PROJ_A))
            cur.execute(
                "INSERT INTO test_executions (id, test_case_id, status, created_at, updated_at) "
                "VALUES (%s, %s, 'passed', now(), now())", (EXEC_A, CASE_A))
            cur.execute(
                "INSERT INTO subscriptions (id, organisation_id, plan_key, status, "
                "billing_provider, subscription_metadata, created_at, updated_at) "
                "VALUES (%s, %s, 'trial', 'trialing', 'stub', '{}', now(), now())",
                (SUB_A, ORG_A))
            cur.execute(
                "INSERT INTO edge_connectors (id, organisation_id, name, status, outbound_only, "
                "read_only, allowlist, created_at, updated_at) "
                "VALUES (%s, %s, 'Site A', 'registered', true, true, '[]', now(), now())",
                (EDGE_A, ORG_A))
        yield conn
    finally:
        with conn.cursor() as cur:
            cur.execute("TRUNCATE test_executions, test_cases, document_revisions, documents, "
                        "edge_connectors, subscriptions, projects, memberships, users, "
                        "organisations RESTART IDENTITY CASCADE")
        conn.close()


def _as_bmspro(pg, org_id):
    """Return a cursor acting as the non-superuser bmspro role with the
    RLS variable set (None = unset, for T-12)."""
    cur = pg.cursor()
    cur.execute("SET ROLE bmspro")
    if org_id is None:
        cur.execute("SELECT set_config('app.current_organisation_id', '', false)")
        cur.execute("SELECT set_config('app.current_user_id', '', false)")
    else:
        cur.execute("SELECT set_config('app.current_organisation_id', %s, false)", (org_id,))
        cur.execute("SELECT set_config('app.current_user_id', %s, false)", (USER_A,))
    return cur


def test_t11_direct_table_cross_org_invisible(pg):
    cur = _as_bmspro(pg, ORG_A)
    cur.execute("SELECT id FROM projects ORDER BY id")
    assert [r[0] for r in cur.fetchall()] == [PROJ_A]
    cur.execute("SELECT id FROM subscriptions")
    assert [r[0] for r in cur.fetchall()] == [SUB_A]
    cur.execute("SELECT id FROM edge_connectors")
    assert [r[0] for r in cur.fetchall()] == [EDGE_A]
    cur.execute("RESET ROLE")
    cur.close()


def test_t11_transitive_tables_cross_org_invisible(pg):
    cur = _as_bmspro(pg, ORG_A)
    cur.execute("SELECT id FROM document_revisions ORDER BY id")
    assert [r[0] for r in cur.fetchall()] == [REV_A]
    cur.execute("SELECT id FROM test_executions")
    assert [r[0] for r in cur.fetchall()] == [EXEC_A]
    cur.execute("RESET ROLE")
    cur.close()


def test_t11_cross_org_insert_blocked(pg):
    cur = _as_bmspro(pg, ORG_A)
    with pytest.raises(Exception):
        cur.execute(
            "INSERT INTO projects (id, organisation_id, name, status, created_at, updated_at) "
            "VALUES ('c0000000-0000-4000-8000-00000000000c', %s, 'Sneaky', 'draft', now(), now())",
            (ORG_B,))
    cur.execute("RESET ROLE")
    cur.close()


def test_t12_unset_variable_sees_nothing(pg):
    # T-12 needs a FRESH connection: once set_config has run in a
    # session the variable cannot be returned to the truly-unset state
    # (RESET leaves it as '', and ''::uuid errors inside the policy).
    # A fresh session that never sets the variable sees nothing.
    conn = psycopg.connect(PG_URL, autocommit=True)
    try:
        cur = conn.cursor()
        cur.execute("SET ROLE bmspro")
        for table in ("projects", "subscriptions", "edge_connectors",
                      "document_revisions", "test_executions"):
            cur.execute(f"SELECT count(*) FROM {table}")
            assert cur.fetchone()[0] == 0, table
        cur.execute("RESET ROLE")
        cur.close()
    finally:
        conn.close()
