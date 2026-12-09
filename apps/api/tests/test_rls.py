"""RLS migration checks.

Postgres is not available in this VM, so RLS *execution* (T-11/T-12
against a real Postgres 16) is NOT verified here — see
IMPLEMENTATION_STATUS.md. What this module does verify:
- migration 0002 exists, is linear (0001 -> 0002), and applies cleanly
  against SQLite (upgrade + downgrade + upgrade);
- the migration file contains the RLS enablement + one policy per
  tenant table, with the fail-closed `current_setting(...) <> ''` guard;
- the application sets the RLS session variables only on Postgres
  (a no-op on SQLite, so requests still work on the fallback).
"""
import pathlib
import re
import subprocess
import sys

import pytest
from sqlalchemy import create_engine

from app.core.security import set_tenant_context
from tests.conftest import TestingSession

MIGRATION = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0002_phase1_auth_rls.py"
API_DIR = pathlib.Path(__file__).resolve().parents[1]
ALEMBIC_BIN = API_DIR / ".venv" / "bin" / "alembic"


def _alembic(*args, env_extra=None):
    import os

    env = dict(os.environ)
    if env_extra:
        env.update(env_extra)
    return subprocess.run([str(ALEMBIC_BIN), *args], cwd=str(API_DIR),
                          env=env, capture_output=True, text=True)


def test_migration_0002_exists_and_is_linear():
    # NOTE: the repo's own alembic/ package shadows the installed alembic
    # library when imported in-process, so the chain is checked by parsing
    # the revision files and by the alembic console script (see below).
    m1 = (API_DIR / "alembic" / "versions" / "0001_initial.py").read_text()
    m2 = MIGRATION.read_text()
    assert re.search(r'^revision = "0001"', m1, re.M) and 'down_revision = None' in m1
    assert re.search(r'^revision = "0002"', m2, re.M)
    assert re.search(r'^down_revision = "0001"', m2, re.M)
    r = _alembic("heads")
    assert r.returncode == 0, r.stderr
    assert "0002" in r.stdout


def test_migration_0002_contains_rls_for_all_tenant_tables():
    text = MIGRATION.read_text()
    for table in ["organisations", "users", "memberships", "projects", "io_points",
                  "refresh_tokens", "invitations", "audit_records"]:
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY" in text, table
        assert f"CREATE POLICY" in text
    for policy in ["organisations_member_policy", "users_shared_org_policy",
                   "memberships_tenant_policy", "projects_tenant_policy",
                   "io_points_tenant_policy", "refresh_tokens_owner_policy",
                   "invitations_tenant_policy", "audit_records_tenant_policy"]:
        assert policy in text, policy
    # Fail-closed guard: unset setting must not match any row.
    assert "current_setting('app.current_organisation_id', true) <> ''" in text
    assert "current_setting('app.current_user_id', true) <> ''" in text
    # FORCE RLS decision is recorded in the migration.
    assert "FORCE ROW LEVEL SECURITY is deliberately NOT enabled" in text


def test_migrations_apply_cleanly_on_sqlite(tmp_path):
    """upgrade head, downgrade -1, upgrade head on a scratch SQLite file."""
    db_path = tmp_path / "mig.db"
    env_extra = {"DATABASE_URL": f"sqlite:///{db_path}"}
    for args in (["upgrade", "head"], ["downgrade", "-1"], ["upgrade", "head"]):
        r = _alembic(*args, env_extra=env_extra)
        assert r.returncode == 0, r.stderr
    import sqlite3

    tables = {row[0] for row in sqlite3.connect(db_path).execute(
        "SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"organisations", "users", "memberships", "projects", "io_points",
            "refresh_tokens", "invitations", "audit_records", "alembic_version"} <= tables


def test_set_tenant_context_is_noop_on_sqlite():
    db = TestingSession()
    try:
        set_tenant_context(db, "user-1", "org-1")  # must not raise on SQLite
    finally:
        db.close()
