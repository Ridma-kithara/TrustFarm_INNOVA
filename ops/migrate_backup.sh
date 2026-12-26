#!/usr/bin/env bash
# Non-destructively migrate a legacy TrustFarm backup (v1 plaintext or legacy
# AES-256-CBC encrypted) into the authenticated v2 format (TFBK2 encrypt-then-MAC
# envelopes + encrypted manifest).
#
# Usage:
#   ops/migrate_backup.sh <legacy-backup-dir> <new-output-dir>
#
# Requirements:
#   - <new-output-dir> must not already exist (the original backup is never touched).
#   - TRUSTFARM_BACKUP_PASSPHRASE_FILE (mode 0600) or TRUSTFARM_BACKUP_PASSPHRASE.
#     For legacy encrypted backups the passphrase must be the original backup passphrase.
#   - Optional TRUSTFARM_BACKUP_PBKDF2_ITERATIONS (default 600000, 100000..2000000).
#
# The migrated backup is authenticated, verified by reopening its envelopes into a
# temporary directory and comparing plaintext hashes before the output directory is
# published (atomic rename). Nothing in the source directory is modified or deleted.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="${1:-}"; OUT="${2:-}"
if [ -z "$SRC" ] || [ -z "$OUT" ] || [ ! -d "$SRC" ]; then
  echo "usage: ops/migrate_backup.sh <legacy-backup-dir> <new-output-dir>" >&2
  exit 2
fi
SRC="$(cd "$SRC" && pwd)"
if [ -e "$OUT" ]; then
  echo "migrate: refusing to overwrite existing output directory '$OUT'" >&2
  exit 1
fi
OUT_PARENT="$(dirname "$OUT")"
mkdir -p "$OUT_PARENT"
OUT_PARENT="$(cd "$OUT_PARENT" && pwd)"
OUT="$OUT_PARENT/$(basename "$OUT")"
[ "$OUT" != "$SRC" ] || { echo "migrate: output must differ from source" >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "migrate: python3 is required" >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "migrate: openssl is required" >&2; exit 1; }

if [ -f "$SRC/manifest.json.enc" ]; then
  echo "migrate: source already has an authenticated encrypted manifest; nothing to migrate" >&2
  exit 1
fi
[ -f "$SRC/SHA256SUMS" ] || { echo "migrate: source is missing SHA256SUMS" >&2; exit 1; }

ENC_ITER="${TRUSTFARM_BACKUP_PBKDF2_ITERATIONS:-600000}"
case "$ENC_ITER" in ''|*[!0-9]*) echo "migrate: invalid iteration count" >&2; exit 2 ;; esac
[ "$ENC_ITER" -ge 100000 ] && [ "$ENC_ITER" -le 2000000 ] || {
  echo "migrate: iteration count must be between 100000 and 2000000" >&2; exit 2;
}

umask 077
PASS_TMP=""
WORK=""
NEW_STAGE=""
cleanup() {
  [ -n "$PASS_TMP" ] && rm -f "$PASS_TMP"
  [ -n "$WORK" ] && rm -rf "$WORK"
  [ -n "$NEW_STAGE" ] && rm -rf "$NEW_STAGE"
  return 0
}
trap cleanup EXIT

PASS_SOURCE=""
if [ -n "${TRUSTFARM_BACKUP_PASSPHRASE_FILE:-}" ]; then
  [ -r "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" ] && [ -s "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" ] || {
    echo "migrate: backup passphrase file is missing or empty" >&2; exit 1;
  }
  python3 - "$TRUSTFARM_BACKUP_PASSPHRASE_FILE" <<'PY' || { echo "migrate: passphrase file must be mode 0600" >&2; exit 1; }
import os, stat, sys
st = os.stat(sys.argv[1])
if not stat.S_ISREG(st.st_mode) or (stat.S_IMODE(st.st_mode) & 0o077):
    raise SystemExit(1)
PY
  PASS_SOURCE="$TRUSTFARM_BACKUP_PASSPHRASE_FILE"
elif [ -n "${TRUSTFARM_BACKUP_PASSPHRASE:-}" ]; then
  [ "${#TRUSTFARM_BACKUP_PASSPHRASE}" -ge 16 ] || { echo "migrate: passphrase must be at least 16 characters" >&2; exit 1; }
  PASS_TMP="$(mktemp "${TMPDIR:-/tmp}/tf-migrate-pass.XXXXXX")"
  chmod 600 "$PASS_TMP"
  printf '%s' "$TRUSTFARM_BACKUP_PASSPHRASE" > "$PASS_TMP"
  PASS_SOURCE="$PASS_TMP"
else
  echo "migrate: set TRUSTFARM_BACKUP_PASSPHRASE_FILE (or TRUSTFARM_BACKUP_PASSPHRASE) for the new authenticated backup" >&2
  exit 1
fi

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}';
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

echo "migrate: verifying legacy source checksums (source is read-only)"
if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$SRC" && sha256sum -c SHA256SUMS ) >/dev/null
else
  ( cd "$SRC" && shasum -a 256 -c SHA256SUMS ) >/dev/null
fi

MANIFEST_VALUES="$(python3 - "$SRC/manifest.json" <<'PY'
import json, os, re, sys
path = sys.argv[1]
if os.path.exists(path):
    try:
        with open(path) as fh:
            m = json.load(fh)
    except Exception:
        raise SystemExit("invalid legacy manifest")
    if not isinstance(m, dict):
        raise SystemExit("invalid legacy manifest")
    if int(m.get("format_version") or 1) >= 2:
        raise SystemExit("migrate only supports legacy v1 backups")
    db = m.get("database") or {}
    media = m.get("media") or {}
    enc = m.get("encryption") or {}
    stamp = str(m.get("created_at_utc") or "")
    commit = str(m.get("git_commit") or "unknown")
    migrations = ",".join(str(x) for x in (m.get("migrations") or []))
    encrypted = "true" if m.get("encrypted") is True else "false"
else:
    db = {}; media = {}; enc = {}
    stamp = ""; commit = "unknown"; migrations = ""
    encrypted = "false"
def safe_name(value, fallback):
    value = value if isinstance(value, str) and value else fallback
    if "/" in value or "\\" in value or value.startswith("."):
        raise SystemExit("invalid legacy manifest file reference")
    return value
def sha(value):
    value = value if isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) else ""
    return value
def size(value):
    return str(value) if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else ""
vals = [
    safe_name(db.get("file"), "db.dump"),
    safe_name(media.get("file"), "media.tar.gz"),
    encrypted,
    str(int(enc.get("iterations") or 200000)),
    sha(db.get("plaintext_sha256")),
    size(db.get("plaintext_bytes")),
    sha(media.get("plaintext_sha256")),
    size(media.get("plaintext_bytes")),
    stamp, commit, migrations,
]
for v in vals:
    if "\n" in v or "\r" in v:
        raise SystemExit("invalid legacy manifest value")
    print(v)
PY
)" || { echo "migrate: legacy manifest validation failed" >&2; exit 1; }
{
  IFS= read -r DB_FILE
  IFS= read -r MEDIA_FILE
  IFS= read -r ENCRYPTED
  IFS= read -r LEGACY_ITER
  IFS= read -r DB_PLAIN_SHA
  IFS= read -r DB_PLAIN_BYTES
  IFS= read -r MEDIA_PLAIN_SHA
  IFS= read -r MEDIA_PLAIN_BYTES
  IFS= read -r LEGACY_STAMP
  IFS= read -r LEGACY_COMMIT
  IFS= read -r MIGRATIONS
} <<< "$MANIFEST_VALUES"
[ -f "$SRC/$DB_FILE" ] || { echo "migrate: source database payload is missing" >&2; exit 1; }
[ -f "$SRC/$MEDIA_FILE" ] || { echo "migrate: source media payload is missing" >&2; exit 1; }
case "$LEGACY_ITER" in ''|*[!0-9]*) echo "migrate: invalid legacy iteration count" >&2; exit 1 ;; esac

WORK="$(mktemp -d "${TMPDIR:-/tmp}/tf-migrate.XXXXXX")"
chmod 700 "$WORK"
DB_SOURCE="$SRC/$DB_FILE"
MEDIA_SOURCE="$SRC/$MEDIA_FILE"
if [ "$ENCRYPTED" = "true" ]; then
  echo "migrate: decrypting legacy AES-256-CBC source into private temporary directory"
  openssl enc -d -aes-256-cbc -salt -pbkdf2 -iter "$LEGACY_ITER" -md sha256 \
    -in "$SRC/$DB_FILE" -out "$WORK/db.dump" -pass "file:$PASS_SOURCE"
  openssl enc -d -aes-256-cbc -salt -pbkdf2 -iter "$LEGACY_ITER" -md sha256 \
    -in "$SRC/$MEDIA_FILE" -out "$WORK/media.tar.gz" -pass "file:$PASS_SOURCE"
  DB_SOURCE="$WORK/db.dump"
  MEDIA_SOURCE="$WORK/media.tar.gz"
fi
if [ -n "$DB_PLAIN_SHA" ]; then
  [ "$(hash_file "$DB_SOURCE")" = "$DB_PLAIN_SHA" ] || { echo "migrate: legacy database plaintext hash mismatch" >&2; exit 1; }
fi
if [ -n "$MEDIA_PLAIN_SHA" ]; then
  [ "$(hash_file "$MEDIA_SOURCE")" = "$MEDIA_PLAIN_SHA" ] || { echo "migrate: legacy media plaintext hash mismatch" >&2; exit 1; }
fi
if [ -n "$DB_PLAIN_BYTES" ]; then
  [ "$(wc -c < "$DB_SOURCE" | tr -d ' ')" = "$DB_PLAIN_BYTES" ] || { echo "migrate: legacy database plaintext size mismatch" >&2; exit 1; }
fi
if [ -n "$MEDIA_PLAIN_BYTES" ]; then
  [ "$(wc -c < "$MEDIA_SOURCE" | tr -d ' ')" = "$MEDIA_PLAIN_BYTES" ] || { echo "migrate: legacy media plaintext size mismatch" >&2; exit 1; }
fi
PLAIN_DB_SHA="$(hash_file "$DB_SOURCE")"
PLAIN_DB_BYTES="$(wc -c < "$DB_SOURCE" | tr -d ' ')"
PLAIN_MEDIA_SHA="$(hash_file "$MEDIA_SOURCE")"
PLAIN_MEDIA_BYTES="$(wc -c < "$MEDIA_SOURCE" | tr -d ' ')"

NEW_STAGE="$(mktemp -d "$OUT_PARENT/.tfmigrate-XXXXXX")"
chmod 700 "$NEW_STAGE"
echo "migrate: sealing payloads and manifest with TFBK2 (AES-256-CBC + HMAC-SHA256, $ENC_ITER iterations)"
python3 "$ROOT/ops/backup_crypto.py" seal "$DB_SOURCE" "$NEW_STAGE/db.dump.enc" \
  --passphrase-file "$PASS_SOURCE" --iterations "$ENC_ITER" >/dev/null
python3 "$ROOT/ops/backup_crypto.py" seal "$MEDIA_SOURCE" "$NEW_STAGE/media.tar.gz.enc" \
  --passphrase-file "$PASS_SOURCE" --iterations "$ENC_ITER" >/dev/null
NEW_DB_SHA="$(hash_file "$NEW_STAGE/db.dump.enc")"
NEW_DB_BYTES="$(wc -c < "$NEW_STAGE/db.dump.enc" | tr -d ' ')"
NEW_MEDIA_SHA="$(hash_file "$NEW_STAGE/media.tar.gz.enc")"
NEW_MEDIA_BYTES="$(wc -c < "$NEW_STAGE/media.tar.gz.enc" | tr -d ' ')"
NEW_STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ENC_ALGORITHM="{\"envelope\":\"TFBK2\",\"algorithm\":\"AES-256-CBC\",\"kdf\":\"PBKDF2-HMAC-SHA256\",\"iterations\":$ENC_ITER,\"mac\":\"HMAC-SHA256\",\"encrypt_then_mac\":true,\"manifest_encrypted\":true,\"openssl_salt\":true}"
python3 - "$NEW_STAGE/manifest.json" "$NEW_STAMP" "$LEGACY_COMMIT" "$NEW_DB_SHA" "$NEW_DB_BYTES" \
  "$PLAIN_DB_SHA" "$PLAIN_DB_BYTES" "$NEW_MEDIA_SHA" "$NEW_MEDIA_BYTES" "$PLAIN_MEDIA_SHA" \
  "$PLAIN_MEDIA_BYTES" "$MIGRATIONS" "$ENC_ALGORITHM" "$LEGACY_STAMP" <<'PY'
import json, sys
(path, stamp, commit, db_sha, db_bytes, db_plain_sha, db_plain_bytes,
 media_sha, media_bytes, media_plain_sha, media_plain_bytes, migrations,
 encryption, legacy_stamp) = sys.argv[1:]
with open(path, "w") as fh:
    json.dump({
        "project": "TrustFarm INNOVA",
        "created_at_utc": stamp,
        "git_commit": commit,
        "format": "pg_dump custom + gzip media tar",
        "format_version": 2,
        "encrypted": True,
        "encryption": json.loads(encryption),
        "database": {
            "file": "db.dump.enc",
            "bytes": int(db_bytes),
            "sha256": db_sha,
            "plaintext_sha256": db_plain_sha,
            "plaintext_bytes": int(db_plain_bytes),
        },
        "media": {
            "file": "media.tar.gz.enc",
            "bytes": int(media_bytes),
            "sha256": media_sha,
            "plaintext_sha256": media_plain_sha,
            "plaintext_bytes": int(media_plain_bytes),
        },
        "migrations": [m for m in migrations.split(",") if m],
        "contains_customer_data": True,
        "offsite": "not_configured",
        "migrated_from_legacy_at_utc": stamp,
        "legacy_created_at_utc": legacy_stamp or None,
    }, fh, indent=2)
    fh.write("\n")
PY
python3 "$ROOT/ops/backup_crypto.py" seal "$NEW_STAGE/manifest.json" "$NEW_STAGE/manifest.json.enc" \
  --passphrase-file "$PASS_SOURCE" --iterations "$ENC_ITER" >/dev/null
rm -f "$NEW_STAGE/manifest.json"
NEW_MANIFEST_SHA="$(hash_file "$NEW_STAGE/manifest.json.enc")"
(
  cd "$NEW_STAGE"
  printf '%s  %s\n' "$NEW_DB_SHA" "db.dump.enc"
  printf '%s  %s\n' "$NEW_MEDIA_SHA" "media.tar.gz.enc"
  printf '%s  %s\n' "$NEW_MANIFEST_SHA" "manifest.json.enc"
) > "$NEW_STAGE/SHA256SUMS"
chmod 600 "$NEW_STAGE"/*

echo "migrate: verifying migrated backup by authenticated reopen"
VERIFY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tf-migrate-verify.XXXXXX")"
chmod 700 "$VERIFY_DIR"
python3 "$ROOT/ops/backup_crypto.py" open "$NEW_STAGE/manifest.json.enc" "$VERIFY_DIR/manifest.json" \
  --passphrase-file "$PASS_SOURCE" >/dev/null
python3 "$ROOT/ops/backup_crypto.py" open "$NEW_STAGE/db.dump.enc" "$VERIFY_DIR/db.dump" \
  --passphrase-file "$PASS_SOURCE" >/dev/null
python3 "$ROOT/ops/backup_crypto.py" open "$NEW_STAGE/media.tar.gz.enc" "$VERIFY_DIR/media.tar.gz" \
  --passphrase-file "$PASS_SOURCE" >/dev/null
[ "$(hash_file "$VERIFY_DIR/db.dump")" = "$PLAIN_DB_SHA" ] || { rm -rf "$VERIFY_DIR"; echo "migrate: reopened database hash mismatch" >&2; exit 1; }
[ "$(hash_file "$VERIFY_DIR/media.tar.gz")" = "$PLAIN_MEDIA_SHA" ] || { rm -rf "$VERIFY_DIR"; echo "migrate: reopened media hash mismatch" >&2; exit 1; }
rm -rf "$VERIFY_DIR"

if [ -e "$OUT" ]; then
  echo "migrate: output directory appeared while migrating; refusing to overwrite" >&2
  exit 1
fi
mv "$NEW_STAGE" "$OUT"
NEW_STAGE=""
echo "migrate: done — authenticated backup written to $OUT; original source left untouched at $SRC"
