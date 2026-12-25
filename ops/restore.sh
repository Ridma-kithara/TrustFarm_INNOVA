#!/usr/bin/env bash
# Restore a TrustFarm INNOVA backup into an explicit PostgreSQL container and media directory.
#
# Usage:
#   ops/restore.sh <backup-dir> --target-container <name> [--db-user <role>] [--db-name <db>]
#                                [--media-dir <dir>] [--create-db]
#
# For encrypted backups set TRUSTFARM_BACKUP_PASSPHRASE_FILE (or
# TRUSTFARM_BACKUP_PASSPHRASE). Plaintext legacy backups remain restorable.
#
# Safety: refuses to target the live Compose database container unless ALLOW_LIVE_RESTORE=1
# is explicitly set. Always verifies SHA256SUMS before touching the target, decrypts only
# into a private temporary directory when needed, and validates plaintext hashes.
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
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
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

# Resolve backup format from manifest.json, with a legacy fallback for pre-encryption backups.
DB_FILE="db.dump"
MEDIA_FILE="media.tar.gz"
ENCRYPTED="false"
ENC_ITER="200000"
DB_PLAIN_SHA=""
DB_PLAIN_BYTES=""
MEDIA_PLAIN_SHA=""
MEDIA_PLAIN_BYTES=""
if [ -f "$BACKUP/manifest.json" ]; then
  MANIFEST_VALUES="$(python3 - "$BACKUP/manifest.json" <<'PY'
import json, sys
try:
    with open(sys.argv[1]) as fh:
        m = json.load(fh)
except Exception as exc:
    raise SystemExit(f"invalid manifest: {exc}")
db = m.get("database") or {}
media = m.get("media") or {}
enc = m.get("encryption") or {}
def safe_name(value, fallback):
    value = value if isinstance(value, str) and value else fallback
    if "/" in value or value.startswith("."):
        raise SystemExit("invalid manifest file reference")
    return value
for value in (
    safe_name(db.get("file"), "db.dump"),
    safe_name(media.get("file"), "media.tar.gz"),
    "true" if m.get("encrypted") is True else "false",
    str(int(enc.get("iterations") or 200000)),
    str(db.get("plaintext_sha256") or ""),
    str(db.get("plaintext_bytes") or ""),
    str(media.get("plaintext_sha256") or ""),
    str(media.get("plaintext_bytes") or ""),
):
    if "\n" in value or "\r" in value:
        raise SystemExit("invalid manifest value")
    print(value)
PY
)" || { echo "restore: manifest is invalid" >&2; exit 1; }
  {
    IFS= read -r DB_FILE
    IFS= read -r MEDIA_FILE
    IFS= read -r ENCRYPTED
    IFS= read -r ENC_ITER
    IFS= read -r DB_PLAIN_SHA
    IFS= read -r DB_PLAIN_BYTES
    IFS= read -r MEDIA_PLAIN_SHA
    IFS= read -r MEDIA_PLAIN_BYTES
  } <<< "$MANIFEST_VALUES"
fi
case "$DB_FILE" in ""|*/*|.*) echo "restore: unsafe database filename" >&2; exit 1 ;; esac
case "$MEDIA_FILE" in ""|*/*|.*) echo "restore: unsafe media filename" >&2; exit 1 ;; esac
case "$ENC_ITER" in ''|*[!0-9]*) echo "restore: invalid encryption iteration count" >&2; exit 1 ;; esac
[ -f "$BACKUP/$DB_FILE" ] || { echo "restore: missing $DB_FILE" >&2; exit 1; }
[ -f "$BACKUP/$MEDIA_FILE" ] || { echo "restore: missing $MEDIA_FILE" >&2; exit 1; }

echo "restore: verifying checksums"
if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$BACKUP" && sha256sum -c SHA256SUMS )
else
  ( cd "$BACKUP" && shasum -a 256 -c SHA256SUMS )
fi

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}';
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

cleanup() {
  [ -n "${DECRYPT_DIR:-}" ] && rm -rf "$DECRYPT_DIR"
  [ -n "${PASS_TMP:-}" ] && rm -f "$PASS_TMP"
  return 0
}
DECRYPT_DIR=""
PASS_TMP=""
trap cleanup EXIT

DB_SOURCE="$BACKUP/$DB_FILE"
MEDIA_SOURCE="$BACKUP/$MEDIA_FILE"
if [ "$ENCRYPTED" = "true" ]; then
  command -v openssl >/dev/null 2>&1 || { echo "restore: openssl is required to decrypt this backup" >&2; exit 1; }
  PASS_SOURCE=""
  if [ -n "${TRUSTFARM_BACKUP_PASSPHRASE_FILE:-}" ]; then
    [ -r "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" ] && [ -s "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" ] || {
      echo "restore: backup passphrase file is missing or empty" >&2; exit 1;
    }
    PASS_SOURCE="$TRUSTFARM_BACKUP_PASSPHRASE_FILE"
  elif [ -n "${TRUSTFARM_BACKUP_PASSPHRASE:-}" ]; then
    PASS_TMP="$(mktemp "${TMPDIR:-/tmp}/tf-restore-pass.XXXXXX")"
    chmod 600 "$PASS_TMP"
    printf '%s' "$TRUSTFARM_BACKUP_PASSPHRASE" > "$PASS_TMP"
    PASS_SOURCE="$PASS_TMP"
  else
    echo "restore: backup is encrypted; set TRUSTFARM_BACKUP_PASSPHRASE_FILE (or TRUSTFARM_BACKUP_PASSPHRASE)" >&2
    exit 1
  fi
  echo "restore: encrypted backup detected; decrypting into private temporary directory"
  DECRYPT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tf-restore-decrypt.XXXXXX")"
  chmod 700 "$DECRYPT_DIR"
  openssl enc -d -aes-256-cbc -salt -pbkdf2 -iter "$ENC_ITER" -md sha256 \
    -in "$BACKUP/$DB_FILE" -out "$DECRYPT_DIR/db.dump" -pass "file:$PASS_SOURCE"
  openssl enc -d -aes-256-cbc -salt -pbkdf2 -iter "$ENC_ITER" -md sha256 \
    -in "$BACKUP/$MEDIA_FILE" -out "$DECRYPT_DIR/media.tar.gz" -pass "file:$PASS_SOURCE"
  DB_SOURCE="$DECRYPT_DIR/db.dump"
  MEDIA_SOURCE="$DECRYPT_DIR/media.tar.gz"
fi

verify_plaintext() {
  label="$1"; file="$2"; expected_sha="$3"; expected_bytes="$4"
  [ -f "$file" ] || { echo "restore: decrypted $label file is missing" >&2; exit 1; }
  if [ -n "$expected_sha" ]; then
    actual="$(hash_file "$file")"
    [ "$actual" = "$expected_sha" ] || { echo "restore: $label plaintext SHA256 mismatch" >&2; exit 1; }
  fi
  if [ -n "$expected_bytes" ]; then
    actual_bytes="$(wc -c < "$file" | tr -d ' ')"
    [ "$actual_bytes" = "$expected_bytes" ] || { echo "restore: $label plaintext size mismatch" >&2; exit 1; }
  fi
}
verify_plaintext "database" "$DB_SOURCE" "$DB_PLAIN_SHA" "$DB_PLAIN_BYTES"
verify_plaintext "media" "$MEDIA_SOURCE" "$MEDIA_PLAIN_SHA" "$MEDIA_PLAIN_BYTES"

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
  < "$DB_SOURCE"

# 2. Media restore (optional explicit destination).
if [ -n "$MEDIA_DIR" ]; then
  [ -f "$MEDIA_SOURCE" ] || { echo "restore: missing media payload" >&2; exit 1; }
  echo "restore: verifying and extracting media to $MEDIA_DIR"
  tar -tzf "$MEDIA_SOURCE" >/dev/null
  mkdir -p "$MEDIA_DIR"
  tar -xzf "$MEDIA_SOURCE" -C "$MEDIA_DIR"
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
