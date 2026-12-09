#!/usr/bin/env bash
# Backup script (Phase 6) — see docs/DEPLOYMENT_RUNBOOK.md §3.
#
# Usage:
#   scripts/backup.sh <db-name> [backup-dir] [storage-path]
# Defaults: db from $POSTGRES_DB (or bmspro), dir ./backups,
# storage from $STORAGE_PATH (or ./storage).
#
# Produces:
#   <dir>/bmspro-<db>-<timestamp>.dump   (pg_dump custom format)
#   <dir>/bmspro-<db>-<timestamp>.storage.tar.gz  (storage snapshot, if the path exists)
#   <dir>/bmspro-<db>-<timestamp>.manifest.json   (what was backed up)
#
# The dump contains data only — no credentials. The manifest records
# the database, the Alembic head at backup time, and file checksums.
# Retention pruning is NOT done here; see the runbook.
set -euo pipefail

DB="${1:-${POSTGRES_DB:-bmspro}}"
BACKUP_DIR="${2:-./backups}"
STORAGE_PATH="${3:-${STORAGE_PATH:-./storage}}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
PREFIX="bmspro-${DB}-${TS}"

mkdir -p "$BACKUP_DIR"

echo "Backing up database '$DB' to $BACKUP_DIR/$PREFIX.dump ..."
pg_dump -Fc -d "$DB" -f "$BACKUP_DIR/$PREFIX.dump"

STORAGE_ARCHIVE=""
if [ -d "$STORAGE_PATH" ]; then
  echo "Snapshotting storage '$STORAGE_PATH' ..."
  tar -czf "$BACKUP_DIR/$PREFIX.storage.tar.gz" -C "$(dirname "$STORAGE_PATH")" "$(basename "$STORAGE_PATH")"
  STORAGE_ARCHIVE="$PREFIX.storage.tar.gz"
else
  echo "Storage path '$STORAGE_PATH' does not exist — skipping storage snapshot."
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
alembic_heads() {
  # `alembic` is not on PATH for the postgres OS user; prefer the API venv.
  if [ -x "$SCRIPT_DIR/../apps/api/.venv/bin/alembic" ]; then
    (cd "$SCRIPT_DIR/../apps/api" && ./.venv/bin/alembic heads 2>/dev/null)
  elif command -v alembic >/dev/null 2>&1; then
    alembic heads 2>/dev/null
  else
    echo ""
  fi
}
ALEMBIC_HEAD="$(alembic_heads | head -n 1 | awk '{print $1}')"
DUMP_SHA="$(sha256sum "$BACKUP_DIR/$PREFIX.dump" | awk '{print $1}')"
cat > "$BACKUP_DIR/$PREFIX.manifest.json" <<EOF
{
  "database": "$DB",
  "created_at_utc": "$TS",
  "dump_file": "$PREFIX.dump",
  "dump_sha256": "$DUMP_SHA",
  "storage_archive": "$STORAGE_ARCHIVE",
  "alembic_head": "$ALEMBIC_HEAD"
}
EOF

echo "Backup complete:"
echo "  $BACKUP_DIR/$PREFIX.dump"
[ -n "$STORAGE_ARCHIVE" ] && echo "  $BACKUP_DIR/$STORAGE_ARCHIVE"
echo "  $BACKUP_DIR/$PREFIX.manifest.json"
