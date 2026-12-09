#!/usr/bin/env bash
# Restore script (Phase 6) — see docs/DEPLOYMENT_RUNBOOK.md §4.
#
# Usage:
#   scripts/restore.sh <dump-file> <target-db> [storage-archive] [storage-path]
#
# Restores a pg_dump custom-format dump into <target-db>. The target
# database MUST already exist and be empty of BMS data (the script
# refuses to run against a database that already has a `projects`
# table, unless --force is passed as a 5th argument — use with care).
# Storage is restored only when a storage archive is given: it is
# extracted to a staging directory and must be moved into place by
# the operator (the script prints the staging path and does NOT
# overwrite live storage by itself).
#
# ALWAYS restore to a staging database first and run the restore
# verification procedure (runbook §4.3) before restoring production.
set -euo pipefail

DUMP="${1:?usage: restore.sh <dump-file> <target-db> [storage-archive] [storage-path]}"
TARGET_DB="${2:?usage: restore.sh <dump-file> <target-db> [storage-archive] [storage-path]}"
STORAGE_ARCHIVE="${3:-}"
STORAGE_PATH="${4:-${STORAGE_PATH:-./storage}}"
FORCE="${5:-}"

[ -f "$DUMP" ] || { echo "Dump file not found: $DUMP" >&2; exit 1; }

if [ "$FORCE" != "--force" ]; then
  if psql -d "$TARGET_DB" -tAc "SELECT to_regclass('public.projects')" | grep -q projects; then
    echo "Refusing: target database '$TARGET_DB' already contains BMS data." >&2
    echo "Restore to an empty/staging database, or pass --force." >&2
    exit 1
  fi
fi

echo "Restoring $DUMP into database '$TARGET_DB' ..."
pg_restore -d "$TARGET_DB" --clean --if-exists "$DUMP"

echo "Restore complete. Alembic head (from migration files):"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -x "$SCRIPT_DIR/../apps/api/.venv/bin/alembic" ]; then
  (cd "$SCRIPT_DIR/../apps/api" && ./.venv/bin/alembic heads) || true
elif command -v alembic >/dev/null 2>&1; then
  (cd "$SCRIPT_DIR/../apps/api" && alembic heads) || true
else
  echo "(alembic not on PATH — check the version in the restored DB directly)"
fi
echo "Row counts:"
psql -d "$TARGET_DB" -c "SELECT 'projects', count(*) FROM projects UNION ALL SELECT 'organisations', count(*) FROM organisations UNION ALL SELECT 'users', count(*) FROM users;"

if [ -n "$STORAGE_ARCHIVE" ]; then
  [ -f "$STORAGE_ARCHIVE" ] || { echo "Storage archive not found: $STORAGE_ARCHIVE" >&2; exit 1; }
  STAGE="$(mktemp -d)/storage-restore"
  mkdir -p "$STAGE"
  tar -xzf "$STORAGE_ARCHIVE" -C "$STAGE"
  echo "Storage archive extracted to staging: $STAGE"
  echo "Move its contents into place ONLY after verification:"
  echo "  cp -a $STAGE/* $STORAGE_PATH/"
fi
