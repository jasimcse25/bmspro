"""Phase 6: subscriptions/billing, deployment configs, Edge Connector foundations.

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-09

New tables (see DATABASE_SCHEMA §§13, 15.7):

- `subscription_plans`: seeded plan catalogue (trial/starter/
  professional/enterprise with documented limits — seats, projects,
  IO points, AI calls/month). GLOBAL reference data: no
  `organisation_id`, no RLS (the API exposes it read-only to any
  authenticated member; it contains no tenant data). Seeded here with
  the limits from `app/models/billing.py::PLAN_LIMITS`.
- `subscriptions`: per-organisation subscription record (Phase 0 §13.1
  called it `subscription_records`; the implemented table is
  `subscriptions`, matching API §29). At most one live record per org
  (partial unique index on `organisation_id` WHERE status IN
  ('trialing','active','past_due')). No card data anywhere.
- `deployment_configs`: one active config per organisation (partial
  unique index WHERE deleted_at IS NULL). References BY NAME ONLY —
  never secrets/values (enforced in the API, see
  `app/api/v1/deployment.py::_validate_ref`).
- `edge_connectors`: registration records for the FUTURE Edge
  Connector (scaffolding only — no connector exists, no live network
  code). `outbound_only` / `read_only` default TRUE.
- `edge_connector_commands`: queued commands for a connector,
  allowlist-checked at request time, stored `pending`. Nothing
  executes them in Phase 6.

Postgres only: RLS enabled + one policy per organisation-scoped
table, same pattern as 0002–0007 (app.current_organisation_id,
fail-closed when unset). `subscription_plans` is the documented
exception (global catalogue, no tenant rows). FORCE ROW LEVEL SECURITY is deliberately NOT enabled — see the Phase 6 decision in
IMPLEMENTATION_STATUS.md / TENANT_SECURITY_DESIGN §4.2: the app
connects as the table owner in the current deployment model, and
enabling `FORCE ROW LEVEL SECURITY` for the owner would break bootstrap flows
(registration inserts an organisation before any tenant context
exists) unless a separate application role is introduced. That split
is future work, recorded explicitly, not silently skipped.

No Boolean column in this migration uses a text "0"/"1" server
default — the Phase 4 0004 bug (SQLite tolerates 0 for booleans,
Postgres does not) is not repeated: booleans use sa.true()/sa.false()
or a Python-side default only.
"""
import uuid

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None

_RLS_TABLES = ["subscriptions", "deployment_configs", "edge_connectors",
               "edge_connector_commands"]

_RLS_SQL = """
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE deployment_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE edge_connectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE edge_connector_commands ENABLE ROW LEVEL SECURITY;

CREATE POLICY subscriptions_tenant_policy ON subscriptions
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY deployment_configs_tenant_policy ON deployment_configs
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY edge_connectors_tenant_policy ON edge_connectors
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY edge_connector_commands_tenant_policy ON edge_connector_commands
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);
"""

# Seeded catalogue — identical to app/models/billing.py::PLAN_LIMITS.
_PLANS = [
    {"key": "trial", "name": "Trial", "description": "14-day trial for evaluation.",
     "seats": 3, "max_projects": 5, "max_io_points": 500, "ai_calls_per_month": 100},
    {"key": "starter", "name": "Starter", "description": "Small teams getting started.",
     "seats": 5, "max_projects": 5, "max_io_points": 1000, "ai_calls_per_month": 500},
    {"key": "professional", "name": "Professional",
     "description": "Production BMS engineering teams.",
     "seats": 25, "max_projects": 25, "max_io_points": 10000, "ai_calls_per_month": 5000},
    {"key": "enterprise", "name": "Enterprise",
     "description": "Large / Enterprise Private Cloud deployments.",
     "seats": 100, "max_projects": 100, "max_io_points": 100000, "ai_calls_per_month": 50000},
]


def _is_postgres() -> bool:
    return op.get_bind().dialect.name == "postgresql"


def _tenant_cols(with_deleted_at: bool = False):
    cols = [
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organisation_id", sa.String(36), sa.ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
    ]
    if with_deleted_at:
        cols.append(sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
    return cols


def upgrade() -> None:
    op.create_table(
        "subscription_plans",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("key", sa.String(32), nullable=False),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("seats", sa.Integer(), nullable=False),
        sa.Column("max_projects", sa.Integer(), nullable=False),
        sa.Column("max_io_points", sa.Integer(), nullable=False),
        sa.Column("ai_calls_per_month", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("seats > 0", name="ck_plan_seats"),
        sa.CheckConstraint("max_projects > 0", name="ck_plan_projects"),
        sa.CheckConstraint("max_io_points > 0", name="ck_plan_io_points"),
        sa.CheckConstraint("ai_calls_per_month >= 0", name="ck_plan_ai_calls"),
    )
    op.create_index("ix_subscription_plans_key", "subscription_plans", ["key"], unique=True)

    plans_table = sa.table(
        "subscription_plans",
        sa.column("id", sa.String(36)),
        sa.column("key", sa.String(32)),
        sa.column("name", sa.String(128)),
        sa.column("description", sa.Text()),
        sa.column("seats", sa.Integer()),
        sa.column("max_projects", sa.Integer()),
        sa.column("max_io_points", sa.Integer()),
        sa.column("ai_calls_per_month", sa.Integer()),
        sa.column("is_active", sa.Boolean()),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )
    import datetime

    now = datetime.datetime.now(datetime.timezone.utc)
    op.bulk_insert(plans_table, [
        {**plan, "id": str(uuid.uuid4()), "is_active": True,
         "created_at": now, "updated_at": now}
        for plan in _PLANS
    ])

    op.create_table(
        "subscriptions",
        *_tenant_cols(),
        sa.Column("plan_key", sa.String(32), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="trialing"),
        sa.Column("seats", sa.Integer(), nullable=True),
        sa.Column("current_period_start", sa.DateTime(timezone=True), nullable=True),
        sa.Column("current_period_end", sa.DateTime(timezone=True), nullable=True),
        sa.Column("trial_ends_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("external_subscription_id", sa.Text(), nullable=True),
        sa.Column("external_customer_id", sa.Text(), nullable=True),
        sa.Column("billing_provider", sa.String(32), nullable=False, server_default="stub"),
        sa.Column("subscription_metadata", sa.JSON(), nullable=False, server_default="{}"),
        sa.CheckConstraint("seats IS NULL OR seats > 0", name="ck_sub_seats"),
        sa.CheckConstraint(
            "status IN ('trialing','active','past_due','cancelled','expired')",
            name="ck_sub_status"),
        sa.CheckConstraint(
            "plan_key IN ('trial','starter','professional','enterprise')",
            name="ck_sub_plan"),
    )
    op.create_index("ix_subscriptions_organisation_id", "subscriptions", ["organisation_id"])
    op.create_index("ix_subscriptions_status", "subscriptions", ["status"])
    op.create_index("uq_subscriptions_one_live_per_org", "subscriptions", ["organisation_id"],
                    unique=True,
                    postgresql_where=sa.text("status IN ('trialing','active','past_due')"),
                    sqlite_where=sa.text("status IN ('trialing','active','past_due')"))

    op.create_table(
        "deployment_configs",
        *_tenant_cols(with_deleted_at=True),
        sa.Column("edition", sa.String(32), nullable=False, server_default="saas"),
        sa.Column("database_ref", sa.String(128), nullable=True),
        sa.Column("storage_bucket_ref", sa.String(128), nullable=True),
        sa.Column("redis_ref", sa.String(128), nullable=True),
        sa.Column("ai_credentials_ref", sa.String(128), nullable=True),
        sa.Column("backup_schedule_cron", sa.String(64), nullable=True),
        sa.Column("backup_retention_days", sa.Integer(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.CheckConstraint("edition IN ('saas','enterprise')", name="ck_deploy_edition"),
        sa.CheckConstraint(
            "backup_retention_days IS NULL OR (backup_retention_days >= 1 AND backup_retention_days <= 3650)",
            name="ck_deploy_retention"),
    )
    op.create_index("ix_deployment_configs_organisation_id", "deployment_configs", ["organisation_id"])
    op.create_index("uq_deployment_config_one_active_per_org", "deployment_configs",
                    ["organisation_id"], unique=True,
                    postgresql_where=sa.text("deleted_at IS NULL"),
                    sqlite_where=sa.text("deleted_at IS NULL"))

    op.create_table(
        "edge_connectors",
        *_tenant_cols(with_deleted_at=True),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="registered"),
        sa.Column("outbound_only", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("read_only", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("allowlist", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_health", sa.JSON(), nullable=True),
        sa.Column("registered_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.CheckConstraint(
            "status IN ('registered','active','offline','revoked')", name="ck_edge_status"),
    )
    op.create_index("ix_edge_connectors_organisation_id", "edge_connectors", ["organisation_id"])

    op.create_table(
        "edge_connector_commands",
        *_tenant_cols(),
        sa.Column("connector_id", sa.String(36), sa.ForeignKey("edge_connectors.id", ondelete="CASCADE"), nullable=False),
        sa.Column("command", sa.String(128), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("status", sa.String(32), nullable=False, server_default="pending"),
        sa.Column("requested_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.CheckConstraint(
            "status IN ('pending','acknowledged','rejected','completed')", name="ck_edge_cmd_status"),
    )
    op.create_index("ix_edge_connector_commands_organisation_id", "edge_connector_commands",
                    ["organisation_id"])
    op.create_index("ix_edge_connector_commands_connector_id", "edge_connector_commands",
                    ["connector_id"])

    if _is_postgres():
        op.execute(sa.text(_RLS_SQL))


def downgrade() -> None:
    if _is_postgres():
        for table in _RLS_TABLES:
            op.execute(sa.text(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY"))
        for policy, table in [
            ("subscriptions_tenant_policy", "subscriptions"),
            ("deployment_configs_tenant_policy", "deployment_configs"),
            ("edge_connectors_tenant_policy", "edge_connectors"),
            ("edge_connector_commands_tenant_policy", "edge_connector_commands"),
        ]:
            op.execute(sa.text(f"DROP POLICY IF EXISTS {policy} ON {table}"))
    op.drop_table("edge_connector_commands")
    op.drop_table("edge_connectors")
    op.drop_table("deployment_configs")
    op.drop_table("subscriptions")
    op.drop_table("subscription_plans")
