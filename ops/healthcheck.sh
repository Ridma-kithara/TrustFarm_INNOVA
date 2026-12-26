#!/usr/bin/env bash
# Operational healthcheck for TrustFarm monitoring/cron/CI. Never prints secrets.
#
# Checks:
#   1. Backend readiness endpoint (/ready): database/migrations, MQTT broker+client,
#      ClamAV reachability/signature freshness, quarantine capacity, media disk,
#      push worker liveness/progress.
#   2. Backup freshness/integrity/authentication via ops/backup_healthcheck.py.
#      If the backup root is absent or has no trustfarm-* backups the check is
#      reported as a warning unless --require-backup is passed (recommended for
#      production cron/alerting).
#   3. Disk capacity/writability for one or more paths.
#
# Exit codes: 0 healthy (warnings allowed unless --fail-on-warning), 1 failed,
#             2 usage/configuration error.
#
# Examples:
#   ops/healthcheck.sh
#   ops/healthcheck.sh --require-backup --require-encryption --require-auth-key --deep-backup
#   ops/healthcheck.sh --ready-url http://backend:8000/ready --json
#   TRUSTFARM_BACKUP_PASSPHRASE_FILE=/run/secrets/backup-pass \
#     ops/healthcheck.sh --require-backup --deep-backup --disk-path /srv/trustfarm
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
READY_URL="${TRUSTFARM_READY_URL:-}"
if [ -z "$READY_URL" ]; then
  if [ -n "${TRUSTFARM_BACKEND_URL:-}" ]; then
    READY_URL="${TRUSTFARM_BACKEND_URL%/}/ready"
  else
    READY_URL="http://127.0.0.1:8000/ready"
  fi
fi
READY_TIMEOUT="${TRUSTFARM_READY_TIMEOUT_SECONDS:-10}"
SKIP_READY=0
SKIP_BACKUP=0
SKIP_DISK=0
REQUIRE_BACKUP=0
BACKUP_ROOT="${TRUSTFARM_BACKUP_ROOT:-$ROOT/backups}"
MAX_AGE_HOURS="${TRUSTFARM_BACKUP_MAX_AGE_HOURS:-24}"
REQUIRE_ENCRYPTION=0
REQUIRE_AUTH_KEY=0
DEEP_BACKUP=0
BACKUP_PASSPHRASE_FILE="${TRUSTFARM_BACKUP_PASSPHRASE_FILE:-}"
MIN_FREE_MB="${TRUSTFARM_HEALTHCHECK_MIN_FREE_MB:-512}"
FAIL_ON_WARNING=0
JSON=0
DISK_PATHS=()
if [ -n "${TRUSTFARM_HEALTHCHECK_DISK_PATHS:-}" ]; then
  IFS=':' read -r -a _env_disk_paths <<< "${TRUSTFARM_HEALTHCHECK_DISK_PATHS}"
  for _p in "${_env_disk_paths[@]}"; do
    [ -n "$_p" ] && DISK_PATHS+=("$_p")
  done
fi

usage() {
  sed -n '2,23p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --ready-url) READY_URL="${2:?missing value for --ready-url}"; shift 2 ;;
    --ready-timeout) READY_TIMEOUT="${2:?missing value for --ready-timeout}"; shift 2 ;;
    --skip-ready) SKIP_READY=1; shift ;;
    --backup-root) BACKUP_ROOT="${2:?missing value for --backup-root}"; shift 2 ;;
    --max-age-hours) MAX_AGE_HOURS="${2:?missing value for --max-age-hours}"; shift 2 ;;
    --require-encryption) REQUIRE_ENCRYPTION=1; shift ;;
    --require-auth-key) REQUIRE_AUTH_KEY=1; shift ;;
    --deep-backup) DEEP_BACKUP=1; shift ;;
    --backup-passphrase-file) BACKUP_PASSPHRASE_FILE="${2:?missing value for --backup-passphrase-file}"; shift 2 ;;
    --skip-backup) SKIP_BACKUP=1; shift ;;
    --require-backup) REQUIRE_BACKUP=1; shift ;;
    --disk-path) DISK_PATHS+=("${2:?missing value for --disk-path}"); shift 2 ;;
    --min-free-mb) MIN_FREE_MB="${2:?missing value for --min-free-mb}"; shift 2 ;;
    --skip-disk) SKIP_DISK=1; shift ;;
    --fail-on-warning|--strict) FAIL_ON_WARNING=1; shift ;;
    --json) JSON=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "healthcheck: unknown argument: $1" >&2; exit 2 ;;
  esac
done

if ! [[ "$MAX_AGE_HOURS" =~ ^[0-9]+([.][0-9]+)?$ ]] || \
   ! python3 -c "import sys; sys.exit(0 if float(sys.argv[1]) > 0 else 1)" "$MAX_AGE_HOURS"; then
  echo "healthcheck: --max-age-hours must be > 0" >&2
  exit 2
fi
if ! [[ "$MIN_FREE_MB" =~ ^[0-9]+$ ]]; then
  echo "healthcheck: --min-free-mb must be a non-negative integer" >&2
  exit 2
fi
if ! [[ "$READY_TIMEOUT" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
  echo "healthcheck: --ready-timeout must be numeric" >&2
  exit 2
fi
command -v python3 >/dev/null 2>&1 || { echo "healthcheck: python3 is required" >&2; exit 2; }
if [ "${#DISK_PATHS[@]}" -eq 0 ]; then
  DISK_PATHS=("$ROOT")
fi

RESULTS_FILE="$(mktemp "${TMPDIR:-/tmp}/tf-healthcheck.XXXXXX")"
trap 'rm -f "$RESULTS_FILE"' EXIT

# Emit one JSON line per component into RESULTS_FILE; never include secrets.
record() { # status name detail_json
  python3 - "$RESULTS_FILE" "$1" "$2" "$3" <<'PY'
import json, sys
path, status, name, detail = sys.argv[1:5]
try:
    payload = json.loads(detail)
    if not isinstance(payload, dict):
        payload = {"detail": payload}
except Exception:
    payload = {"detail": detail}
entry = {**payload, "name": name, "status": status}
with open(path, "a", encoding="utf-8") as fh:
    fh.write(json.dumps(entry, sort_keys=True) + "\n")
PY
}

run_ready() {
  if [ "$SKIP_READY" = "1" ]; then
    record skip readiness '{"detail":"skipped by --skip-ready"}'
    return 0
  fi
  local out rc
  out="$(python3 - "$READY_URL" "$READY_TIMEOUT" <<'PY'
import json, sys, urllib.error, urllib.parse, urllib.request
url, timeout = sys.argv[1], float(sys.argv[2])
parsed = urllib.parse.urlsplit(url)
safe_url = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc.rsplit("@", 1)[-1], parsed.path, "", ""))
try:
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = resp.read(65536).decode("utf-8", errors="replace")
        status_code = resp.status
except urllib.error.HTTPError as exc:
    status_code = exc.code
    body = exc.read(65536).decode("utf-8", errors="replace")
except Exception as exc:
    print(json.dumps({"status": "fail", "url": safe_url,
                      "detail": f"readiness request failed: {type(exc).__name__}"}))
    raise SystemExit(0)
try:
    data = json.loads(body)
except Exception:
    print(json.dumps({"status": "fail", "url": safe_url, "http_status": status_code,
                      "detail": "readiness response is not JSON"}))
    raise SystemExit(0)
checks = data.get("checks") if isinstance(data, dict) else None
failed = {}
if isinstance(checks, dict):
    for name, value in checks.items():
        if isinstance(value, dict) and value.get("ok") is False:
            failed[name] = value.get("detail") or value.get("signature_detail") or "not_ok"
else:
    failed["response"] = "missing checks object"
ok = status_code == 200 and isinstance(data, dict) and data.get("ok") is True and not failed
result = {"url": safe_url, "http_status": status_code, "ok": ok,
          "checks": sorted(checks.keys()) if isinstance(checks, dict) else [],
          "failed_checks": failed}
if not ok:
    result["detail"] = "readiness failed: " + (", ".join(sorted(failed)) or f"http_{status_code}")
print(json.dumps(result))
PY
)"
  if python3 -c "import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if d.get('ok') else 1)" "$out"; then
    record ok readiness "$out"
  else
    record fail readiness "$out"
  fi
}

run_backup() {
  if [ "$SKIP_BACKUP" = "1" ]; then
    record skip backup '{"detail":"skipped by --skip-backup"}'
    return 0
  fi
  local py_args=("$BACKUP_ROOT" "--max-age-hours" "$MAX_AGE_HOURS" "--json")
  [ "$REQUIRE_ENCRYPTION" = "1" ] && py_args+=("--require-encryption")
  [ "$REQUIRE_AUTH_KEY" = "1" ] && py_args+=("--require-auth-key")
  [ "$DEEP_BACKUP" = "1" ] && py_args+=("--deep")
  [ -n "$BACKUP_PASSPHRASE_FILE" ] && py_args+=("--passphrase-file" "$BACKUP_PASSPHRASE_FILE")
  local out rc
  out="$(python3 "$ROOT/ops/backup_healthcheck.py" "${py_args[@]}" 2>/dev/null)"
  rc=$?
  if [ -z "$out" ]; then
    record fail backup '{"detail":"backup_healthcheck produced no output"}'
    return 0
  fi
  if [ "$rc" = "0" ]; then
    record ok backup "$out"
    return 0
  fi
  # Distinguish "no backups configured/present yet" from a corrupt/stale backup.
  local missing_no_backup
  missing_no_backup="$(python3 - "$out" <<'PY'
import json, sys
try:
    data = json.loads(sys.argv[1])
except Exception:
    print("0"); raise SystemExit(0)
errors = data.get("errors") or []
print("1" if errors == ["no trustfarm-* backup directory found"] else "0")
PY
)"
  if [ "$missing_no_backup" = "1" ] && [ "$REQUIRE_BACKUP" != "1" ]; then
    record warn backup "$(python3 - "$out" "$BACKUP_ROOT" <<'PY'
import json, sys
try:
    data = json.loads(sys.argv[1])
except Exception:
    data = {}
print(json.dumps({"detail": "no trustfarm-* backups found; pass --require-backup to fail",
                  "errors": []}))
PY
)"
  else
    record fail backup "$out"
  fi
}

run_disk() {
  if [ "$SKIP_DISK" = "1" ]; then
    record skip disk '{"detail":"skipped by --skip-disk"}'
    return 0
  fi
  local p out
  for p in "${DISK_PATHS[@]}"; do
    out="$(python3 - "$p" "$MIN_FREE_MB" <<'PY'
import json, os, shutil, sys
path, min_mb = sys.argv[1], int(sys.argv[2])
min_free = min_mb * 1024 * 1024
target = path
anchor = path
while not os.path.exists(anchor) and anchor not in ("/", "", "."):
    anchor = os.path.dirname(anchor)
try:
    usage = shutil.disk_usage(anchor)
    free = int(usage.free)
    total = int(usage.total)
except OSError as exc:
    print(json.dumps({"path": path, "ok": False,
                      "detail": f"disk check failed: {type(exc).__name__}"}))
    raise SystemExit(0)
writable = os.access(anchor, os.W_OK) if os.path.exists(anchor) else False
problems = []
if not os.path.exists(path):
    problems.append("path_missing")
if not writable:
    problems.append("path_not_writable")
if free < min_free:
    problems.append("free_space_below_threshold")
result = {"path": path, "ok": not problems, "exists": os.path.exists(path),
          "writable": writable, "free_bytes": free, "total_bytes": total,
          "min_free_bytes": min_free}
if problems:
    result["detail"] = ",".join(problems)
print(json.dumps(result))
PY
)"
    if python3 -c "import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get('ok') else 1)" "$out"; then
      record ok disk "$out"
    else
      record fail disk "$out"
    fi
  done
}

run_ready
run_backup
run_disk

SUMMARY_RC=0
python3 - "$RESULTS_FILE" "$JSON" "$FAIL_ON_WARNING" <<'PY'
import json, sys
path, as_json, fail_on_warning = sys.argv[1], sys.argv[2] == "1", sys.argv[3] == "1"
rows = []
with open(path, encoding="utf-8") as fh:
    for line in fh:
        line = line.strip()
        if line:
            rows.append(json.loads(line))
failures = [r for r in rows if r["status"] == "fail"]
warnings = [r for r in rows if r["status"] == "warn"]
ok = not failures and not (fail_on_warning and warnings)
if as_json:
    print(json.dumps({"ok": ok, "status": "ok" if ok else "failed",
                      "components": rows,
                      "failures": len(failures), "warnings": len(warnings)},
                     indent=2, sort_keys=True))
else:
    for r in rows:
        status = r["status"].upper()
        label = r["name"]
        if r["name"] == "readiness":
            detail = r.get("detail") or (
                f"{r.get('url')} http={r.get('http_status')} failed={','.join(r.get('failed_checks', {}))}"
                if not r.get("ok") else f"{r.get('url')} all checks ok")
        elif r["name"] == "backup":
            if r["status"] == "skip":
                detail = r.get("detail", "skipped")
            elif "errors" in r and (r.get("errors") or r.get("warnings")):
                detail = "; ".join((r.get("errors") or []) + (r.get("warnings") or []))
            else:
                detail = (f"{r.get('backup_dir')} format={r.get('backup_format')} "
                          f"age_hours={r.get('age_hours')} "
                          f"authenticated={r.get('manifest_authenticated')}")
            if r["status"] == "warn":
                detail = r.get("detail") or detail
        elif r["name"] == "disk":
            if r["status"] == "skip":
                detail = r.get("detail", "skipped")
            else:
                free_mb = round((r.get("free_bytes") or 0) / (1024 * 1024), 1)
                detail = f"{r.get('path')} free={free_mb}MB writable={r.get('writable')}"
                if r.get("detail"):
                    detail += f" ({r['detail']})"
        else:
            detail = r.get("detail", "")
        print(f"[{status}] {label}: {detail}")
    print(f"healthcheck: {'OK' if ok else 'FAILED'} (failures={len(failures)} warnings={len(warnings)})")
raise SystemExit(0 if ok else 1)
PY
SUMMARY_RC=$?
exit "$SUMMARY_RC"
