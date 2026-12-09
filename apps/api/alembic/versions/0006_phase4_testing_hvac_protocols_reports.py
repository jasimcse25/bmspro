"""Phase 4: test cases/executions, HVAC profiles, BACnet/Modbus
mappings, reports.

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-09

New tables (see DATABASE_SCHEMA §§8, 9.1–9.3, 11.3), all UUID string
PKs, `organisation_id` + `project_id` indexes, soft-delete except
`test_executions` (immutable history, no soft-delete) and the link
tables (composite PKs, no `organisation_id` — scoped via the parent
`test_cases`, as with `hlc_io_points`):

- `test_cases` (+ `test_case_requirements`, `test_case_io_points`
  link tables): one table for FAT/SFAT/SAT, discriminated by
  `test_type`. Partial unique index (project_id, test_type,
  reference) where not soft-deleted.
- `test_executions`: scoped transitively via `test_cases` (§1.3).
  Carries `step_results` JSON, `witnessed_by`/`witnessed_at`,
  `approved_by`/`approved_at` (sign-off, API §19.2). No soft-delete.
- `hvac_profiles`: `profile_type` schedule/setpoint/operating_mode/
  other; `settings` JSON.
- `bacnet_mappings` / `modbus_mappings`: offline mappings. Partial
  unique indexes on the protocol keys where all key columns are NOT
  NULL and the row is not soft-deleted.
- `reports`: `report_type` project_summary/io_list/test_summary;
  `status` pending/processing/completed/failed. `project_id` nullable
  (organisation-level reports).

Postgres only: RLS enabled + one policy per new table, same pattern
as 0002–0005 (app.current_organisation_id, fail-closed when unset).
`test_executions` and the `test_case_*` link tables are scoped
transitively via joins to `test_cases`. FORCE ROW LEVEL SECURITY is deliberately NOT enabled (same reason as 0002–0005; Phase 6 item).

SQLite (local dev/tests fallback) skips the Postgres-only RLS block;
the migration still applies cleanly there. Verified against SQLite
only — Postgres/RLS execution, Docker Compose and CI were NOT
verified locally (no Postgres/Docker in this VM).
"""
import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None

_RLS_TABLES = ["test_cases", "test_executions", "test_case_requirements",
               "test_case_io_points", "hvac_profiles", "bacnet_mappings",
               "modbus_mappings", "reports"]

_RLS_SQL = """
ALTER TABLE test_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE test_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE test_case_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE test_case_io_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE hvac_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE bacnet_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE modbus_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY test_cases_tenant_policy ON test_cases
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

-- Executions and link rows are scoped transitively via their parent test case.
CREATE POLICY test_executions_tenant_policy ON test_executions
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM test_cases t
    WHERE t.id = test_executions.test_case_id
      AND t.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM test_cases t
    WHERE t.id = test_executions.test_case_id
      AND t.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
);

CREATE POLICY test_case_requirements_tenant_policy ON test_case_requirements
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM test_cases t
    WHERE t.id = test_case_requirements.test_case_id
      AND t.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM test_cases t
    WHERE t.id = test_case_requirements.test_case_id
      AND t.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
);

CREATE POLICY test_case_io_points_tenant_policy ON test_case_io_points
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM test_cases t
    WHERE t.id = test_case_io_points.test_case_id
      AND t.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM test_cases t
    WHERE t.id = test_case_io_points.test_case_id
      AND t.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
);

CREATE POLICY hvac_profiles_tenant_policy ON hvac_profiles
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY bacnet_mappings_tenant_policy ON bacnet_mappings
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY modbus_mappings_tenant_policy ON modbus_mappings
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY reports_tenant_policy ON reports
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);
"""


def _is_postgres() -> bool:
    return op.get_bind().dialect.name == "postgresql"


def _tenant_cols(with_deleted_at: bool = True):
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
        "test_cases",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("test_type", sa.String(16), nullable=False),
        sa.Column("reference", sa.String(64), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("preconditions", sa.Text(), nullable=True),
        sa.Column("steps", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("expected_result", sa.Text(), nullable=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="draft"),
        sa.CheckConstraint("test_type IN ('fat','sfat','sat')", name="ck_test_cases_type"),
        sa.CheckConstraint(
            "status IN ('draft','ready','deprecated')", name="ck_test_cases_status"),
    )
    op.create_index("ix_test_cases_organisation_id", "test_cases", ["organisation_id"])
    op.create_index("ix_test_cases_project_id", "test_cases", ["project_id"])
    op.create_index("ix_test_cases_project_type", "test_cases", ["project_id", "test_type"])
    op.create_index("uq_test_cases_project_type_reference", "test_cases",
                    ["project_id", "test_type", "reference"],
                    unique=True, postgresql_where=sa.text("deleted_at IS NULL"),
                    sqlite_where=sa.text("deleted_at IS NULL"))

    op.create_table(
        "test_executions",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("test_case_id", sa.String(36), sa.ForeignKey("test_cases.id", ondelete="CASCADE"), nullable=False),
        sa.Column("executed_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="not_run"),
        sa.Column("result_notes", sa.Text(), nullable=True),
        sa.Column("step_results", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("evidence_storage_key", sa.Text(), nullable=True),
        sa.Column("executed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("witnessed_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("witnessed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("approved_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.CheckConstraint(
            "status IN ('not_run','in_progress','passed','failed','blocked','skipped')",
            name="ck_test_executions_status"),
    )
    op.create_index("ix_test_executions_test_case_id", "test_executions", ["test_case_id"])
    op.create_index("ix_test_executions_case_status", "test_executions", ["test_case_id", "status"])

    op.create_table(
        "test_case_requirements",
        sa.Column("test_case_id", sa.String(36), sa.ForeignKey("test_cases.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("requirement_id", sa.String(36), sa.ForeignKey("requirements.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_test_case_requirements_requirement_id", "test_case_requirements",
                    ["requirement_id"])

    op.create_table(
        "test_case_io_points",
        sa.Column("test_case_id", sa.String(36), sa.ForeignKey("test_cases.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("io_point_id", sa.String(36), sa.ForeignKey("io_points.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_test_case_io_points_io_point_id", "test_case_io_points", ["io_point_id"])

    op.create_table(
        "hvac_profiles",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("system_id", sa.String(36), sa.ForeignKey("systems.id", ondelete="SET NULL"), nullable=True),
        sa.Column("equipment_id", sa.String(36), sa.ForeignKey("equipment.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("profile_type", sa.String(32), nullable=False),
        sa.Column("settings", sa.JSON(), nullable=False, server_default="{}"),
        sa.CheckConstraint(
            "profile_type IN ('schedule','setpoint','operating_mode','other')",
            name="ck_hvac_profiles_type"),
    )
    op.create_index("ix_hvac_profiles_organisation_id", "hvac_profiles", ["organisation_id"])
    op.create_index("ix_hvac_profiles_project_id", "hvac_profiles", ["project_id"])
    op.create_index("ix_hvac_profiles_system_id", "hvac_profiles", ["system_id"])
    op.create_index("ix_hvac_profiles_equipment_id", "hvac_profiles", ["equipment_id"])

    op.create_table(
        "bacnet_mappings",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("io_point_id", sa.String(36), sa.ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True),
        sa.Column("device_instance", sa.Integer(), nullable=True),
        sa.Column("object_type", sa.String(32), nullable=True),
        sa.Column("object_instance", sa.Integer(), nullable=True),
        sa.Column("object_name", sa.Text(), nullable=True),
        sa.Column("source_file_storage_key", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "device_instance IS NULL OR device_instance >= 0",
            name="ck_bacnet_device_instance"),
        sa.CheckConstraint(
            "object_instance IS NULL OR object_instance >= 0",
            name="ck_bacnet_object_instance"),
    )
    op.create_index("ix_bacnet_mappings_organisation_id", "bacnet_mappings", ["organisation_id"])
    op.create_index("ix_bacnet_mappings_project_id", "bacnet_mappings", ["project_id"])
    op.create_index("ix_bacnet_mappings_io_point_id", "bacnet_mappings", ["io_point_id"])
    op.create_index("uq_bacnet_project_device_object", "bacnet_mappings",
                    ["project_id", "device_instance", "object_type", "object_instance"],
                    unique=True,
                    postgresql_where=sa.text("deleted_at IS NULL AND device_instance IS NOT NULL "
                                             "AND object_type IS NOT NULL AND object_instance IS NOT NULL"),
                    sqlite_where=sa.text("deleted_at IS NULL AND device_instance IS NOT NULL "
                                         "AND object_type IS NOT NULL AND object_instance IS NOT NULL"))

    op.create_table(
        "modbus_mappings",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("io_point_id", sa.String(36), sa.ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True),
        sa.Column("device_address", sa.Integer(), nullable=True),
        sa.Column("register_type", sa.String(32), nullable=True),
        sa.Column("register_address", sa.Integer(), nullable=True),
        sa.Column("data_type", sa.String(32), nullable=True),
        sa.Column("source_file_storage_key", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "device_address IS NULL OR (device_address >= 0 AND device_address <= 247)",
            name="ck_modbus_device_address"),
        sa.CheckConstraint(
            "register_type IS NULL OR register_type IN "
            "('coil','discrete_input','holding_register','input_register')",
            name="ck_modbus_register_type"),
        sa.CheckConstraint(
            "register_address IS NULL OR register_address >= 0",
            name="ck_modbus_register_address"),
    )
    op.create_index("ix_modbus_mappings_organisation_id", "modbus_mappings", ["organisation_id"])
    op.create_index("ix_modbus_mappings_project_id", "modbus_mappings", ["project_id"])
    op.create_index("ix_modbus_mappings_io_point_id", "modbus_mappings", ["io_point_id"])
    op.create_index("uq_modbus_project_device_register", "modbus_mappings",
                    ["project_id", "device_address", "register_type", "register_address"],
                    unique=True,
                    postgresql_where=sa.text("deleted_at IS NULL AND device_address IS NOT NULL "
                                             "AND register_type IS NOT NULL AND register_address IS NOT NULL"),
                    sqlite_where=sa.text("deleted_at IS NULL AND device_address IS NOT NULL "
                                         "AND register_type IS NOT NULL AND register_address IS NOT NULL"))

    op.create_table(
        "reports",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("report_type", sa.String(32), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="pending"),
        sa.Column("storage_key", sa.Text(), nullable=True),
        sa.Column("parameters", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("generated_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("generated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "report_type IN ('project_summary','io_list','test_summary')",
            name="ck_reports_type"),
        sa.CheckConstraint(
            "status IN ('pending','processing','completed','failed')",
            name="ck_reports_status"),
    )
    op.create_index("ix_reports_organisation_id", "reports", ["organisation_id"])
    op.create_index("ix_reports_project_id", "reports", ["project_id"])
    op.create_index("ix_reports_org_type", "reports", ["organisation_id", "report_type"])

    if _is_postgres():
        op.execute(sa.text(_RLS_SQL))


def downgrade() -> None:
    if _is_postgres():
        for table in _RLS_TABLES:
            op.execute(sa.text(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY"))
        for policy, table in [
            ("test_cases_tenant_policy", "test_cases"),
            ("test_executions_tenant_policy", "test_executions"),
            ("test_case_requirements_tenant_policy", "test_case_requirements"),
            ("test_case_io_points_tenant_policy", "test_case_io_points"),
            ("hvac_profiles_tenant_policy", "hvac_profiles"),
            ("bacnet_mappings_tenant_policy", "bacnet_mappings"),
            ("modbus_mappings_tenant_policy", "modbus_mappings"),
            ("reports_tenant_policy", "reports"),
        ]:
            op.execute(sa.text(f"DROP POLICY IF EXISTS {policy} ON {table}"))
    op.drop_table("reports")
    op.drop_table("modbus_mappings")
    op.drop_table("bacnet_mappings")
    op.drop_table("hvac_profiles")
    op.drop_table("test_case_io_points")
    op.drop_table("test_case_requirements")
    op.drop_table("test_executions")
    op.drop_table("test_cases")
