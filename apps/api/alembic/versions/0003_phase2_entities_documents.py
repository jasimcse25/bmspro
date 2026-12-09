"""Phase 2: buildings, systems, equipment, controllers, documents.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-09

Changes:
- New tables: buildings, systems, equipment, controllers, documents,
  document_revisions (see DATABASE_SCHEMA §§4.3–4.4, 5, 6.1–6.2).
  Phase 2 decisions recorded in the schema doc: controllers gain a
  `building_id` (a controller belongs to a building and/or a system);
  documents carry `name`/`description` with a nullable `project_id`
  (organisation-level documents exist) and a plain-string
  `current_revision_id` (no FK — avoids a circular DDL dependency);
  buildings/systems/equipment/controllers carry `description` + `metadata`
  JSON; equipment `system_id` is required at the API level, nullable in
  the database.
- Postgres only: RLS enabled + one policy per new table, same pattern as
  0002 (app.current_organisation_id, fail-closed when unset).
  `document_revisions` is scoped transitively via its parent document.

FORCE ROW LEVEL SECURITY is deliberately NOT enabled (same reason as
0002): the app role is the table owner in the current deployment model;
the application-role split + FORCE RLS is a Phase 6 hardening item.

SQLite (local dev/tests fallback) skips the Postgres-only RLS block;
the migration still applies cleanly there. Verified against SQLite only
— Postgres/RLS execution, Docker Compose and CI were NOT verified
locally (no Postgres/Docker in this VM).
"""
import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

_RLS_TABLES = ["buildings", "systems", "equipment", "controllers", "documents", "document_revisions"]

_RLS_SQL = """
ALTER TABLE buildings ENABLE ROW LEVEL SECURITY;
ALTER TABLE systems ENABLE ROW LEVEL SECURITY;
ALTER TABLE equipment ENABLE ROW LEVEL SECURITY;
ALTER TABLE controllers ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_revisions ENABLE ROW LEVEL SECURITY;

CREATE POLICY buildings_tenant_policy ON buildings
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY systems_tenant_policy ON systems
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY equipment_tenant_policy ON equipment
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY controllers_tenant_policy ON controllers
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

CREATE POLICY documents_tenant_policy ON documents
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
);

-- Revisions are scoped transitively via their parent document.
CREATE POLICY document_revisions_tenant_policy ON document_revisions
USING (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM documents d
    WHERE d.id = document_revisions.document_id
      AND d.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
)
WITH CHECK (
  current_setting('app.current_organisation_id', true) <> ''
  AND EXISTS (
    SELECT 1 FROM documents d
    WHERE d.id = document_revisions.document_id
      AND d.organisation_id::uuid = current_setting('app.current_organisation_id', true)::uuid
  )
);
"""


def _is_postgres() -> bool:
    return op.get_bind().dialect.name == "postgresql"


def _tenant_cols():
    return [
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organisation_id", sa.String(36), sa.ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
    ]


def upgrade() -> None:
    op.create_table(
        "buildings",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("code", sa.String(64), nullable=True),
        sa.Column("address", sa.Text(), nullable=True),
        sa.Column("floors", sa.Integer(), nullable=True),
        sa.Column("floor_area_m2", sa.Numeric(12, 2), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", sa.JSON(), nullable=False, server_default=sa.text("'{}'")),
    )
    op.create_index("ix_buildings_organisation_id", "buildings", ["organisation_id"])
    op.create_index("ix_buildings_project_id", "buildings", ["project_id"])

    op.create_table(
        "systems",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("building_id", sa.String(36), sa.ForeignKey("buildings.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("code", sa.String(64), nullable=True),
        sa.Column("system_type", sa.String(64), nullable=False, server_default="other"),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", sa.JSON(), nullable=False, server_default=sa.text("'{}'")),
    )
    op.create_index("ix_systems_organisation_id", "systems", ["organisation_id"])
    op.create_index("ix_systems_project_id", "systems", ["project_id"])
    op.create_index("ix_systems_building_id", "systems", ["building_id"])

    op.create_table(
        "equipment",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("system_id", sa.String(36), sa.ForeignKey("systems.id", ondelete="SET NULL"), nullable=True),
        sa.Column("building_id", sa.String(36), sa.ForeignKey("buildings.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("code", sa.String(64), nullable=True),
        sa.Column("tag", sa.String(128), nullable=True),
        sa.Column("equipment_type", sa.String(64), nullable=False, server_default="other"),
        sa.Column("manufacturer", sa.String(255), nullable=True),
        sa.Column("model", sa.String(255), nullable=True),
        sa.Column("location", sa.Text(), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", sa.JSON(), nullable=False, server_default=sa.text("'{}'")),
    )
    op.create_index("ix_equipment_organisation_id", "equipment", ["organisation_id"])
    op.create_index("ix_equipment_project_id", "equipment", ["project_id"])
    op.create_index("ix_equipment_system_id", "equipment", ["system_id"])
    op.create_index("ix_equipment_building_id", "equipment", ["building_id"])

    op.create_table(
        "controllers",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="CASCADE"), nullable=False),
        sa.Column("building_id", sa.String(36), sa.ForeignKey("buildings.id", ondelete="SET NULL"), nullable=True),
        sa.Column("system_id", sa.String(36), sa.ForeignKey("systems.id", ondelete="SET NULL"), nullable=True),
        sa.Column("equipment_id", sa.String(36), sa.ForeignKey("equipment.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("code", sa.String(64), nullable=True),
        sa.Column("controller_type", sa.String(64), nullable=False, server_default="other"),
        sa.Column("vendor", sa.String(255), nullable=True),
        sa.Column("model", sa.String(255), nullable=True),
        sa.Column("firmware_version", sa.String(64), nullable=True),
        sa.Column("network_address", sa.String(255), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("metadata", sa.JSON(), nullable=False, server_default=sa.text("'{}'")),
    )
    op.create_index("ix_controllers_organisation_id", "controllers", ["organisation_id"])
    op.create_index("ix_controllers_project_id", "controllers", ["project_id"])
    op.create_index("ix_controllers_building_id", "controllers", ["building_id"])
    op.create_index("ix_controllers_system_id", "controllers", ["system_id"])
    op.create_index("ix_controllers_equipment_id", "controllers", ["equipment_id"])

    op.create_table(
        "documents",
        *_tenant_cols(),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("current_revision_id", sa.String(36), nullable=True),
    )
    op.create_index("ix_documents_organisation_id", "documents", ["organisation_id"])
    op.create_index("ix_documents_project_id", "documents", ["project_id"])

    op.create_table(
        "document_revisions",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("document_id", sa.String(36), sa.ForeignKey("documents.id", ondelete="CASCADE"), nullable=False),
        sa.Column("revision_number", sa.Integer(), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("content_type", sa.String(128), nullable=True),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("storage_path", sa.String(512), nullable=False),
        sa.Column("uploaded_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("document_id", "revision_number", name="uq_doc_revision_number"),
    )
    op.create_index("ix_document_revisions_document_id", "document_revisions", ["document_id"])
    op.create_index("ix_document_revisions_sha256", "document_revisions", ["sha256"])

    if _is_postgres():
        op.execute(sa.text(_RLS_SQL))


def downgrade() -> None:
    if _is_postgres():
        for table in _RLS_TABLES:
            op.execute(sa.text(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY"))
        for policy, table in [
            ("buildings_tenant_policy", "buildings"),
            ("systems_tenant_policy", "systems"),
            ("equipment_tenant_policy", "equipment"),
            ("controllers_tenant_policy", "controllers"),
            ("documents_tenant_policy", "documents"),
            ("document_revisions_tenant_policy", "document_revisions"),
        ]:
            op.execute(sa.text(f"DROP POLICY IF EXISTS {policy} ON {table}"))
    op.drop_table("document_revisions")
    op.drop_table("documents")
    op.drop_table("controllers")
    op.drop_table("equipment")
    op.drop_table("systems")
    op.drop_table("buildings")
