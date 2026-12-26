#!/usr/bin/env bash
# Restore a TrustFarm INNOVA backup into an explicit PostgreSQL container and media directory.
#
# Usage:
#   ops/restore.sh <backup-dir> --target-container <name> [--db-user <role>] [--db-name <db>]
#                                [--media-dir <dir>] [--create-db]
#
# For encrypted backups set TRUSTFARM_BACKUP_PASSPHRASE_FILE (preferred, mode 0600)
# or TRUSTFARM_BACKUP_PASSPHRASE. Authenticated v2 backups (manifest.json.enc,
# TFBK2 envelopes) are verified with HMAC-SHA256 before any decryption or target
# change. Legacy v1 backups remain restorable with a warning; set
# TRUSTFARM_STRICT_BACKUP_FORMAT=1 to refuse unauthenticated legacy backups.
#
# Safety: refuses to target the live Compose database container unless ALLOW_LIVE_RESTORE=1
# is explicitly set. Authenticates/decrypts only into a 0700 temporary directory, validates
# plaintext hashes/sizes from the authenticated manifest, stages media extraction separately,
# restores the database in a single transaction, and swaps media into place atomically.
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
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "restore: unknown argument $1" >&2; exit 2 ;;
  esac
done
[ -n "$TARGET_CONTAINER" ] || { echo "restore: --target-container is required" >&2; exit 2; }
case "$DB_USER" in ''|*[!A-Za-z0-9_-]*) echo "restore: invalid database role name" >&2; exit 2 ;; esac
case "$DB_NAME" in ''|*[!A-Za-z0-9_-]*|-) echo "restore: invalid database name" >&2; exit 2 ;; esac
command -v docker >/dev/null 2>&1 || { echo "restore: docker is required" >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "restore: python3 is required" >&2; exit 1; }

LIVE_CONTAINER="$(docker ps --filter "label=com.docker.compose.service=db" --filter "label=com.docker.compose.project=trustfarm_innova2026" --format '{{.Names}}' | head -n 1 || true)"
if [ -n "$LIVE_CONTAINER" ] && [ "$TARGET_CONTAINER" = "$LIVE_CONTAINER" ] && [ "${ALLOW_LIVE_RESTORE:-0}" != "1" ]; then
  echo "restore: refusing to restore into live database container '$TARGET_CONTAINER' (set ALLOW_LIVE_RESTORE=1 only after an approved change window)" >&2
  exit 1
fi

docker inspect "$TARGET_CONTAINER" >/dev/null 2>&1 || { echo "restore: target container '$TARGET_CONTAINER' not found" >&2; exit 1; }

if [ -f "$BACKUP/manifest.json.enc" ] && [ -f "$BACKUP/manifest.json" ]; then
  echo "restore: ambiguous backup format (both manifest.json.enc and manifest.json present)" >&2; exit 1
fi
if [ -f "$BACKUP/manifest.json.enc" ]; then BACKUP_FORMAT="v2"; else BACKUP_FORMAT="legacy"; fi

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}';
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

DECRYPT_DIR=""
PASS_TMP=""
MEDIA_STAGE=""
PREV_MEDIA=""
cleanup() {
  [ -n "$DECRYPT_DIR" ] && rm -rf "$DECRYPT_DIR"
  [ -n "$PASS_TMP" ] && rm -f "$PASS_TMP"
  if [ -n "$MEDIA_STAGE" ] && [ -d "$MEDIA_STAGE" ]; then rm -rf "$MEDIA_STAGE"; fi
  if [ -n "$PREV_MEDIA" ] && [ -e "$PREV_MEDIA" ]; then
    if [ ! -e "$MEDIA_DIR" ]; then mv "$PREV_MEDIA" "$MEDIA_DIR" 2>/dev/null || true;
    else rm -rf "$PREV_MEDIA" 2>/dev/null || true; fi
  fi
  return 0
}
trap cleanup EXIT

check_passphrase_file_permissions() {
  python3 - "$1" <<'PY'
import os, stat, sys
st = os.stat(sys.argv[1])
if not stat.S_ISREG(st.st_mode):
    raise SystemExit("passphrase source must be a regular file")
if stat.S_IMODE(st.st_mode) & 0o077:
    raise SystemExit("passphrase file permissions must not be group/world accessible (use chmod 600)")
PY
}

resolve_passphrase() {
  PASS_SOURCE=""
  if [ -n "${TRUSTFARM_BACKUP_PASSPHRASE_FILE:-}" ]; then
    [ -r "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" ] && [ -s "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" ] || {
      echo "restore: backup passphrase file is missing or empty" >&2; exit 1;
    }
    if ! check_passphrase_file_permissions "$TRUSTFARM_BACKUP_PASSPHRASE_FILE"; then
      echo "restore: backup passphrase file permissions are too open (use chmod 600)" >&2; exit 1
    fi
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
}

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

# ── Backup format validation and authenticated decryption ──────────────────────
DB_SOURCE=""
MEDIA_SOURCE=""
DB_FILE=""; MEDIA_FILE=""
if [ "$BACKUP_FORMAT" = "v2" ]; then
  [ -f "$BACKUP/SHA256SUMS" ] || { echo "restore: missing $BACKUP/SHA256SUMS" >&2; exit 1; }
  echo "restore: verifying outer checksums"
  if command -v sha256sum >/dev/null 2>&1; then
    ( cd "$BACKUP" && sha256sum -c SHA256SUMS ) >/dev/null
  else
    ( cd "$BACKUP" && shasum -a 256 -c SHA256SUMS ) >/dev/null
  fi
  resolve_passphrase
  echo "restore: authenticated v2 backup detected; verifying envelope MAC before decrypting"
  DECRYPT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tf-restore-decrypt.XXXXXX")"
  chmod 700 "$DECRYPT_DIR"
  python3 "$ROOT/ops/backup_crypto.py" open "$BACKUP/manifest.json.enc" \
    "$DECRYPT_DIR/manifest.json" --passphrase-file "$PASS_SOURCE" >/dev/null || {
    echo "restore: encrypted manifest failed authentication" >&2; exit 1;
  }
  MANIFEST_VALUES="$(python3 - "$DECRYPT_DIR/manifest.json" <<'PY'
import json, re, sys
try:
    with open(sys.argv[1]) as fh:
        m = json.load(fh)
except Exception:
    raise SystemExit("invalid decrypted manifest")
if not isinstance(m, dict):
    raise SystemExit("invalid decrypted manifest")
if m.get("format_version") != 2 or m.get("encrypted") is not True:
    raise SystemExit("manifest is not an authenticated encrypted v2 manifest")
enc = m.get("encryption") or {}
if not isinstance(enc, dict) or enc.get("envelope") != "TFBK2" \
        or enc.get("encrypt_then_mac") is not True or enc.get("manifest_encrypted") is not True:
    raise SystemExit("unsupported authenticated encryption metadata")
db = m.get("database") or {}
media = m.get("media") or {}
if not isinstance(db, dict) or not isinstance(media, dict):
    raise SystemExit("invalid manifest payload sections")
if db.get("file") != "db.dump.enc" or media.get("file") != "media.tar.gz.enc":
    raise SystemExit("unexpected v2 payload filenames")
def sha(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        raise SystemExit("invalid manifest sha256")
    return value
def size(value):
    if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
        raise SystemExit("invalid manifest size")
    return str(value)
vals = [
    db["file"], media["file"], "true", str(int(enc.get("iterations") or 0)),
    sha(db.get("plaintext_sha256")), size(db.get("plaintext_bytes")),
    sha(media.get("plaintext_sha256")), size(media.get("plaintext_bytes")),
    sha(db.get("sha256")), size(db.get("bytes")),
    sha(media.get("sha256")), size(media.get("bytes")),
]
for v in vals:
    if "\n" in v or "\r" in v:
        raise SystemExit("invalid manifest value")
    print(v)
PY
)" || { echo "restore: authenticated manifest validation failed" >&2; exit 1; }
  {
    IFS= read -r DB_FILE
    IFS= read -r MEDIA_FILE
    IFS= read -r ENCRYPTED
    IFS= read -r ENC_ITER
    IFS= read -r DB_PLAIN_SHA
    IFS= read -r DB_PLAIN_BYTES
    IFS= read -r MEDIA_PLAIN_SHA
    IFS= read -r MEDIA_PLAIN_BYTES
    IFS= read -r DB_CIPHER_SHA
    IFS= read -r DB_CIPHER_BYTES
    IFS= read -r MEDIA_CIPHER_SHA
    IFS= read -r MEDIA_CIPHER_BYTES
  } <<< "$MANIFEST_VALUES"
  case "$ENC_ITER" in ''|*[!0-9]*) echo "restore: invalid authenticated iteration count" >&2; exit 1 ;; esac
  [ "$ENC_ITER" -ge 100000 ] && [ "$ENC_ITER" -le 2000000 ] || {
    echo "restore: authenticated iteration count outside accepted range" >&2; exit 1;
  }
  [ -f "$BACKUP/$DB_FILE" ] || { echo "restore: missing $DB_FILE" >&2; exit 1; }
  [ -f "$BACKUP/$MEDIA_FILE" ] || { echo "restore: missing $MEDIA_FILE" >&2; exit 1; }
  [ "$(wc -c < "$BACKUP/$DB_FILE" | tr -d ' ')" = "$DB_CIPHER_BYTES" ] || { echo "restore: database envelope size mismatch" >&2; exit 1; }
  [ "$(hash_file "$BACKUP/$DB_FILE")" = "$DB_CIPHER_SHA" ] || { echo "restore: database envelope digest mismatch" >&2; exit 1; }
  [ "$(wc -c < "$BACKUP/$MEDIA_FILE" | tr -d ' ')" = "$MEDIA_CIPHER_BYTES" ] || { echo "restore: media envelope size mismatch" >&2; exit 1; }
  [ "$(hash_file "$BACKUP/$MEDIA_FILE")" = "$MEDIA_CIPHER_SHA" ] || { echo "restore: media envelope digest mismatch" >&2; exit 1; }
  python3 "$ROOT/ops/backup_crypto.py" open "$BACKUP/$DB_FILE" \
    "$DECRYPT_DIR/db.dump" --passphrase-file "$PASS_SOURCE" >/dev/null || {
    echo "restore: database envelope authentication failed" >&2; exit 1;
  }
  python3 "$ROOT/ops/backup_crypto.py" open "$BACKUP/$MEDIA_FILE" \
    "$DECRYPT_DIR/media.tar.gz" --passphrase-file "$PASS_SOURCE" >/dev/null || {
    echo "restore: media envelope authentication failed" >&2; exit 1;
  }
  DB_SOURCE="$DECRYPT_DIR/db.dump"
  MEDIA_SOURCE="$DECRYPT_DIR/media.tar.gz"
  verify_plaintext "database" "$DB_SOURCE" "$DB_PLAIN_SHA" "$DB_PLAIN_BYTES"
  verify_plaintext "media" "$MEDIA_SOURCE" "$MEDIA_PLAIN_SHA" "$MEDIA_PLAIN_BYTES"
else
  echo "restore: WARNING legacy unauthenticated backup format (v1); integrity relies on unkeyed SHA-256SUMS and payloads are not authenticated before decryption" >&2
  if [ "${TRUSTFARM_STRICT_BACKUP_FORMAT:-0}" = "1" ]; then
    echo "restore: refusing legacy backup because TRUSTFARM_STRICT_BACKUP_FORMAT=1 (migrate with ops/migrate_backup.sh)" >&2
    exit 1
  fi
  [ -f "$BACKUP/SHA256SUMS" ] || { echo "restore: missing $BACKUP/SHA256SUMS" >&2; exit 1; }
  DB_FILE="db.dump"; MEDIA_FILE="media.tar.gz"; ENCRYPTED="false"; ENC_ITER="200000"
  DB_PLAIN_SHA=""; DB_PLAIN_BYTES=""; MEDIA_PLAIN_SHA=""; MEDIA_PLAIN_BYTES=""
  if [ -f "$BACKUP/manifest.json" ]; then
    MANIFEST_VALUES="$(python3 - "$BACKUP/manifest.json" <<'PY'
import json, re, sys
try:
    with open(sys.argv[1]) as fh:
        m = json.load(fh)
except Exception:
    raise SystemExit("invalid manifest")
if not isinstance(m, dict):
    raise SystemExit("invalid manifest")
if int(m.get("format_version") or 1) >= 2:
    raise SystemExit("v2 manifest is missing its encrypted manifest.json.enc envelope")
db = m.get("database") or {}
media = m.get("media") or {}
enc = m.get("encryption") or {}
def safe_name(value, fallback):
    value = value if isinstance(value, str) and value else fallback
    if "/" in value or "\\" in value or value.startswith("."):
        raise SystemExit("invalid manifest file reference")
    return value
def sha(value):
    return value if isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) else ""
def size(value):
    return str(value) if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else ""
for value in (
    safe_name(db.get("file"), "db.dump"),
    safe_name(media.get("file"), "media.tar.gz"),
    "true" if m.get("encrypted") is True else "false",
    str(int(enc.get("iterations") or 200000)),
    sha(db.get("plaintext_sha256")),
    size(db.get("plaintext_bytes")),
    sha(media.get("plaintext_sha256")),
    size(media.get("plaintext_bytes")),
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
  case "$DB_FILE" in ""|*/*|*\\*|.*) echo "restore: unsafe database filename" >&2; exit 1 ;; esac
  case "$MEDIA_FILE" in ""|*/*|*\\*|.*) echo "restore: unsafe media filename" >&2; exit 1 ;; esac
  case "$ENC_ITER" in ''|*[!0-9]*) echo "restore: invalid encryption iteration count" >&2; exit 1 ;; esac
  [ "$ENC_ITER" -ge 10000 ] && [ "$ENC_ITER" -le 5000000 ] || {
    echo "restore: legacy encryption iteration count outside accepted range" >&2; exit 1;
  }
  [ -f "$BACKUP/$DB_FILE" ] || { echo "restore: missing $DB_FILE" >&2; exit 1; }
  [ -f "$BACKUP/$MEDIA_FILE" ] || { echo "restore: missing $MEDIA_FILE" >&2; exit 1; }
  echo "restore: verifying legacy checksums"
  if command -v sha256sum >/dev/null 2>&1; then
    ( cd "$BACKUP" && sha256sum -c SHA256SUMS ) >/dev/null
  else
    ( cd "$BACKUP" && shasum -a 256 -c SHA256SUMS ) >/dev/null
  fi
  DB_SOURCE="$BACKUP/$DB_FILE"
  MEDIA_SOURCE="$BACKUP/$MEDIA_FILE"
  if [ "$ENCRYPTED" = "true" ]; then
    command -v openssl >/dev/null 2>&1 || { echo "restore: openssl is required to decrypt this backup" >&2; exit 1; }
    resolve_passphrase
    echo "restore: legacy encrypted backup detected; decrypting into private temporary directory"
    DECRYPT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tf-restore-decrypt.XXXXXX")"
    chmod 700 "$DECRYPT_DIR"
    openssl enc -d -aes-256-cbc -salt -pbkdf2 -iter "$ENC_ITER" -md sha256 \
      -in "$BACKUP/$DB_FILE" -out "$DECRYPT_DIR/db.dump" -pass "file:$PASS_SOURCE"
    openssl enc -d -aes-256-cbc -salt -pbkdf2 -iter "$ENC_ITER" -md sha256 \
      -in "$BACKUP/$MEDIA_FILE" -out "$DECRYPT_DIR/media.tar.gz" -pass "file:$PASS_SOURCE"
    DB_SOURCE="$DECRYPT_DIR/db.dump"
    MEDIA_SOURCE="$DECRYPT_DIR/media.tar.gz"
  fi
  verify_plaintext "database" "$DB_SOURCE" "$DB_PLAIN_SHA" "$DB_PLAIN_BYTES"
  verify_plaintext "media" "$MEDIA_SOURCE" "$MEDIA_PLAIN_SHA" "$MEDIA_PLAIN_BYTES"
fi

# ── Stage media safely before touching the database ──────────────────────────────
if [ -n "$MEDIA_DIR" ]; then
  [ -f "$MEDIA_SOURCE" ] || { echo "restore: missing media payload" >&2; exit 1; }
  case "$MEDIA_DIR" in /|.|..) echo "restore: invalid media destination" >&2; exit 1 ;; esac
  if [ -L "$MEDIA_DIR" ]; then echo "restore: media destination must not be a symlink" >&2; exit 1; fi
  if [ -e "$MEDIA_DIR" ] && [ ! -d "$MEDIA_DIR" ]; then
    echo "restore: media destination exists and is not a directory" >&2; exit 1
  fi
  MEDIA_PARENT="$(dirname "$MEDIA_DIR")"
  mkdir -p "$MEDIA_PARENT"
  echo "restore: validating and staging media archive"
  python3 - "$MEDIA_SOURCE" <<'PY'
import sys, tarfile
path = sys.argv[1]
count = 0
with tarfile.open(path, "r:gz") as tf:
    for member in tf:
        count += 1
        if count > 200000:
            raise SystemExit("media archive has too many entries")
        name = member.name
        if name.startswith("/") or "\\" in name:
            raise SystemExit("media archive contains unsafe absolute or backslash path")
        parts = [p for p in name.split("/") if p not in ("", ".")]
        if any(p == ".." for p in parts):
            raise SystemExit("media archive contains path traversal")
        if not (member.isdir() or member.isreg()):
            raise SystemExit("media archive contains unsupported link/special file")
PY
  MEDIA_STAGE="$(mktemp -d "$MEDIA_PARENT/.$(basename "$MEDIA_DIR").restore-new.XXXXXX")"
  chmod 700 "$MEDIA_STAGE"
  tar -xzf "$MEDIA_SOURCE" -C "$MEDIA_STAGE"
  chmod -R u+rwX,go-rwx "$MEDIA_STAGE" 2>/dev/null || true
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
# while preserving table grants and all RLS policies/state. Single transaction ensures
# an interrupted/failed restore leaves the previous database state intact.
docker exec -i "$TARGET_CONTAINER" pg_restore -U "$DB_USER" -d "$DB_NAME" \
  --clean --if-exists --no-owner --exit-on-error --single-transaction \
  < "$DB_SOURCE"

# 2. Atomic media swap (old directory retained until the new one is in place).
if [ -n "$MEDIA_DIR" ]; then
  echo "restore: swapping staged media into $MEDIA_DIR"
  if [ -e "$MEDIA_DIR" ]; then
    PREV_MEDIA="$MEDIA_PARENT/.$(basename "$MEDIA_DIR").restore-prev.$$.$RANDOM"
    if [ -e "$PREV_MEDIA" ]; then
      echo "restore: could not allocate a previous-media backup path" >&2; exit 1
    fi
    mv "$MEDIA_DIR" "$PREV_MEDIA"
  fi
  if ! mv "$MEDIA_STAGE" "$MEDIA_DIR"; then
    if [ -n "$PREV_MEDIA" ] && [ -e "$PREV_MEDIA" ] && [ ! -e "$MEDIA_DIR" ]; then
      mv "$PREV_MEDIA" "$MEDIA_DIR" || true
      PREV_MEDIA=""
    fi
    echo "restore: failed to move staged media into place" >&2
    exit 1
  fi
  MEDIA_STAGE=""
  if [ -n "$PREV_MEDIA" ]; then
    rm -rf "$PREV_MEDIA"
    PREV_MEDIA=""
  fi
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
