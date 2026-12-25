#!/usr/bin/env bash
# Clean-database migration + runtime verification against a disposable PostgreSQL 16 container.
# Never touches the live Compose database or volumes. Requires the final backend/migrate images
# and the Compose network to exist. Prints evidence only; never prints passwords.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

command -v docker >/dev/null 2>&1 || { echo "clean-db: docker is required" >&2; exit 1; }
NETWORK="${TRUSTFARM_COMPOSE_NETWORK:-trustfarm_innova2026_default}"
docker network inspect "$NETWORK" >/dev/null 2>&1 || {
  echo "clean-db: compose network '$NETWORK' not found; start the stack once first" >&2; exit 1; }

SUFFIX="$(date -u +%H%M%S)-$$"
DB_NAME="tf-clean-mig-$SUFFIX"
APP_NAME="tf-clean-backend-$SUFFIX"
PG_PW="$(openssl rand -hex 16)"
APP_PW="$(openssl rand -hex 16)"
ADMIN_PW="$(openssl rand -hex 14)"
JWT="$(openssl rand -hex 32)"
ADMIN_EMAIL="clean-admin@trustfarm-qa.com"
OWNER_URL="postgresql+psycopg2://trustfarm:${PG_PW}@${DB_NAME}:5432/trustfarm"
APP_URL="postgresql+psycopg2://tf_app:${APP_PW}@${DB_NAME}:5432/trustfarm"

cleanup() {
  docker rm -f -v "$APP_NAME" >/dev/null 2>&1 || true
  docker rm -f -v "$DB_NAME" >/dev/null 2>&1 || true
  return 0
}
trap cleanup EXIT

echo "== starting disposable postgres:16 ($DB_NAME) on $NETWORK =="
docker run -d --name "$DB_NAME" --network "$NETWORK" \
  -e POSTGRES_USER=trustfarm -e POSTGRES_PASSWORD="$PG_PW" -e POSTGRES_DB=trustfarm \
  postgres:16 >/dev/null
READY=0
for _ in $(seq 1 60); do
  if docker exec "$DB_NAME" pg_isready -U trustfarm -d trustfarm >/dev/null 2>&1; then READY=1; break; fi
  sleep 0.5
done
[ "$READY" = "1" ] || { echo "clean-db: disposable postgres failed to become ready" >&2; exit 1; }

echo "== migration run 1 (fresh DB, final migrate image) =="
docker compose run --rm --no-deps \
  -e MIGRATION_DATABASE_URL="$OWNER_URL" -e DATABASE_URL="$APP_URL" \
  -e APP_DB_PASSWORD="$APP_PW" migrate 2>&1 \
  | grep -E "Applying migration|Applied:" \
  | sed "s/Applied: \['/Applied: /; s/'\]\$//; s/', '/ /g" || true

echo "== migration run 2 (idempotency) =="
docker compose run --rm --no-deps \
  -e MIGRATION_DATABASE_URL="$OWNER_URL" -e DATABASE_URL="$APP_URL" \
  -e APP_DB_PASSWORD="$APP_PW" migrate 2>&1 \
  | grep -E "Applying migration|Applied:" \
  | sed "s/Applied: \['/Applied: /; s/'\]\$//; s/', '/ /g" || true

PSQL=(docker exec "$DB_NAME" psql -U trustfarm -d trustfarm -At -F '|')
echo "== schema / RLS / role inspection =="
echo "migrations|$("${PSQL[@]}" -c "SELECT string_agg(version, ',' ORDER BY version) FROM schema_migrations")"
echo "public_tables|$("${PSQL[@]}" -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'")"
echo "rls_enabled|$("${PSQL[@]}" -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity")"
echo "rls_forced|$("${PSQL[@]}" -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relforcerowsecurity")"
echo "policies|$("${PSQL[@]}" -c "SELECT count(*) FROM pg_policies WHERE schemaname='public'")"
echo "organizations|$("${PSQL[@]}" -c "SELECT string_agg(slug, ',' ORDER BY slug) FROM organizations")"
echo "tf_app_flags|$("${PSQL[@]}" -c "SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolcanlogin FROM pg_roles WHERE rolname='tf_app'")"
echo "unforced_rls_tables|$("${PSQL[@]}" -c "SELECT coalesce(string_agg(relname, ',' ORDER BY relname), '') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity AND NOT c.relforcerowsecurity")"

echo "== empty-context tf_app RLS probe (expect 0 rows on tenant tables) =="
PROBE_TABLES="organizations users farms zones conversations messages devices push_devices notifications upload_quarantine notification_deliveries"
{
  echo "BEGIN;"
  echo "SET LOCAL ROLE tf_app;"
  for t in $PROBE_TABLES; do
    if "${PSQL[@]}" -c "SELECT to_regclass('public.$t') IS NOT NULL" | grep -qx t; then
      echo "SELECT 'tf_app_empty_${t}', count(*) FROM $t;"
    fi
  done
  echo "COMMIT;"
} | docker exec -i "$DB_NAME" psql -U trustfarm -d trustfarm -At -F '|'

echo "== starting disposable backend container ($APP_NAME) =="
docker run -d --name "$APP_NAME" --network "$NETWORK" -p 127.0.0.1::8000 \
  -e ENVIRONMENT=development -e DATABASE_URL="$APP_URL" -e APP_DB_PASSWORD="$APP_PW" \
  -e JWT_SECRET="$JWT" -e ADMIN_EMAIL="$ADMIN_EMAIL" -e ADMIN_PASSWORD="$ADMIN_PW" \
  -e MQTT_ENABLED=false -e PUSH_WORKER_ENABLED=false -e CLAMAV_ENABLED=false \
  -e ENABLE_DOCS=false \
  trustfarm_innova2026-backend:latest >/dev/null
READY=0
for _ in $(seq 1 60); do
  if docker exec "$APP_NAME" python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)" >/dev/null 2>&1; then READY=1; break; fi
  sleep 0.5
done
if [ "$READY" != "1" ]; then
  echo "clean-db: disposable backend failed to become healthy" >&2
  docker logs "$APP_NAME" 2>&1 | tail -n 30 >&2 || true
  exit 1
fi
PORT="$(docker port "$APP_NAME" 8000/tcp | head -n 1 | sed 's/.*://')"
BASE="http://127.0.0.1:$PORT"
python3 - "$BASE" "$ADMIN_EMAIL" "$ADMIN_PW" <<'PY'
import json, sys, urllib.request, urllib.error

base, email, password = sys.argv[1:]

def request(method, path, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read() or b"null")

status, health = request("GET", "/health")
print(f"clean_backend_health {status} {health.get('ok')} {health.get('service')}")
status, ready = request("GET", "/ready")
print(f"clean_backend_ready {status} {ready.get('ok')}")
status, login = request("POST", "/auth/login", {"email": email, "password": password})
if status != 200:
    print(f"clean_admin_login {status} {json.dumps(login)[:300]}")
user = login.get("user") or {}
memberships = user.get("memberships") or []
print(f"clean_admin_login {status} {user.get('role')}")
print("clean_admin_memberships " + ",".join(sorted(m.get("org_slug", "") for m in memberships)))
token = login.get("token")
status, zones = request("GET", "/zones", token=token)
print(f"fresh_customer_zones {status} {json.dumps(zones)}")
status, tasks = request("GET", "/tasks", token=token)
print(f"fresh_field_tasks {status} {json.dumps(tasks)}")
status, push = request("GET", "/push/config", token=token)
print(f"fresh_push_worker_running {status} {str((push or {}).get('worker_running')).lower()}")
if status != 200 or health.get("ok") is not True or ready.get("ok") is not True:
    raise SystemExit("clean-db: backend runtime probe failed")
PY

echo "CLEAN_DB_BACKEND_OK"
echo "== clean-db verification complete (disposable containers removed on exit) =="
