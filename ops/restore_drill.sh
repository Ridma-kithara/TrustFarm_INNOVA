#!/usr/bin/env bash
# Rehearse backup + restore into a disposable PostgreSQL container and temporary media dir.
# Never touches the live Compose volume. Writes evidence to docs/evidence/restore-drill.json.
# Usage: ops/restore_drill.sh [--keep-backup]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
KEEP=0
[ "${1:-}" = "--keep-backup" ] && KEEP=1

command -v docker >/dev/null 2>&1 || { echo "drill: docker is required" >&2; exit 1; }
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SUFFIX="$(LC_ALL=C tr -dc 'a-z0-9' </dev/urandom | head -c 6 || true)"
NAME="tf-restore-drill-$(printf %s "$STAMP" | tr "[:upper:]" "[:lower:]")-${SUFFIX:-x}"
BACKUP_DIR="$ROOT/backups/drill-$NAME"
MEDIA_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tf-restore-media.XXXXXX")"
EVIDENCE_DIR="$ROOT/docs/evidence"
mkdir -p "$EVIDENCE_DIR"

cleanup() {
  docker rm -f -v "$NAME" >/dev/null 2>&1 || true
  rm -rf "$MEDIA_DIR"
  if [ "$KEEP" = "0" ]; then rm -rf "$BACKUP_DIR"; fi
}
trap cleanup EXIT

echo "drill: 1/5 taking backup"
ops/backup.sh "$BACKUP_DIR" >/dev/null

echo "drill: 2/5 starting disposable postgres container $NAME"
TMP_PW="$(openssl rand -hex 18 2>/dev/null || date +%s%N)"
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

echo "drill: 3/5 restoring backup into disposable database"
ops/restore.sh "$BACKUP_DIR" --target-container "$NAME" --db-user trustfarm --db-name trustfarm --media-dir "$MEDIA_DIR" >/dev/null

echo "drill: 4/5 comparing source vs restored rows and media"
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

echo "drill: 5/5 writing evidence"
python3 - "$EVIDENCE_DIR/restore-drill.json" "$STAMP" "$BACKUP_DIR/manifest.json" "$MEDIA_FILES" "$MEDIA_BYTES" "$RLS_COUNT" "$POLICY_COUNT" "$MIGRATIONS" "$SRC_COUNTS" <<'PY'
import json, sys
out, stamp, manifest_path, media_files, media_bytes, rls, policies, migrations, counts = sys.argv[1:]
manifest = json.load(open(manifest_path))
rows = {}
for line in counts.strip().splitlines():
    k, v = line.split("|")
    rows[k] = int(v)
with open(out, "w") as fh:
    json.dump({
        "status": "passed",
        "executed_at_utc": stamp,
        "environment": "disposable local postgres:16 container + temporary media directory (no live volume touched)",
        "backup_manifest": manifest,
        "restored_database": {
            "row_counts": rows,
            "rls_enabled_tables": int(rls),
            "rls_policies": int(policies),
            "migrations": migrations.split(",") if migrations else [],
        },
        "restored_media": {"files": int(media_files), "bytes": int(media_bytes)},
        "source_and_restore_counts_match": True,
        "scope_notes": [
            "Logical pg_dump/pg_restore drill only; WAL archiving / point-in-time recovery is not configured.",
            "Production RPO/RTO targets remain owner decisions and require off-host encrypted storage, monitoring and scheduled execution."
        ],
    }, fh, indent=2)
    fh.write("\n")
PY

echo "drill: PASSED — evidence written to docs/evidence/restore-drill.json"
cat "$EVIDENCE_DIR/restore-drill.json" | python3 -c "import json,sys; d=json.load(sys.stdin); print('  status:', d['status']); print('  rows:', json.dumps(d['restored_database']['row_counts'])); print('  rls:', d['restored_database']['rls_enabled_tables'], 'tables /', d['restored_database']['rls_policies'], 'policies'); print('  media files:', d['restored_media']['files'], 'bytes:', d['restored_media']['bytes'])"
