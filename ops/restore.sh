#!/usr/bin/env bash
# Restore a TrustFarm INNOVA backup into an explicit PostgreSQL container and media directory.
#
# Usage:
#   ops/restore.sh <backup-dir> --target-container <name> [--db-user <role>] [--db-name <db>]
#                                [--media-dir <dir>] [--create-db]
#
# Safety: refuses to target the live Compose database container unless ALLOW_LIVE_RESTORE=1
# is explicitly set. Always verifies SHA256SUMS before touching the target.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP="${1:-}"; shift || true
if [ -z "$BACKUP" ] || [ ! -d "$BACKUP" ]; then
  echo "usage: ops/restore.sh <backup-dir> --target-container <name> [--db-user role] [--db-name db] [--media-dir dir] [--create-db]" >&2
  exit 2
fi
BACKUP="$(cd "$BACKUP" && pwd)"
TARGET_CONTAINER=""; DB_USER="postgres"; DB_NAME="trustfarm"; MEDIA_DIR=""; CREATE_DB=0
while [ $# -gt 0 ]; do
  case "$1" in
    --target-container) TARGET_CONTAINER="${2:?}"; shift 2 ;;
    --db-user) DB_USER="${2:?}"; shift 2 ;;
    --db-name) DB_NAME="${2:?}"; shift 2 ;;
    --media-dir) MEDIA_DIR="${2:?}"; shift 2 ;;
    --create-db) CREATE_DB=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "restore: unknown argument $1" >&2; exit 2 ;;
  esac
done
[ -n "$TARGET_CONTAINER" ] || { echo "restore: --target-container is required" >&2; exit 2; }
command -v docker >/dev/null 2>&1 || { echo "restore: docker is required" >&2; exit 1; }

LIVE_CONTAINER="$(docker ps --filter "label=com.docker.compose.service=db" --filter "label=com.docker.compose.project=trustfarm_innova2026" --format '{{.Names}}' | head -n 1 || true)"
if [ -n "$LIVE_CONTAINER" ] && [ "$TARGET_CONTAINER" = "$LIVE_CONTAINER" ] && [ "${ALLOW_LIVE_RESTORE:-0}" != "1" ]; then
  echo "restore: refusing to restore into live database container '$TARGET_CONTAINER' (set ALLOW_LIVE_RESTORE=1 only after an approved change window)" >&2
  exit 1
fi

docker inspect "$TARGET_CONTAINER" >/dev/null 2>&1 || { echo "restore: target container '$TARGET_CONTAINER' not found" >&2; exit 1; }
[ -f "$BACKUP/SHA256SUMS" ] || { echo "restore: missing $BACKUP/SHA256SUMS" >&2; exit 1; }
echo "restore: verifying checksums"
if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$BACKUP" && sha256sum -c SHA256SUMS )
else
  ( cd "$BACKUP" && shasum -a 256 -c SHA256SUMS )
fi

# 1. Ensure the least-privilege application role from migrations exists so GRANT/RLS
# statements restore cleanly on a fresh cluster. No login password is set here.
docker exec -e PGPASSWORD="" -i "$TARGET_CONTAINER" psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 -q <<'SQL' >/dev/null
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tf_app') THEN
    CREATE ROLE tf_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;
SQL

if [ "$CREATE_DB" = "1" ]; then
  if ! docker exec -i "$TARGET_CONTAINER" psql -U "$DB_USER" -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$DB_NAME'" | grep -qx 1; then
    docker exec -i "$TARGET_CONTAINER" psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"$DB_NAME\"" >/dev/null
  fi
fi
docker exec -i "$TARGET_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc "SELECT 1" >/dev/null || {
  echo "restore: database '$DB_NAME' is not reachable in '$TARGET_CONTAINER'" >&2; exit 1;
}

echo "restore: restoring database into $TARGET_CONTAINER/$DB_NAME"
# --clean --if-exists makes reruns idempotent; --no-owner restores to the target role
# while preserving table grants and all RLS policies/state. Single transaction avoids
# leaving a half-restored database on error.
docker exec -i "$TARGET_CONTAINER" pg_restore -U "$DB_USER" -d "$DB_NAME" \
  --clean --if-exists --no-owner --exit-on-error --single-transaction \
  < "$BACKUP/db.dump"

# 2. Media restore (optional explicit destination).
if [ -n "$MEDIA_DIR" ]; then
  [ -f "$BACKUP/media.tar.gz" ] || { echo "restore: missing media.tar.gz" >&2; exit 1; }
  echo "restore: verifying and extracting media to $MEDIA_DIR"
  tar -tzf "$BACKUP/media.tar.gz" >/dev/null
  mkdir -p "$MEDIA_DIR"
  tar -xzf "$BACKUP/media.tar.gz" -C "$MEDIA_DIR"
  chmod -R u+rwX,go-rwx "$MEDIA_DIR" 2>/dev/null || true
fi

echo "restore: verified row counts"
docker exec -i "$TARGET_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -P pager=off -c "
SELECT 'schema_migrations' AS table_name, count(*) AS rows FROM schema_migrations
UNION ALL SELECT 'organizations', count(*) FROM organizations
UNION ALL SELECT 'users', count(*) FROM users
UNION ALL SELECT 'farms', count(*) FROM farms
UNION ALL SELECT 'zones', count(*) FROM zones
UNION ALL SELECT 'readings', count(*) FROM readings
UNION ALL SELECT 'conversations', count(*) FROM conversations
UNION ALL SELECT 'messages', count(*) FROM messages
UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs
ORDER BY table_name;"
RLS_COUNT="$(docker exec -i "$TARGET_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relrowsecurity")"
POLICY_COUNT="$(docker exec -i "$TARGET_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -Atc "SELECT count(*) FROM pg_policies WHERE schemaname = 'public'")"
echo "restore: RLS-enabled tables=$RLS_COUNT policies=$POLICY_COUNT"
[ "${RLS_COUNT:-0}" -gt 0 ] || { echo "restore: expected RLS-enabled tables after restore" >&2; exit 1; }
echo "restore: done"
