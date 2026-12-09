"""RLS migration checks.

Postgres is not available in this VM, so RLS *execution* (T-11/T-12
against a real Postgres 16) is NOT verified here — see
IMPLEMENTATION_STATUS.md. What this module does verify:
- migration 0008 exists, is linear (0001 -> ... -> 0008), and applies cleanly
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
MIGRATION_0003 = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0003_phase2_entities_documents.py"
MIGRATION_0004 = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0004_phase3_ai_requirements_sequences_hlc.py"
MIGRATION_0005 = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0005_phase4_hlc_hot_loop_check.py"
MIGRATION_0006 = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0006_phase4_testing_hvac_protocols_reports.py"
MIGRATION_0007 = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0007_phase5_siemens_desigo_graphics_alarms_trends_qaqc_handover.py"
MIGRATION_0008 = pathlib.Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0008_phase6_billing_deployment_edge.py"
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
    m3 = MIGRATION_0003.read_text()
    m4 = MIGRATION_0004.read_text()
    m5 = MIGRATION_0005.read_text()
    m6 = MIGRATION_0006.read_text()
    m7 = MIGRATION_0007.read_text()
    m8 = MIGRATION_0008.read_text()
    assert re.search(r'^revision = "0001"', m1, re.M) and 'down_revision = None' in m1
    assert re.search(r'^revision = "0002"', m2, re.M)
    assert re.search(r'^down_revision = "0001"', m2, re.M)
    assert re.search(r'^revision = "0003"', m3, re.M)
    assert re.search(r'^down_revision = "0002"', m3, re.M)
    assert re.search(r'^revision = "0004"', m4, re.M)
    assert re.search(r'^down_revision = "0003"', m4, re.M)
    assert re.search(r'^revision = "0005"', m5, re.M)
    assert re.search(r'^down_revision = "0004"', m5, re.M)
    assert re.search(r'^revision = "0006"', m6, re.M)
    assert re.search(r'^down_revision = "0005"', m6, re.M)
    assert re.search(r'^revision = "0007"', m7, re.M)
    assert re.search(r'^down_revision = "0006"', m7, re.M)
    assert re.search(r'^revision = "0008"', m8, re.M)
    assert re.search(r'^down_revision = "0007"', m8, re.M)
    r = _alembic("heads")
    assert r.returncode == 0, r.stderr
    assert "0008" in r.stdout


def test_migration_0003_contains_rls_for_new_tenant_tables():
    text = MIGRATION_0003.read_text()
    for table in ["buildings", "systems", "equipment", "controllers", "documents", "document_revisions"]:
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY" in text, table
    for policy in ["buildings_tenant_policy", "systems_tenant_policy",
                   "equipment_tenant_policy", "controllers_tenant_policy",
                   "documents_tenant_policy", "document_revisions_tenant_policy"]:
        assert policy in text, policy
    assert "current_setting('app.current_organisation_id', true) <> ''" in text
    assert "FORCE ROW LEVEL SECURITY is deliberately NOT enabled" in text


def test_migration_0004_contains_rls_for_new_tenant_tables():
    text = MIGRATION_0004.read_text()
    for table in ["requirements", "control_sequences", "hlc_records", "hlc_io_points",
                  "ai_sessions", "ai_usage_records"]:
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY" in text, table
    for policy in ["requirements_tenant_policy", "control_sequences_tenant_policy",
                   "hlc_records_tenant_policy", "hlc_io_points_tenant_policy",
                   "ai_sessions_tenant_policy", "ai_usage_records_tenant_policy"]:
        assert policy in text, policy
    assert "current_setting('app.current_organisation_id', true) <> ''" in text
    assert "FORCE ROW LEVEL SECURITY is deliberately NOT enabled" in text
    # ai_sessions is created before the tables that reference it (Postgres
    # requires the referenced table to exist when the FK is created).
    order = [text.index(f'op.create_table(\n        "{t}",') for t in
             ["ai_sessions", "requirements", "control_sequences"]]
    assert order == sorted(order)


def test_migration_0005_revises_hlc_to_hot_loop_check():
    text = MIGRATION_0005.read_text()
    # New columns (migration 0005 revises 0004 in place; it does not
    # rewrite it — the linear chain is the record of the change).
    # SQLite uses batch mode (copy-and-move) because plain ALTER cannot
    # add a column carrying a FK there.
    assert "batch_alter_table" in text
    for col in ('"outcome"', '"performed_by"', '"performed_at"'):
        assert f'sa.Column({col}' in text, col
    assert "outcome IN ('pass','fail','partial','not_run')" in text
    assert "def downgrade" in text and "drop_column" in text


def test_migration_0008_contains_rls_for_new_tenant_tables():
    text = MIGRATION_0008.read_text()
    for table in ["subscriptions", "deployment_configs", "edge_connectors",
                  "edge_connector_commands"]:
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY" in text, table
    for policy in ["subscriptions_tenant_policy", "deployment_configs_tenant_policy",
                   "edge_connectors_tenant_policy", "edge_connector_commands_tenant_policy"]:
        assert policy in text, policy
    assert "current_setting('app.current_organisation_id', true) <> ''" in text
    assert "FORCE ROW LEVEL SECURITY is deliberately NOT enabled" in text
    # subscription_plans is the documented RLS exception: global catalogue.
    assert "subscription_plans" in text and "ENABLE ROW LEVEL SECURITY" in text
    assert "subscription_plans_tenant_policy" not in text
    # Phase 4 boolean-default bug (sa.text("0")) must not recur.
    assert 'sa.text("0")' not in text and "sa.text('0')" not in text
    assert 'sa.text("1")' not in text and "sa.text('1')" not in text
    # Seed catalogue matches the in-code limits.
    for key in ("trial", "starter", "professional", "enterprise"):
        assert f'"key": "{key}"' in text, key


def test_migration_0007_contains_rls_for_new_tenant_tables():
    text = MIGRATION_0007.read_text()
    for table in ["siemens_items", "desigo_items", "graphics", "alarms",
                  "trends", "trend_series", "qa_qc_issues", "qa_qc_comments",
                  "handover_packages", "handover_documents"]:
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY" in text, table
    for policy in ["siemens_items_tenant_policy", "desigo_items_tenant_policy",
                   "graphics_tenant_policy", "alarms_tenant_policy",
                   "trends_tenant_policy", "trend_series_tenant_policy",
                   "qa_qc_issues_tenant_policy", "qa_qc_comments_tenant_policy",
                   "handover_packages_tenant_policy", "handover_documents_tenant_policy"]:
        assert policy in text, policy
    assert "current_setting('app.current_organisation_id', true) <> ''" in text
    assert "FORCE ROW LEVEL SECURITY is deliberately NOT enabled" in text
    # Transitive tables are scoped via their parents.
    assert "trend_series.trend_id" in text
    assert "qa_qc_comments.issue_id" in text
    assert "handover_documents.handover_package_id" in text
    # Phase 4 boolean-default bug (sa.text("0")) must not recur.
    assert 'sa.text("0")' not in text and "sa.text('0')" not in text
    assert 'sa.text("1")' not in text and "sa.text('1')" not in text


def test_migration_0006_contains_rls_for_new_tenant_tables():
    text = MIGRATION_0006.read_text()
    for table in ["test_cases", "test_executions", "test_case_requirements",
                  "test_case_io_points", "hvac_profiles", "bacnet_mappings",
                  "modbus_mappings", "reports"]:
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY" in text, table
    for policy in ["test_cases_tenant_policy", "test_executions_tenant_policy",
                   "test_case_requirements_tenant_policy",
                   "test_case_io_points_tenant_policy", "hvac_profiles_tenant_policy",
                   "bacnet_mappings_tenant_policy", "modbus_mappings_tenant_policy",
                   "reports_tenant_policy"]:
        assert policy in text, policy
    assert "current_setting('app.current_organisation_id', true) <> ''" in text
    assert "FORCE ROW LEVEL SECURITY is deliberately NOT enabled" in text
    # Executions/link tables are scoped transitively via test_cases.
    assert "test_executions.test_case_id" in text
    assert "test_case_requirements.test_case_id" in text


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
            "refresh_tokens", "invitations", "audit_records", "alembic_version",
            "buildings", "systems", "equipment", "controllers",
            "documents", "document_revisions", "requirements", "control_sequences",
            "hlc_records", "hlc_io_points", "ai_sessions", "ai_usage_records",
            "test_cases", "test_executions", "test_case_requirements",
            "test_case_io_points", "hvac_profiles", "bacnet_mappings",
            "modbus_mappings", "reports",
            "siemens_items", "desigo_items", "graphics", "alarms",
            "trends", "trend_series", "qa_qc_issues", "qa_qc_comments",
            "handover_packages", "handover_documents",
            "subscription_plans", "subscriptions", "deployment_configs",
            "edge_connectors", "edge_connector_commands"} <= tables


def test_set_tenant_context_is_noop_on_sqlite():
    db = TestingSession()
    try:
        set_tenant_context(db, "user-1", "org-1")  # must not raise on SQLite
    finally:
        db.close()
