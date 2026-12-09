"""Phase 1: auth fields, refresh tokens, invitations, audit, RLS.

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-09

Changes:
- users: status, last_login_at, deleted_at (soft-delete).
- memberships: invited_by/invited_at/accepted_at, deleted_at (soft-delete).
- organisations: entitlements (JSON), ai_consent_external_providers,
  data_retention_days, created_by, deleted_at.
- projects: code, client_name, site_address, started_at,
  target_completion_at, created_by, deleted_at.
- io_points: tag, controller/equipment/system ids (plain UUID strings —
  those tables land in Phase 2, so no FK yet), signal_type,
  engineering_unit, is_critical, metadata, created_by, deleted_at.
- New tables: refresh_tokens (hashed rotating refresh tokens),
  invitations (recorded only — no email is sent in Phase 1),
  audit_records (append-only).
- Postgres only: pgcrypto + Row-Level Security (RLS) policies on
  organisations, users, memberships, projects, io_points,
  refresh_tokens, invitations, audit_records, keyed on the per-request
  settings app.current_user_id / app.current_organisation_id, which the
  application sets with SET LOCAL per transaction (see
  app/core/security.py:set_tenant_context).

FORCE ROW LEVEL SECURITY is deliberately NOT enabled in this migration:
the docker-compose database uses a single role for both migrations and
the application, so forcing RLS on the table owner would break
migrations and seeding. The decision and the compensating control
(application-level organisation_id filtering on every query + the
isolation test suite) are recorded in IMPLEMENTATION_STATUS.md and
TENANT_SECURITY_DESIGN.md §4.2. Separate migration/app roles and
FORCE RLS are a Phase 6 hardening item.

SQLite (local dev/tests fallback) skips the Postgres-only RLS block;
the migration still applies cleanly there.
"""
import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

_RLS_TABLES = [
    "organisations",
    "users",
    "memberships",
    "projects",
    "io_points",
    "refresh_tokens",
    "invitations",
    "audit_records",
]

# Policies are written defensively: current_setting(..., true) returns ''
# when unset, and ''::uuid would error, so every policy first checks the
# setting is non-empty. Unset setting => no tenant rows visible (fail
# closed, T-12).
_RLS_SQL = """
CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE organisations ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE io_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_records ENABLE ROW LEVEL SECURITY;

-- Organisations: visible to their members.
CREATE POLICY organisations_member_policy ON organisations
USING (EXISTS (
  SELECT 1 FROM memberships m
  WHERE m.organisation_id = organisations.id
    AND m.user_id = current_setting('app.current_user_id', true)
    AND current_setting('app.current_user_id', true) <> ''
));

-- Users: own row, or a user who shares an organisation with the caller.
CREATE POLICY users_shared_org_policy ON users
USING (
  (current_setting('app.current_user_id', true) <> ''
   AND id = current_setting('app.current_user_id', true))
  OR EXISTS (
    SELECT 1 FROM memberships m1
    JOIN memberships m2 ON m1.organisation_id = m2.organisation_id
    WHERE m1.user_id = current_setting('app.current_user_id', true)
      AND m2.user_id = users.id
      AND current_setting('app.current_user_id', true) <> ''
  )
);

-- Memberships: own memberships, or memberships of the active organisation.
CREATE POLICY memberships_tenant_policy ON memberships
USING (
  (current_setting('app.current_user_id', true) <> ''
   AND user_id = current_setting('app.current_user_id', true))
  OR (current_setting('app.current_organisation_id', true) <> ''
   AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid)
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

-- Projects / IO points: active organisation only.
CREATE POLICY projects_tenant_policy ON projects
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY io_points_tenant_policy ON io_points
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

-- Refresh tokens: only the owning user.
CREATE POLICY refresh_tokens_owner_policy ON refresh_tokens
USING (
  current_setting('app.current_user_id', true) <> ''
  AND user_id = current_setting('app.current_user_id', true)
)
WITH CHECK (
  current_setting('app.current_user_id', true) <> ''
  AND user_id = current_setting('app.current_user_id', true)
);

-- Invitations: active organisation only.
CREATE POLICY invitations_tenant_policy ON invitations
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

-- Audit records: active organisation only (NULL-org rows are readable
-- only via the bypass/migration role, never through the app role).
CREATE POLICY audit_records_tenant_policy ON audit_records
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id IS NOT NULL
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);
"""


def _is_postgres() -> bool:
    return op.get_bind().dialect.name == "postgresql"


def upgrade() -> None:
    # NOTE: columns with a ForeignKey use batch_alter_table — plain
    # op.add_column with a FK is unsupported on SQLite ("No support for
    # ALTER of constraints"), and batch mode (copy-and-move) works on
    # both SQLite and Postgres.
    op.add_column("users", sa.Column("status", sa.String(32), nullable=False, server_default="invited"))
    op.add_column("users", sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))

    with op.batch_alter_table("memberships") as batch:
        batch.add_column(sa.Column("invited_by", sa.String(36), sa.ForeignKey("users.id", name="fk_memberships_invited_by", ondelete="SET NULL"), nullable=True))
        batch.add_column(sa.Column("invited_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))

    with op.batch_alter_table("organisations") as batch:
        batch.add_column(sa.Column("entitlements", sa.JSON(), nullable=False, server_default=sa.text("'{}'")))
        batch.add_column(sa.Column("ai_consent_external_providers", sa.Boolean(), nullable=False, server_default=sa.false()))
        batch.add_column(sa.Column("data_retention_days", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("created_by", sa.String(36), sa.ForeignKey("users.id", name="fk_organisations_created_by", ondelete="SET NULL"), nullable=True))
        batch.add_column(sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))

    with op.batch_alter_table("projects") as batch:
        batch.add_column(sa.Column("code", sa.String(64), nullable=True))
        batch.add_column(sa.Column("client_name", sa.String(255), nullable=True))
        batch.add_column(sa.Column("site_address", sa.Text(), nullable=True))
        batch.add_column(sa.Column("started_at", sa.Date(), nullable=True))
        batch.add_column(sa.Column("target_completion_at", sa.Date(), nullable=True))
        batch.add_column(sa.Column("created_by", sa.String(36), sa.ForeignKey("users.id", name="fk_projects_created_by", ondelete="SET NULL"), nullable=True))
        batch.add_column(sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))

    with op.batch_alter_table("io_points") as batch:
        batch.add_column(sa.Column("tag", sa.String(128), nullable=True))
        batch.add_column(sa.Column("controller_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("equipment_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("system_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("signal_type", sa.String(64), nullable=True))
        batch.add_column(sa.Column("engineering_unit", sa.String(64), nullable=True))
        batch.add_column(sa.Column("is_critical", sa.Boolean(), nullable=False, server_default=sa.false()))
        batch.add_column(sa.Column("metadata", sa.JSON(), nullable=False, server_default=sa.text("'{}'")))
        batch.add_column(sa.Column("created_by", sa.String(36), sa.ForeignKey("users.id", name="fk_io_points_created_by", ondelete="SET NULL"), nullable=True))
        batch.add_column(sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))

    op.create_table(
        "refresh_tokens",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("replaced_by_id", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("token_hash"),
    )
    op.create_index("ix_refresh_tokens_user_id", "refresh_tokens", ["user_id"])
    op.create_index("ix_refresh_tokens_token_hash", "refresh_tokens", ["token_hash"])

    op.create_table(
        "invitations",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organisation_id", sa.String(36), sa.ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("role", sa.String(32), nullable=False, server_default="viewer"),
        sa.Column("invited_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("token", sa.String(64), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="pending"),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("token"),
    )
    op.create_index("ix_invitations_organisation_id", "invitations", ["organisation_id"])
    op.create_index("ix_invitations_email", "invitations", ["email"])

    op.create_table(
        "audit_records",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organisation_id", sa.String(36), sa.ForeignKey("organisations.id", ondelete="SET NULL"), nullable=True),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("actor_type", sa.String(32), nullable=False, server_default="user"),
        sa.Column("action", sa.String(64), nullable=False),
        sa.Column("resource_type", sa.String(128), nullable=False),
        sa.Column("resource_id", sa.String(36), nullable=True),
        sa.Column("details", sa.JSON(), nullable=False, server_default=sa.text("'{}'")),
        sa.Column("ip_address", sa.String(64), nullable=True),
        sa.Column("user_agent", sa.String(512), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_audit_records_organisation_id", "audit_records", ["organisation_id"])
    op.create_index("ix_audit_records_user_id", "audit_records", ["user_id"])
    op.create_index("ix_audit_records_org_created", "audit_records", ["organisation_id", "created_at"])

    if _is_postgres():
        op.execute(sa.text(_RLS_SQL))


def downgrade() -> None:
    if _is_postgres():
        for table in _RLS_TABLES:
            op.execute(sa.text(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY"))
        for policy, table in [
            ("organisations_member_policy", "organisations"),
            ("users_shared_org_policy", "users"),
            ("memberships_tenant_policy", "memberships"),
            ("projects_tenant_policy", "projects"),
            ("io_points_tenant_policy", "io_points"),
            ("refresh_tokens_owner_policy", "refresh_tokens"),
            ("invitations_tenant_policy", "invitations"),
            ("audit_records_tenant_policy", "audit_records"),
        ]:
            op.execute(sa.text(f"DROP POLICY IF EXISTS {policy} ON {table}"))
    op.drop_table("audit_records")
    op.drop_table("invitations")
    op.drop_table("refresh_tokens")
    # Batch mode again: dropping FK-bearing columns is unsupported by
    # plain ALTER on SQLite.
    with op.batch_alter_table("io_points") as batch:
        for col in ["deleted_at", "created_by", "metadata", "is_critical", "engineering_unit",
                    "signal_type", "system_id", "equipment_id", "controller_id", "tag"]:
            batch.drop_column(col)
    with op.batch_alter_table("projects") as batch:
        for col in ["deleted_at", "created_by", "target_completion_at", "started_at",
                    "site_address", "client_name", "code"]:
            batch.drop_column(col)
    with op.batch_alter_table("organisations") as batch:
        for col in ["deleted_at", "created_by", "data_retention_days",
                    "ai_consent_external_providers", "entitlements"]:
            batch.drop_column(col)
    with op.batch_alter_table("memberships") as batch:
        for col in ["deleted_at", "accepted_at", "invited_at", "invited_by"]:
            batch.drop_column(col)
    for col in ["deleted_at", "last_login_at", "status"]:
        op.drop_column("users", col)
