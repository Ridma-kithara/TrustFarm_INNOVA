#!/usr/bin/env bash
# TrustFarm INNOVA logical backup: PostgreSQL custom dump + chat media archive.
#
# Usage: ops/backup.sh [output-dir]
#
# Optional environment:
#   TRUSTFARM_BACKUP_PASSPHRASE_FILE  Path to a passphrase file (0600). Preferred.
#   TRUSTFARM_BACKUP_PASSPHRASE       Passphrase value (used only if FILE is unset).
#   TRUSTFARM_BACKUP_RETENTION_DAYS   Prune older trustfarm-* dirs under backups/.
#   TRUSTFARM_BACKUP_OFFSITE_CMD      Opt-in shell hook; receives backup dir as $1.
#
# When a passphrase is supplied the payload files and manifest are encrypted
# with the authenticated v2 format (TFBK2: AES-256-CBC with PBKDF2-HMAC-SHA256
# key derivation + independent HMAC-SHA256 encrypt-then-MAC tag, 600k iterations,
# random salt per file; see ops/backup_crypto.py). Plaintext never remains in
# the backup directory. Legacy v1 backups remain restorable with an explicit
# warning and can be upgraded non-destructively with ops/migrate_backup.sh.
# Without a passphrase the backup remains plaintext (legacy v1) and the manifest
# records encrypted=false so restore can make an explicit decision; set
# TRUSTFARM_BACKUP_REQUIRE_ENCRYPTION=1 to refuse unencrypted production backups.
#
# Never prints credentials. No network upload happens unless OFFSITE_CMD is set.
# Restore with ops/restore.sh or rehearse with ops/restore_drill.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

command -v docker >/dev/null 2>&1 || { echo "backup: docker is required" >&2; exit 1; }
DC=(docker compose)
"${DC[@]}" ps --status running --services 2>/dev/null | grep -qx db || {
  echo "backup: the Compose 'db' service is not running" >&2; exit 1;
}
"${DC[@]}" ps --status running --services 2>/dev/null | grep -qx backend || {
  echo "backup: the Compose 'backend' service is not running" >&2; exit 1;
}

umask 077
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${1:-$ROOT/backups/trustfarm-$STAMP}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"

STAGING=""
PASS_TMP=""
cleanup() {
  if [ -n "$STAGING" ]; then rm -rf "$STAGING"; fi
  if [ -n "$PASS_TMP" ]; then rm -f "$PASS_TMP"; fi
  return 0
}
trap cleanup EXIT

# Retention validation happens before we start work so typos never pass silently.
RETENTION_DAYS="${TRUSTFARM_BACKUP_RETENTION_DAYS:-}"
if [ -n "$RETENTION_DAYS" ]; then
  case "$RETENTION_DAYS" in
    ''|*[!0-9]*) echo "backup: TRUSTFARM_BACKUP_RETENTION_DAYS must be a positive integer" >&2; exit 2 ;;
  esac
  [ "$RETENTION_DAYS" -ge 1 ] || { echo "backup: TRUSTFARM_BACKUP_RETENTION_DAYS must be >= 1" >&2; exit 2; }
fi

# Resolve optional encryption credentials without ever printing their contents.
ENCRYPT=0
ENC_ITER="${TRUSTFARM_BACKUP_PBKDF2_ITERATIONS:-600000}"
case "$ENC_ITER" in
  ''|*[!0-9]*) echo "backup: TRUSTFARM_BACKUP_PBKDF2_ITERATIONS must be an integer" >&2; exit 2 ;;
esac
[ "$ENC_ITER" -ge 100000 ] && [ "$ENC_ITER" -le 2000000 ] || {
  echo "backup: TRUSTFARM_BACKUP_PBKDF2_ITERATIONS must be between 100000 and 2000000" >&2; exit 2;
}
PASS_SOURCE=""
command -v python3 >/dev/null 2>&1 || { echo "backup: python3 is required" >&2; exit 1; }
if [ -n "${TRUSTFARM_BACKUP_PASSPHRASE_FILE:-}" ]; then
  command -v openssl >/dev/null 2>&1 || { echo "backup: openssl is required for encryption" >&2; exit 1; }
  [ -r "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" ] || { echo "backup: passphrase file is not readable" >&2; exit 1; }
  [ -s "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" ] || { echo "backup: passphrase file is empty" >&2; exit 1; }
  PASS_LEN="$(python3 - "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" <<'PY'
import sys
with open(sys.argv[1], "rb") as fh:
    print(len(fh.read().split(b"\n", 1)[0]))
PY
)"
  [ "${PASS_LEN:-0}" -ge 16 ] || { echo "backup: passphrase must be at least 16 characters" >&2; exit 1; }
  PASS_SOURCE="$TRUSTFARM_BACKUP_PASSPHRASE_FILE"
  ENCRYPT=1
elif [ -n "${TRUSTFARM_BACKUP_PASSPHRASE:-}" ]; then
  command -v openssl >/dev/null 2>&1 || { echo "backup: openssl is required for encryption" >&2; exit 1; }
  [ "${#TRUSTFARM_BACKUP_PASSPHRASE}" -ge 16 ] || { echo "backup: TRUSTFARM_BACKUP_PASSPHRASE must be at least 16 characters" >&2; exit 1; }
  PASS_TMP="$(mktemp "${TMPDIR:-/tmp}/tf-backup-pass.XXXXXX")"
  chmod 600 "$PASS_TMP"
  printf '%s' "$TRUSTFARM_BACKUP_PASSPHRASE" > "$PASS_TMP"
  PASS_SOURCE="$PASS_TMP"
  ENCRYPT=1
fi
if [ "$ENCRYPT" = "0" ]; then
  if [ "${TRUSTFARM_BACKUP_REQUIRE_ENCRYPTION:-0}" = "1" ]; then
    echo "backup: refusing unencrypted backup because TRUSTFARM_BACKUP_REQUIRE_ENCRYPTION=1" >&2
    exit 1
  fi
  echo "backup: WARNING encryption not enabled (no passphrase configured); backup will contain plaintext data" >&2
fi

echo "backup: writing to $OUT"
COMMIT="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
STAGING="$(mktemp -d "$OUT/.staging.XXXXXX")"

# 1. Database logical backup (custom format preserves schema, RLS policies, grants, data).
"${DC[@]}" exec -T db sh -ec '
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=6
' > "$STAGING/db.dump"

# 2. Chat / conversation media volume archive.
"${DC[@]}" exec -T backend sh -ec '
  mkdir -p /var/lib/trustfarm/media
  tar -C /var/lib/trustfarm/media -czf - .
' > "$STAGING/media.tar.gz"

# 3. Migration state recorded in the manifest (no PII / secrets).
MIGRATIONS="$("${DC[@]}" exec -T db sh -ec '
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT coalesce(string_agg(version, '"'"','"'"' ORDER BY version), '"'"''"'"') FROM schema_migrations"
' | tr -d "\r" | tr -d "\n")"

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}';
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

PLAIN_DB_SHA="$(hash_file "$STAGING/db.dump")"
PLAIN_MEDIA_SHA="$(hash_file "$STAGING/media.tar.gz")"
PLAIN_DB_BYTES="$(wc -c < "$STAGING/db.dump" | tr -d ' ')"
PLAIN_MEDIA_BYTES="$(wc -c < "$STAGING/media.tar.gz" | tr -d ' ')"

ENC_ALGORITHM="null"
if [ "$ENCRYPT" = "1" ]; then
  DB_FILE="db.dump.enc"
  MEDIA_FILE="media.tar.gz.enc"
  echo "backup: encrypting payload and manifest (TFBK2 authenticated AES-256-CBC + HMAC-SHA256, $ENC_ITER iterations)"
  python3 "$ROOT/ops/backup_crypto.py" seal "$STAGING/db.dump" "$OUT/$DB_FILE" \
    --passphrase-file "$PASS_SOURCE" --iterations "$ENC_ITER" >/dev/null
  python3 "$ROOT/ops/backup_crypto.py" seal "$STAGING/media.tar.gz" "$OUT/$MEDIA_FILE" \
    --passphrase-file "$PASS_SOURCE" --iterations "$ENC_ITER" >/dev/null
  ENC_ALGORITHM="{\"envelope\":\"TFBK2\",\"algorithm\":\"AES-256-CBC\",\"kdf\":\"PBKDF2-HMAC-SHA256\",\"iterations\":$ENC_ITER,\"mac\":\"HMAC-SHA256\",\"encrypt_then_mac\":true,\"manifest_encrypted\":true,\"openssl_salt\":true}"
else
  DB_FILE="db.dump"
  MEDIA_FILE="media.tar.gz"
  mv "$STAGING/db.dump" "$OUT/$DB_FILE"
  mv "$STAGING/media.tar.gz" "$OUT/$MEDIA_FILE"
  ENC_ALGORITHM='null'
fi

DB_SHA="$(hash_file "$OUT/$DB_FILE")"
MEDIA_SHA="$(hash_file "$OUT/$MEDIA_FILE")"
DB_BYTES="$(wc -c < "$OUT/$DB_FILE" | tr -d ' ')"
MEDIA_BYTES="$(wc -c < "$OUT/$MEDIA_FILE" | tr -d ' ')"

OFFSITE_STATE="not_configured"
if [ -n "${TRUSTFARM_BACKUP_OFFSITE_CMD:-}" ]; then OFFSITE_STATE="hook_configured"; fi

if [ "$ENCRYPT" = "1" ]; then
  MANIFEST_PLAIN="$STAGING/manifest.json"
else
  MANIFEST_PLAIN="$OUT/manifest.json"
fi
python3 - "$MANIFEST_PLAIN" "$STAMP" "$COMMIT" "$DB_FILE" "$DB_SHA" "$DB_BYTES" \
  "$PLAIN_DB_SHA" "$PLAIN_DB_BYTES" "$MEDIA_FILE" "$MEDIA_SHA" "$MEDIA_BYTES" \
  "$PLAIN_MEDIA_SHA" "$PLAIN_MEDIA_BYTES" "$MIGRATIONS" "$ENCRYPT" "$ENC_ALGORITHM" "$OFFSITE_STATE" <<'PY'
import json, sys
(path, stamp, commit, db_file, db_sha, db_bytes, db_plain_sha, db_plain_bytes,
 media_file, media_sha, media_bytes, media_plain_sha, media_plain_bytes,
 migrations, encrypted, encryption, offsite) = sys.argv[1:]
with open(path, "w") as fh:
    json.dump({
        "project": "TrustFarm INNOVA",
        "created_at_utc": stamp,
        "git_commit": commit,
        "format": "pg_dump custom + gzip media tar",
        "format_version": 2 if encrypted == "1" else 1,
        "encrypted": encrypted == "1",
        "encryption": json.loads(encryption),
        "database": {
            "file": db_file,
            "bytes": int(db_bytes),
            "sha256": db_sha,
            "plaintext_sha256": db_plain_sha,
            "plaintext_bytes": int(db_plain_bytes),
        },
        "media": {
            "file": media_file,
            "bytes": int(media_bytes),
            "sha256": media_sha,
            "plaintext_sha256": media_plain_sha,
            "plaintext_bytes": int(media_plain_bytes),
        },
        "migrations": [m for m in migrations.split(",") if m],
        "contains_customer_data": True,
        "offsite": offsite,
    }, fh, indent=2)
    fh.write("\n")
PY

if [ "$ENCRYPT" = "1" ]; then
  python3 "$ROOT/ops/backup_crypto.py" seal "$STAGING/manifest.json" "$OUT/manifest.json.enc" \
    --passphrase-file "$PASS_SOURCE" --iterations "$ENC_ITER" >/dev/null
fi
rm -rf "$STAGING"
STAGING=""
chmod 600 "$OUT"/* 2>/dev/null || true

if [ "$ENCRYPT" = "1" ]; then
  MANIFEST_SHA="$(hash_file "$OUT/manifest.json.enc")"
  (
    cd "$OUT"
    printf '%s  %s\n' "$DB_SHA" "$DB_FILE"
    printf '%s  %s\n' "$MEDIA_SHA" "$MEDIA_FILE"
    printf '%s  %s\n' "$MANIFEST_SHA" "manifest.json.enc"
  ) > "$OUT/SHA256SUMS"
else
  (
    cd "$OUT"
    printf '%s  %s\n' "$DB_SHA" "$DB_FILE"
    printf '%s  %s\n' "$MEDIA_SHA" "$MEDIA_FILE"
  ) > "$OUT/SHA256SUMS"
fi

# 4. Optional opt-in offsite hook (never runs or uploads unless explicitly configured).
if [ -n "${TRUSTFARM_BACKUP_OFFSITE_CMD:-}" ]; then
  echo "backup: running configured offsite hook"
  if ! bash -c "$TRUSTFARM_BACKUP_OFFSITE_CMD" _ "$OUT"; then
    echo "backup: ERROR offsite hook failed; local backup retained at $OUT" >&2
    exit 1
  fi
  echo "backup: offsite hook completed"
else
  echo "backup: offsite upload not configured (skipped; no network calls made)"
fi

# 5. Optional retention pruning for default backups directory.
if [ -n "$RETENTION_DAYS" ]; then
  if [ -d "$ROOT/backups" ]; then
    echo "backup: pruning trustfarm-* backups older than ${RETENTION_DAYS}d under backups/"
    find "$ROOT/backups" -mindepth 1 -maxdepth 1 -type d -name 'trustfarm-*' \
      -mtime "+$RETENTION_DAYS" ! -path "$OUT" -exec rm -rf {} + 2>/dev/null || true
  fi
fi

echo "backup: done"
echo "  $DB_FILE       $DB_BYTES bytes sha256=$DB_SHA"
echo "  $MEDIA_FILE  $MEDIA_BYTES bytes sha256=$MEDIA_SHA"
if [ "$ENCRYPT" = "1" ]; then
  echo "  manifest      $OUT/manifest.json.enc (encrypted + authenticated)"
  echo "  encryption    TFBK2 AES-256-CBC + HMAC-SHA256 (encrypt-then-MAC, $ENC_ITER iterations)"
else
  echo "  manifest      $OUT/manifest.json"
  echo "  encryption    disabled (plaintext legacy format; configure a passphrase)"
fi
