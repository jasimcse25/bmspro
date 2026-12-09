"""Phase 4 (Step 0a): revise HLC to Hot Loop Check semantics.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-09

Md confirmed on 2026-12-09 that HLC = Hot Loop Check (DATABASE_SCHEMA
§7.3, API_SPECIFICATION §18). Phase 3 built `hlc_records` as a generic
"high-level check/logic record"; this migration revises it in place
(expand, do NOT rewrite 0004 — no production data exists yet, but the
linear chain is the record of what changed):

- `check_type` allowlist changes from Phase 3 (`logic`, `interlock`,
  `alarm`, `energy`, `other`) to Hot Loop Check types (`full_loop`,
  `input`, `output`, `interlock`, `alarm`, `other`). `check_type` is a
  free-text column in the database (no CHECK was created in 0004), so
  no DDL is needed for the allowlist — the API (Pydantic pattern)
  enforces it; the change is recorded here and in the docs.
- New columns: `outcome` TEXT NOT NULL DEFAULT 'not_run' with a CHECK
  IN ('pass','fail','partial','not_run'), `performed_by` UUID FK to
  users (SET NULL) — the tester, `performed_at` TIMESTAMPTZ NULL —
  when the live check was performed. `result` stays the notes/outcome
  text.

Reversible: downgrade() drops the three columns (and the CHECK on
Postgres). Verified against SQLite only — Postgres/RLS execution,
Docker Compose and CI were NOT verified locally (no Postgres/Docker
in this VM).
"""
import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def _is_postgres() -> bool:
    return op.get_bind().dialect.name == "postgresql"


def upgrade() -> None:
    if _is_postgres():
        op.add_column("hlc_records",
                      sa.Column("outcome", sa.String(16), nullable=False,
                                server_default="not_run"))
        op.add_column("hlc_records",
                      sa.Column("performed_by", sa.String(36),
                                sa.ForeignKey("users.id", ondelete="SET NULL"),
                                nullable=True))
        op.add_column("hlc_records",
                      sa.Column("performed_at", sa.DateTime(timezone=True), nullable=True))
        op.create_index("ix_hlc_records_performed_by", "hlc_records", ["performed_by"])
        # SQLite cannot ADD a CHECK constraint to an existing table, so
        # the CHECK is Postgres-only; the model declares it too, so
        # create_all tests (SQLite) still enforce it on fresh tables.
        op.create_check_constraint(
            "ck_hlc_outcome", "hlc_records",
            "outcome IN ('pass','fail','partial','not_run')")
    else:
        # SQLite: plain op.add_column() cannot add a column carrying a
        # FK (SQLite has no ALTER for constraints), so use batch mode
        # (copy-and-move) for the same three columns + index.
        with op.batch_alter_table("hlc_records") as batch_op:
            batch_op.add_column(sa.Column("outcome", sa.String(16), nullable=False,
                                          server_default="not_run"))
            batch_op.add_column(sa.Column("performed_by", sa.String(36),
                                          sa.ForeignKey("users.id", ondelete="SET NULL",
                                                        name="fk_hlc_records_performed_by"),
                                          nullable=True))
            batch_op.add_column(sa.Column("performed_at", sa.DateTime(timezone=True),
                                          nullable=True))
            batch_op.create_index("ix_hlc_records_performed_by", ["performed_by"])


def downgrade() -> None:
    if _is_postgres():
        op.drop_constraint("ck_hlc_outcome", "hlc_records", type_="check")
        op.drop_index("ix_hlc_records_performed_by", table_name="hlc_records")
        op.drop_column("hlc_records", "performed_at")
        op.drop_column("hlc_records", "performed_by")
        op.drop_column("hlc_records", "outcome")
    else:
        with op.batch_alter_table("hlc_records") as batch_op:
            batch_op.drop_index("ix_hlc_records_performed_by")
            batch_op.drop_column("performed_at")
            batch_op.drop_column("performed_by")
            batch_op.drop_column("outcome")
