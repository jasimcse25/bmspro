"""Phase 5: Siemens/Desigo workspaces, graphics, alarms, trends,
QA/QC (incl. comments), handover.

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-09

New tables (see DATABASE_SCHEMA §§9.4–9.5, 10, 11), all UUID string
PKs, `organisation_id` + `project_id` indexes, soft-delete except
`trend_series` (raw samples, no soft-delete) and the link tables:

- `siemens_items` / `desigo_items`: offline workspace items
  (DATABASE_SCHEMA §§9.4–9.5). No native Siemens ABT Site / Desigo
  CC integration — these tables organise imported/manual project
  data only.
- `graphics`: graphic definitions (`definition` JSON:
  `{elements: [{element_id, label, x, y, io_point_id?}]}`); no
  rendering engine — the definition + bindings IS the deliverable.
- `alarms`: definitions + state; history is derived from
  `audit_records` (API §24), not a separate history table.
- `trends` / `trend_series`: trend definitions + raw samples.
  `trend_series` is scoped transitively via `trends` (§1.3) and
  carries a UNIQUE (trend_id, sampled_at) index so ingest can
  upsert duplicates (API §25).
- `qa_qc_issues`: issues with the open → in_progress → resolved →
  verified → closed lifecycle (plus `rejected` from open /
  in_progress). Partial unique index (project_id, reference)
  where not soft-deleted.
- `qa_qc_comments`: Phase 5 addition (not in the Phase 0 schema —
  recorded in DATABASE_SCHEMA §11.1): one row per comment on an
  issue, scoped transitively via the issue, FK CASCADE.
- `handover_packages` (+ `handover_documents` link table): packages
  with a JSON checklist and linked documents; sign-off is an API
  action, not a column-only change.

Postgres only: RLS enabled + one policy per new table, same pattern
as 0002–0006 (app.current_organisation_id, fail-closed when unset).
`trend_series` is scoped transitively via a join to `trends`,
`qa_qc_comments` via a join to `qa_qc_issues`, and
`handover_documents` via a join to `handover_packages`. FORCE ROW LEVEL SECURITY is deliberately NOT enabled (same reason as 0002–0006; Phase 6 item).

SQLite (local dev/tests fallback) skips the Postgres-only RLS block;
the migration still applies cleanly there. No Boolean column in
this migration uses a zero/one text server default — the Phase 4
0004 bug (SQLite tolerates 0 for booleans, Postgres does not) is
not repeated here; this migration has no Boolean columns at all.
"""
import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

_RLS_TABLES = ["siemens_items", "desigo_items", "graphics", "alarms",
               "trends", "trend_series", "qa_qc_issues", "qa_qc_comments",
               "handover_packages", "handover_documents"]

_RLS_SQL = """
ALTER TABLE siemens_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE desigo_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE graphics ENABLE ROW LEVEL SECURITY;
ALTER TABLE alarms ENABLE ROW LEVEL SECURITY;
ALTER TABLE trends ENABLE ROW LEVEL SECURITY;
ALTER TABLE trend_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE qa_qc_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE qa_qc_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE handover_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE handover_documents ENABLE ROW LEVEL SECURITY;

CREATE POLICY siemens_items_tenant_policy ON siemens_items
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY desigo_items_tenant_policy ON desigo_items
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY graphics_tenant_policy ON graphics
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY alarms_tenant_policy ON alarms
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY trends_tenant_policy ON trends
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

-- Series rows are scoped transitively via their parent trend.
CREATE POLICY trend_series_tenant_policy ON trend_series
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM trends t
    WHERE t.id = trend_series.trend_id
      AND t.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM trends t
    WHERE t.id = trend_series.trend_id
      AND t.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
);

CREATE POLICY qa_qc_issues_tenant_policy ON qa_qc_issues
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

-- Comments are scoped transitively via their parent issue.
CREATE POLICY qa_qc_comments_tenant_policy ON qa_qc_comments
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM qa_qc_issues q
    WHERE q.id = qa_qc_comments.issue_id
      AND q.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM qa_qc_issues q
    WHERE q.id = qa_qc_comments.issue_id
      AND q.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
);

CREATE POLICY handover_packages_tenant_policy ON handover_packages
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

-- Link rows are scoped transitively via their parent package.
CREATE POLICY handover_documents_tenant_policy ON handover_documents
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM handover_packages h
    WHERE h.id = handover_documents.handover_package_id
      AND h.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM handover_packages h
    WHERE h.id = handover_documents.handover_package_id
      AND h.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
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


def _workspace_cols():
    return [
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("io_point_id", sa.String(36), sa.ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True),
        sa.Column("equipment_id", sa.String(36), sa.ForeignKey("equipment.id", ondelete="SET NULL"), nullable=True),
        sa.Column("reference", sa.String(64), nullable=False),
        sa.Column("title", sa.Text(), nullable=True),
        sa.Column("item_type", sa.String(32), nullable=True),
        sa.Column("source", sa.String(64), nullable=True),
        sa.Column("payload", sa.JSON(), nullable=False, server_default="{}"),
    ]


def upgrade() -> None:
    for table in ("siemens_items", "desigo_items"):
        op.create_table(
            table,
            *_tenant_cols(),
            *_workspace_cols(),
        )
        op.create_index(f"ix_{table}_organisation_id", table, ["organisation_id"])
        op.create_index(f"ix_{table}_project_id", table, ["project_id"])
        op.create_index(f"ix_{table}_io_point_id", table, ["io_point_id"])

    op.create_table(
        "graphics",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("system_id", sa.String(36), sa.ForeignKey("systems.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("graphic_type", sa.String(32), nullable=False),
        sa.Column("definition", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("status", sa.String(32), nullable=False, server_default="draft"),
        sa.CheckConstraint(
            "graphic_type IN ('floor_plan','system_schematic','dashboard','other')",
            name="ck_graphics_type"),
        sa.CheckConstraint(
            "status IN ('draft','in_review','approved','superseded','archived')",
            name="ck_graphics_status"),
    )
    op.create_index("ix_graphics_organisation_id", "graphics", ["organisation_id"])
    op.create_index("ix_graphics_project_id", "graphics", ["project_id"])
    op.create_index("ix_graphics_system_id", "graphics", ["system_id"])

    op.create_table(
        "alarms",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("io_point_id", sa.String(36), sa.ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True),
        sa.Column("equipment_id", sa.String(36), sa.ForeignKey("equipment.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("severity", sa.String(16), nullable=False, server_default="medium"),
        sa.Column("state", sa.String(16), nullable=False, server_default="active"),
        sa.Column("condition", sa.Text(), nullable=True),
        sa.Column("threshold_value", sa.Numeric(19, 4), nullable=True),
        sa.Column("acknowledged_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "severity IN ('critical','high','medium','low','info')", name="ck_alarms_severity"),
        sa.CheckConstraint(
            "state IN ('active','acknowledged','resolved','suppressed')", name="ck_alarms_state"),
    )
    op.create_index("ix_alarms_organisation_id", "alarms", ["organisation_id"])
    op.create_index("ix_alarms_project_id", "alarms", ["project_id"])
    op.create_index("ix_alarms_project_state", "alarms", ["project_id", "state"])
    op.create_index("ix_alarms_io_point_id", "alarms", ["io_point_id"])

    op.create_table(
        "trends",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("io_point_id", sa.String(36), sa.ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("interval_seconds", sa.Integer(), nullable=True),
        sa.Column("unit", sa.String(32), nullable=True),
        sa.Column("analysis_result", sa.JSON(), nullable=True),
        sa.CheckConstraint(
            "interval_seconds IS NULL OR interval_seconds > 0", name="ck_trends_interval"),
    )
    op.create_index("ix_trends_organisation_id", "trends", ["organisation_id"])
    op.create_index("ix_trends_project_id", "trends", ["project_id"])
    op.create_index("ix_trends_io_point_id", "trends", ["io_point_id"])

    op.create_table(
        "trend_series",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("trend_id", sa.String(36), sa.ForeignKey("trends.id", ondelete="CASCADE"), nullable=False),
        sa.Column("sampled_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("value", sa.Numeric(19, 4), nullable=True),
        sa.Column("quality", sa.String(16), nullable=True),
    )
    op.create_index("ix_trend_series_trend_time", "trend_series", ["trend_id", "sampled_at"])
    op.create_index("uq_trend_series_trend_sampled_at", "trend_series",
                    ["trend_id", "sampled_at"], unique=True)

    op.create_table(
        "qa_qc_issues",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("reference", sa.String(64), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("severity", sa.String(16), nullable=False, server_default="minor"),
        sa.Column("status", sa.String(32), nullable=False, server_default="open"),
        sa.Column("category", sa.String(64), nullable=True),
        sa.Column("related_io_point_id", sa.String(36), sa.ForeignKey("io_points.id", ondelete="SET NULL"), nullable=True),
        sa.Column("related_equipment_id", sa.String(36), sa.ForeignKey("equipment.id", ondelete="SET NULL"), nullable=True),
        sa.Column("related_test_case_id", sa.String(36), sa.ForeignKey("test_cases.id", ondelete="SET NULL"), nullable=True),
        sa.Column("assigned_to", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "severity IN ('critical','major','minor','observation')", name="ck_qa_qc_severity"),
        sa.CheckConstraint(
            "status IN ('open','in_progress','resolved','verified','closed','rejected')",
            name="ck_qa_qc_status"),
    )
    op.create_index("ix_qa_qc_issues_organisation_id", "qa_qc_issues", ["organisation_id"])
    op.create_index("ix_qa_qc_issues_project_id", "qa_qc_issues", ["project_id"])
    op.create_index("ix_qa_qc_issues_project_status", "qa_qc_issues", ["project_id", "status"])
    op.create_index("ix_qa_qc_issues_assigned_to", "qa_qc_issues", ["assigned_to"])
    op.create_index("uq_qa_qc_project_reference", "qa_qc_issues",
                    ["project_id", "reference"],
                    unique=True, postgresql_where=sa.text("deleted_at IS NULL"),
                    sqlite_where=sa.text("deleted_at IS NULL"))

    op.create_table(
        "qa_qc_comments",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("issue_id", sa.String(36), sa.ForeignKey("qa_qc_issues.id", ondelete="CASCADE"), nullable=False),
        sa.Column("author_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
    )
    op.create_index("ix_qa_qc_comments_issue_id", "qa_qc_comments", ["issue_id"])

    op.create_table(
        "handover_packages",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="draft"),
        sa.Column("checklist", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("signed_off_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("signed_off_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "status IN ('draft','in_review','ready','signed_off','rejected')",
            name="ck_handover_status"),
    )
    op.create_index("ix_handover_packages_organisation_id", "handover_packages", ["organisation_id"])
    op.create_index("ix_handover_packages_project_id", "handover_packages", ["project_id"])
    op.create_index("ix_handover_packages_project_status", "handover_packages", ["project_id", "status"])

    op.create_table(
        "handover_documents",
        sa.Column("handover_package_id", sa.String(36), sa.ForeignKey("handover_packages.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("document_id", sa.String(36), sa.ForeignKey("documents.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_handover_documents_document_id", "handover_documents", ["document_id"])

    if _is_postgres():
        op.execute(sa.text(_RLS_SQL))


def downgrade() -> None:
    if _is_postgres():
        for table in _RLS_TABLES:
            op.execute(sa.text(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY"))
        for policy, table in [
            ("siemens_items_tenant_policy", "siemens_items"),
            ("desigo_items_tenant_policy", "desigo_items"),
            ("graphics_tenant_policy", "graphics"),
            ("alarms_tenant_policy", "alarms"),
            ("trends_tenant_policy", "trends"),
            ("trend_series_tenant_policy", "trend_series"),
            ("qa_qc_issues_tenant_policy", "qa_qc_issues"),
            ("qa_qc_comments_tenant_policy", "qa_qc_comments"),
            ("handover_packages_tenant_policy", "handover_packages"),
            ("handover_documents_tenant_policy", "handover_documents"),
        ]:
            op.execute(sa.text(f"DROP POLICY IF EXISTS {policy} ON {table}"))
    op.drop_table("handover_documents")
    op.drop_table("handover_packages")
    op.drop_table("qa_qc_comments")
    op.drop_table("qa_qc_issues")
    op.drop_table("trend_series")
    op.drop_table("trends")
    op.drop_table("alarms")
    op.drop_table("graphics")
    op.drop_table("desigo_items")
    op.drop_table("siemens_items")
