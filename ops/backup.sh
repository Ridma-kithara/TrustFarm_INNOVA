#!/usr/bin/env bash
# TrustFarm INNOVA logical backup: PostgreSQL custom dump + chat media archive.
# Usage: ops/backup.sh [output-dir]
# Never prints credentials. Restore with ops/restore.sh or rehearse with ops/restore_drill.sh.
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

echo "backup: writing to $OUT"
COMMIT="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"

# 1. Database logical backup (custom format preserves schema, RLS policies, grants, data).
"${DC[@]}" exec -T db sh -ec '
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=6
' > "$OUT/db.dump"

# 2. Chat / conversation media volume archive.
"${DC[@]}" exec -T backend sh -ec '
  mkdir -p /var/lib/trustfarm/media
  tar -C /var/lib/trustfarm/media -czf - .
' > "$OUT/media.tar.gz"

# 3. Migration state recorded in the manifest (no PII / secrets).
MIGRATIONS="$("${DC[@]}" exec -T db sh -ec '
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT coalesce(string_agg(version, '"'"','"'"' ORDER BY version), '"'"''"'"') FROM schema_migrations"
' | tr -d "\r" | tr -d "\n")"

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}';
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}
DB_SHA="$(hash_file "$OUT/db.dump")"
MEDIA_SHA="$(hash_file "$OUT/media.tar.gz")"
DB_BYTES="$(wc -c < "$OUT/db.dump" | tr -d ' ')"
MEDIA_BYTES="$(wc -c < "$OUT/media.tar.gz" | tr -d ' ')"

(
  cd "$OUT"
  printf '%s  %s\n' "$DB_SHA" db.dump
  printf '%s  %s\n' "$MEDIA_SHA" media.tar.gz
) > "$OUT/SHA256SUMS"

python3 - "$OUT/manifest.json" "$STAMP" "$COMMIT" "$DB_SHA" "$MEDIA_SHA" "$DB_BYTES" "$MEDIA_BYTES" "$MIGRATIONS" <<'PY'
import json, sys
path, stamp, commit, db_sha, media_sha, db_bytes, media_bytes, migrations = sys.argv[1:]
with open(path, "w") as fh:
    json.dump({
        "project": "TrustFarm INNOVA",
        "created_at_utc": stamp,
        "git_commit": commit,
        "format": "pg_dump custom + gzip media tar",
        "database": {"file": "db.dump", "bytes": int(db_bytes), "sha256": db_sha},
        "media": {"file": "media.tar.gz", "bytes": int(media_bytes), "sha256": media_sha},
        "migrations": [m for m in migrations.split(",") if m],
        "contains_customer_data": True,
    }, fh, indent=2)
    fh.write("\n")
PY

echo "backup: done"
echo "  db.dump       $DB_BYTES bytes sha256=$DB_SHA"
echo "  media.tar.gz  $MEDIA_BYTES bytes sha256=$MEDIA_SHA"
echo "  manifest      $OUT/manifest.json"
