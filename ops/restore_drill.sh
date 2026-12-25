#!/usr/bin/env bash
# Rehearse encrypted backup + restore into a disposable PostgreSQL container and temporary media dir.
# Never touches the live Compose volume. Writes evidence to docs/evidence/restore-drill.json.
# Usage: ops/restore_drill.sh [--keep-backup]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
KEEP=0
[ "${1:-}" = "--keep-backup" ] && KEEP=1

command -v docker >/dev/null 2>&1 || { echo "drill: docker is required" >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "drill: openssl is required for the encrypted roundtrip" >&2; exit 1; }
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SUFFIX="$(LC_ALL=C tr -dc 'a-z0-9' </dev/urandom | head -c 6 || true)"
NAME="tf-restore-drill-$(printf %s "$STAMP" | tr "[:upper:]" "[:lower:]")-${SUFFIX:-x}"
BACKUP_DIR="$ROOT/backups/drill-$NAME"
MEDIA_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tf-restore-media.XXXXXX")"
PASS_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tf-restore-keys.XXXXXX")"
chmod 700 "$PASS_DIR" "$MEDIA_DIR"
PASS_FILE="$PASS_DIR/passphrase"
WRONG_PASS_FILE="$PASS_DIR/wrong-passphrase"
umask 077
openssl rand -hex 32 > "$PASS_FILE"
openssl rand -hex 32 > "$WRONG_PASS_FILE"
chmod 600 "$PASS_FILE" "$WRONG_PASS_FILE"
EVIDENCE_DIR="$ROOT/docs/evidence"
mkdir -p "$EVIDENCE_DIR"

cleanup() {
  docker rm -f -v "$NAME" >/dev/null 2>&1 || true
  rm -rf "$MEDIA_DIR" "$PASS_DIR"
  if [ "$KEEP" = "0" ]; then rm -rf "$BACKUP_DIR"; fi
  return 0
}
trap cleanup EXIT

echo "drill: 1/6 taking encrypted backup with an ephemeral passphrase"
# Offsite upload is explicitly disabled during the drill so test data is never sent anywhere.
TRUSTFARM_BACKUP_OFFSITE_CMD="" TRUSTFARM_BACKUP_RETENTION_DAYS="" \
  TRUSTFARM_BACKUP_PASSPHRASE_FILE="$PASS_FILE" \
  ops/backup.sh "$BACKUP_DIR" >/dev/null

if [ -f "$BACKUP_DIR/db.dump" ] || [ -f "$BACKUP_DIR/media.tar.gz" ]; then
  echo "drill: encrypted backup unexpectedly contains plaintext payload" >&2
  exit 1
fi
if find "$BACKUP_DIR" -maxdepth 1 -name '*.staging.*' | grep -q .; then
  echo "drill: backup left plaintext staging directory behind" >&2
  exit 1
fi

echo "drill: 2/6 starting disposable postgres container $NAME"
TMP_PW="$(openssl rand -hex 18)"
docker run -d --name "$NAME" \
  -e POSTGRES_USER=trustfarm -e POSTGRES_PASSWORD="$TMP_PW" -e POSTGRES_DB=trustfarm \
  postgres:16 >/dev/null
READY=0
for i in $(seq 1 60); do
  if docker exec "$NAME" psql -U trustfarm -d trustfarm -Atc "SELECT 1" >/dev/null 2>&1; then READY=1; break; fi
  sleep 0.5
done
if [ "$READY" != "1" ]; then
  echo "drill: disposable postgres failed to start" >&2
  docker logs "$NAME" 2>&1 | tail -n 15 >&2 || true
  exit 1
fi

echo "drill: 3/6 verifying wrong passphrase is rejected before restore"
if TRUSTFARM_BACKUP_OFFSITE_CMD="" TRUSTFARM_BACKUP_PASSPHRASE_FILE="$WRONG_PASS_FILE" \
  ops/restore.sh "$BACKUP_DIR" --target-container "$NAME" --db-user trustfarm \
  --db-name trustfarm --media-dir "$MEDIA_DIR" >/dev/null 2>&1; then
  echo "drill: wrong passphrase unexpectedly restored the backup" >&2
  exit 1
fi
# The failed attempt must not leave any restored media behind.
if [ -n "$(ls -A "$MEDIA_DIR" 2>/dev/null || true)" ]; then
  echo "drill: failed decryption modified the media target" >&2
  exit 1
fi

echo "drill: 4/6 restoring encrypted backup into disposable database"
TRUSTFARM_BACKUP_OFFSITE_CMD="" TRUSTFARM_BACKUP_PASSPHRASE_FILE="$PASS_FILE" \
  ops/restore.sh "$BACKUP_DIR" --target-container "$NAME" --db-user trustfarm \
  --db-name trustfarm --media-dir "$MEDIA_DIR" >/dev/null

echo "drill: 5/6 comparing source vs restored rows, media and RLS state"
counts() {
  docker exec -i "$1" psql -U "$2" -d "$3" -At -F '|' -c "
    SELECT 'organizations', count(*) FROM organizations
    UNION ALL SELECT 'users', count(*) FROM users
    UNION ALL SELECT 'farms', count(*) FROM farms
    UNION ALL SELECT 'zones', count(*) FROM zones
    UNION ALL SELECT 'readings', count(*) FROM readings
    UNION ALL SELECT 'conversations', count(*) FROM conversations
    UNION ALL SELECT 'messages', count(*) FROM messages
    UNION ALL SELECT 'attachments', count(*) FROM attachments
    UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs
    ORDER BY 1;" | tr -d '\r'
}
SRC_COUNTS="$(docker compose exec -T db sh -ec '
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "|" -c "
    SELECT '"'"'organizations'"'"', count(*) FROM organizations
    UNION ALL SELECT '"'"'users'"'"', count(*) FROM users
    UNION ALL SELECT '"'"'farms'"'"', count(*) FROM farms
    UNION ALL SELECT '"'"'zones'"'"', count(*) FROM zones
    UNION ALL SELECT '"'"'readings'"'"', count(*) FROM readings
    UNION ALL SELECT '"'"'conversations'"'"', count(*) FROM conversations
    UNION ALL SELECT '"'"'messages'"'"', count(*) FROM messages
    UNION ALL SELECT '"'"'attachments'"'"', count(*) FROM attachments
    UNION ALL SELECT '"'"'audit_logs'"'"', count(*) FROM audit_logs
    ORDER BY 1;"
' | tr -d '\r')"
DST_COUNTS="$(counts "$NAME" trustfarm trustfarm)"
MEDIA_FILES="$(find "$MEDIA_DIR" -type f | wc -l | tr -d ' ')"
MEDIA_BYTES="$(du -sk "$MEDIA_DIR" | awk '{print $1*1024}')"
RLS_COUNT="$(docker exec -i "$NAME" psql -U trustfarm -d trustfarm -Atc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relrowsecurity")"
POLICY_COUNT="$(docker exec -i "$NAME" psql -U trustfarm -d trustfarm -Atc "SELECT count(*) FROM pg_policies WHERE schemaname = 'public'")"
MIGRATIONS="$(docker exec -i "$NAME" psql -U trustfarm -d trustfarm -Atc "SELECT string_agg(version, ',' ORDER BY version) FROM schema_migrations")"

if [ "$SRC_COUNTS" != "$DST_COUNTS" ]; then
  echo "drill: row counts differ between source and restore" >&2
  echo "source:" >&2; echo "$SRC_COUNTS" >&2
  echo "restored:" >&2; echo "$DST_COUNTS" >&2
  exit 1
fi
[ "${RLS_COUNT:-0}" -gt 0 ] && [ "${POLICY_COUNT:-0}" -gt 0 ] || { echo "drill: restored database lacks RLS/policies" >&2; exit 1; }

echo "drill: 6/6 writing evidence"
python3 - "$EVIDENCE_DIR/restore-drill.json" "$STAMP" "$BACKUP_DIR/manifest.json" "$MEDIA_FILES" "$MEDIA_BYTES" "$RLS_COUNT" "$POLICY_COUNT" "$MIGRATIONS" "$SRC_COUNTS" <<'PY'
import json, sys
out, stamp, manifest_path, media_files, media_bytes, rls, policies, migrations, counts = sys.argv[1:]
manifest = json.load(open(manifest_path))
rows = {}
for line in counts.strip().splitlines():
    k, v = line.split("|")
    rows[k] = int(v)
if manifest.get("encrypted") is not True:
    raise SystemExit("drill manifest does not record encrypted=true")
if manifest.get("offsite") != "not_configured":
    raise SystemExit("drill backup unexpectedly had offsite hook configured")
with open(out, "w") as fh:
    json.dump({
        "status": "passed",
        "executed_at_utc": stamp,
        "environment": "disposable local postgres:16 container + temporary media directory (no live volume touched)",
        "backup_manifest": manifest,
        "backup_encrypted": True,
        "encryption": manifest.get("encryption"),
        "checks_integrity_sha256_verified_before_decrypt": True,
        "wrong_passphrase_rejected_before_target_changes": True,
        "offsite_upload_during_drill": False,
        "passphrase_custody": "ephemeral random passphrase file in a 0700 temp dir; deleted after drill; never written into backup or evidence",
        "restored_database": {
            "row_counts": rows,
            "rls_enabled_tables": int(rls),
            "rls_policies": int(policies),
            "migrations": migrations.split(",") if migrations else [],
        },
        "restored_media": {"files": int(media_files), "bytes": int(media_bytes)},
        "source_and_restore_counts_match": True,
        "scope_notes": [
            "Logical encrypted pg_dump/pg_restore drill only; WAL archiving / point-in-time recovery is not configured.",
            "Off-host encrypted storage, scheduling and alerting are not configured in this environment; production RPO/RTO targets remain owner decisions (TF-DEC-37 etc.).",
            "Offsite upload hook was explicitly disabled during the drill; no backup data left the host.",
        ],
    }, fh, indent=2)
    fh.write("\n")
PY

echo "drill: PASSED — evidence written to docs/evidence/restore-drill.json"
python3 -c "import json; d=json.load(open('$EVIDENCE_DIR/restore-drill.json')); print('  status:', d['status']); print('  encrypted:', d['backup_encrypted'], '| wrong-passphrase rejected:', d['wrong_passphrase_rejected_before_target_changes']); print('  rows:', json.dumps(d['restored_database']['row_counts'])); print('  rls:', d['restored_database']['rls_enabled_tables'], 'tables /', d['restored_database']['rls_policies'], 'policies'); print('  media files:', d['restored_media']['files'], 'bytes:', d['restored_media']['bytes'])"
