"""Phase 3: requirements, control_sequences, hlc_records (+ link table),
ai_sessions, ai_usage_records.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-09

Changes (see DATABASE_SCHEMA §§7, 12):
- New tables: requirements, control_sequences, hlc_records,
  hlc_io_points, ai_sessions, ai_usage_records (UUID string PKs,
  `organisation_id` + `project_id` indexes, soft-delete except
  ai_sessions / ai_usage_records — usage/cost audit must survive).
- Partial unique indexes (deleted_at IS NULL): requirements
  (project_id, reference), control_sequences (project_id, reference,
  version), hlc_records (project_id, reference).
- Phase 3 additions to the Phase 0 ai_sessions definition, recorded in
  DATABASE_SCHEMA §12.1: `result_json`, `fallback_used`,
  `prompt_template_version` (see the schema doc for the reasons).
- Postgres only: RLS enabled + one policy per new table, same pattern
  as 0002/0003 (app.current_organisation_id, fail-closed when unset).
  `hlc_io_points` is scoped transitively via its parent hlc_records.
  FORCE ROW LEVEL SECURITY is deliberately NOT enabled (same reason as
  0002/0003; Phase 6 item).

SQLite (local dev/tests fallback) skips the Postgres-only RLS block;
the migration still applies cleanly there. Verified against SQLite
only — Postgres/RLS execution, Docker Compose and CI were NOT verified
locally (no Postgres/Docker in this VM).

CORRECTION 2026-12-09 (post-publication, pre-production): the four
Boolean server defaults were originally `sa.text("0")`, which SQLite
tolerates but PostgreSQL rejects (DatatypeMismatch: boolean column
with integer default). Changed to `sa.text("false")` and verified
against real PostgreSQL 16 (alembic 0001→0006). No production database
exists yet, so no live database is affected by this edit.
"""
import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None

_RLS_TABLES = ["requirements", "control_sequences", "hlc_records", "hlc_io_points",
               "ai_sessions", "ai_usage_records"]

_RLS_SQL = """
ALTER TABLE requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE control_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE hlc_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE hlc_io_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY requirements_tenant_policy ON requirements
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY control_sequences_tenant_policy ON control_sequences
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY hlc_records_tenant_policy ON hlc_records
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

-- Link rows are scoped transitively via their parent HLC record.
CREATE POLICY hlc_io_points_tenant_policy ON hlc_io_points
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM hlc_records h
    WHERE h.id = hlc_io_points.hlc_record_id
      AND h.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM hlc_records h
    WHERE h.id = hlc_io_points.hlc_record_id
      AND h.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
);

CREATE POLICY ai_sessions_tenant_policy ON ai_sessions
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY ai_usage_records_tenant_policy ON ai_usage_records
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
        "ai_sessions",
        *_tenant_cols(with_deleted_at=False),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=True),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("task_type", sa.String(64), nullable=False),
        sa.Column("provider", sa.String(64), nullable=True),
        sa.Column("model", sa.String(128), nullable=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="running"),
        sa.Column("input_summary", sa.Text(), nullable=True),
        sa.Column("output_summary", sa.Text(), nullable=True),
        sa.Column("result_json", sa.JSON(), nullable=True),
        sa.Column("document_id", sa.String(36), sa.ForeignKey("documents.id", ondelete="SET NULL"), nullable=True),
        sa.Column("authorised_to_send_externally", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("fallback_used", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("prompt_template_version", sa.String(64), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('running','completed','failed','cancelled')",
            name="ck_ai_sessions_status",
        ),
    )
    op.create_index("ix_ai_sessions_organisation_id", "ai_sessions", ["organisation_id"])
    op.create_index("ix_ai_sessions_project_id", "ai_sessions", ["project_id"])
    op.create_index("ix_ai_sessions_user_id", "ai_sessions", ["user_id"])
    op.create_index("ix_ai_sessions_org_created", "ai_sessions", ["organisation_id", "created_at"])

    op.create_table(
        "ai_usage_records",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organisation_id", sa.String(36), sa.ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ai_session_id", sa.String(36), sa.ForeignKey("ai_sessions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("provider", sa.String(64), nullable=False),
        sa.Column("model", sa.String(128), nullable=False),
        sa.Column("prompt_tokens", sa.Integer(), nullable=True),
        sa.Column("completion_tokens", sa.Integer(), nullable=True),
        sa.Column("total_tokens", sa.Integer(), nullable=True),
        sa.Column("cost_estimate", sa.Numeric(19, 6), nullable=True),
        sa.Column("currency", sa.String(3), nullable=True),
        sa.Column("latency_ms", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.CheckConstraint(
            "status IN ('success','failed','fallback','cancelled')",
            name="ck_ai_usage_status",
        ),
        sa.CheckConstraint(
            "prompt_tokens IS NULL OR prompt_tokens >= 0",
            name="ck_ai_usage_prompt_tokens",
        ),
        sa.CheckConstraint(
            "completion_tokens IS NULL OR completion_tokens >= 0",
            name="ck_ai_usage_completion_tokens",
        ),
    )
    op.create_index("ix_ai_usage_records_organisation_id", "ai_usage_records", ["organisation_id"])
    op.create_index("ix_ai_usage_records_ai_session_id", "ai_usage_records", ["ai_session_id"])
    op.create_index("ix_ai_usage_org_created", "ai_usage_records", ["organisation_id", "created_at"])

    op.create_table(
        "requirements",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source_document_id", sa.String(36), sa.ForeignKey("documents.id", ondelete="SET NULL"), nullable=True),
        sa.Column("reference", sa.String(64), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("category", sa.String(64), nullable=True),
        sa.Column("priority", sa.String(32), nullable=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="draft"),
        sa.Column("ai_extracted", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("ai_session_id", sa.String(36), sa.ForeignKey("ai_sessions.id", ondelete="SET NULL"), nullable=True),
        sa.Column("verified_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "priority IS NULL OR priority IN ('critical','high','medium','low')",
            name="ck_requirements_priority",
        ),
        sa.CheckConstraint(
            "status IN ('draft','in_review','approved','implemented','verified','rejected')",
            name="ck_requirements_status",
        ),
    )
    op.create_index("ix_requirements_organisation_id", "requirements", ["organisation_id"])
    op.create_index("ix_requirements_project_id", "requirements", ["project_id"])
    op.create_index("ix_requirements_project_status", "requirements", ["project_id", "status"])
    op.create_index("ix_requirements_source_document_id", "requirements", ["source_document_id"])
    op.create_index("uq_requirements_project_reference", "requirements", ["project_id", "reference"],
                    unique=True, postgresql_where=sa.text("deleted_at IS NULL"),
                    sqlite_where=sa.text("deleted_at IS NULL"))

    op.create_table(
        "control_sequences",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("system_id", sa.String(36), sa.ForeignKey("systems.id", ondelete="SET NULL"), nullable=True),
        sa.Column("reference", sa.String(64), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("sequence_type", sa.String(16), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="draft"),
        sa.Column("source_document_id", sa.String(36), sa.ForeignKey("documents.id", ondelete="SET NULL"), nullable=True),
        sa.Column("ai_generated", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("ai_session_id", sa.String(36), sa.ForeignKey("ai_sessions.id", ondelete="SET NULL"), nullable=True),
        sa.Column("approved_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("sequence_type IN ('sds','soo')", name="ck_sequences_type"),
        sa.CheckConstraint("version >= 1", name="ck_sequences_version"),
        sa.CheckConstraint(
            "status IN ('draft','in_review','approved','superseded','archived')",
            name="ck_sequences_status",
        ),
    )
    op.create_index("ix_control_sequences_organisation_id", "control_sequences", ["organisation_id"])
    op.create_index("ix_control_sequences_project_id", "control_sequences", ["project_id"])
    op.create_index("ix_control_sequences_project_ref", "control_sequences",
                    ["project_id", "reference", "version"])
    op.create_index("uq_sequences_project_reference_version", "control_sequences",
                    ["project_id", "reference", "version"],
                    unique=True, postgresql_where=sa.text("deleted_at IS NULL"),
                    sqlite_where=sa.text("deleted_at IS NULL"))

    op.create_table(
        "hlc_records",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("control_sequence_id", sa.String(36), sa.ForeignKey("control_sequences.id", ondelete="SET NULL"), nullable=True),
        sa.Column("reference", sa.String(64), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("check_type", sa.String(64), nullable=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="open"),
        sa.Column("result", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "status IN ('open','in_progress','resolved','verified','closed','rejected')",
            name="ck_hlc_status",
        ),
    )
    op.create_index("ix_hlc_records_organisation_id", "hlc_records", ["organisation_id"])
    op.create_index("ix_hlc_records_project_id", "hlc_records", ["project_id"])
    op.create_index("ix_hlc_records_control_sequence_id", "hlc_records", ["control_sequence_id"])
    op.create_index("uq_hlc_project_reference", "hlc_records", ["project_id", "reference"],
                    unique=True, postgresql_where=sa.text("deleted_at IS NULL"),
                    sqlite_where=sa.text("deleted_at IS NULL"))

    op.create_table(
        "hlc_io_points",
        sa.Column("hlc_record_id", sa.String(36), sa.ForeignKey("hlc_records.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("io_point_id", sa.String(36), sa.ForeignKey("io_points.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_hlc_io_points_io_point_id", "hlc_io_points", ["io_point_id"])

    if _is_postgres():
        op.execute(sa.text(_RLS_SQL))


def downgrade() -> None:
    if _is_postgres():
        for table in _RLS_TABLES:
            op.execute(sa.text(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY"))
        for policy, table in [
            ("requirements_tenant_policy", "requirements"),
            ("control_sequences_tenant_policy", "control_sequences"),
            ("hlc_records_tenant_policy", "hlc_records"),
            ("hlc_io_points_tenant_policy", "hlc_io_points"),
            ("ai_sessions_tenant_policy", "ai_sessions"),
            ("ai_usage_records_tenant_policy", "ai_usage_records"),
        ]:
            op.execute(sa.text(f"DROP POLICY IF EXISTS {policy} ON {table}"))
    op.drop_table("hlc_io_points")
    op.drop_table("hlc_records")
    op.drop_table("control_sequences")
    op.drop_table("requirements")
    op.drop_table("ai_usage_records")
    op.drop_table("ai_sessions")
