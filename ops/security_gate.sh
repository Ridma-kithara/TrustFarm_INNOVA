#!/usr/bin/env bash
# Authorized CI/continuous security gate for TrustFarm INNOVA.
#
# Builds the final runtime images, exports the tracked/non-ignored source tree,
# runs secret/dependency/container/SAST scans, and evaluates the reports with
# ops/security_gate.py against the narrow, expiring ops/security_exceptions.json
# register. Any new Critical/High vulnerability, secret finding, blocking SAST
# finding, dependency advisory or expired exception fails the gate.
#
# Environment overrides:
#   TF_SECURITY_REPORT_DIR        report output directory (default /tmp/trustfarm-security-reports)
#   TF_SECURITY_SKIP_BUILD=1      reuse already-built local images (offline verification)
#   TRIVY_BIN / GITLEAKS_BIN / SEMGREP_BIN / BANDIT_BIN / PIP_AUDIT_BIN
#   TRIVY_EXTRA_ARGS              e.g. "--skip-db-update" only with a populated TRIVY_CACHE_DIR
#   TRIVY_CACHE_DIR               Trivy cache directory
#   TF_NODE_AUDIT_IMAGE           image used for npm audit (digest-pinned by default)
#
# CI runs without TRIVY_EXTRA_ARGS so Trivy downloads the current vulnerability DB.
# The script never prints credentials, secret values or environment files.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

REPORT_DIR="${TF_SECURITY_REPORT_DIR:-/tmp/trustfarm-security-reports}"
case "$REPORT_DIR" in
  ""|"/"|"$ROOT"|"$ROOT/") echo "security-gate: unsafe report directory" >&2; exit 2 ;;
esac
TRIVY_BIN="${TRIVY_BIN:-trivy}"
GITLEAKS_BIN="${GITLEAKS_BIN:-gitleaks}"
SEMGREP_BIN="${SEMGREP_BIN:-semgrep}"
BANDIT_BIN="${BANDIT_BIN:-bandit}"
PIP_AUDIT_BIN="${PIP_AUDIT_BIN:-pip-audit}"
NODE_AUDIT_IMAGE="${TF_NODE_AUDIT_IMAGE:-node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f}"

for tool in docker git python3 "$TRIVY_BIN" "$GITLEAKS_BIN" "$SEMGREP_BIN" "$BANDIT_BIN" "$PIP_AUDIT_BIN"; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "security-gate: required tool not found: $tool" >&2
    exit 2
  }
done

rm -rf "$REPORT_DIR"
mkdir -p "$REPORT_DIR"
TREE="$(mktemp -d "${TMPDIR:-/tmp}/tf-security-tree.XXXXXX")"
cleanup() { rm -rf "$TREE"; }
trap cleanup EXIT

if [ "${TF_SECURITY_SKIP_BUILD:-0}" = "1" ]; then
  echo "security-gate: reusing existing local images (TF_SECURITY_SKIP_BUILD=1)"
else
  echo "security-gate: building runtime images"
  docker compose build db mqtt clamav ai_service migrate backend web
  docker build -t trustfarm_innova2026-tools:latest tools
fi

IMAGE_SPECS=(
  "backend=trustfarm_innova2026-backend:latest"
  "migrate=trustfarm_innova2026-migrate:latest"
  "ai_service=trustfarm_innova2026-ai_service:latest"
  "web=trustfarm_innova2026-web:latest"
  "db=trustfarm_innova2026-db:latest"
  "mqtt=trustfarm_innova2026-mqtt:latest"
  "clamav=trustfarm_innova2026-clamav:latest"
  "tools=trustfarm_innova2026-tools:latest"
)
for spec in "${IMAGE_SPECS[@]}"; do
  image="${spec#*=}"
  docker image inspect "$image" >/dev/null 2>&1 || {
    echo "security-gate: required image not present: $image" >&2
    exit 1
  }
done

echo "security-gate: exporting tracked/non-ignored source tree"
python3 - "$ROOT" "$TREE" <<'PY'
import shutil
import subprocess
import sys
from pathlib import Path

root = Path(sys.argv[1])
out = Path(sys.argv[2])
raw = subprocess.check_output(
    ["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"]
)
count = 0
for item in raw.split(b"\0"):
    if not item:
        continue
    rel = item.decode("utf-8", "surrogateescape")
    src = root / rel
    if not src.is_file() or src.is_symlink():
        continue
    dst = out / rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    count += 1
print(f"security-gate: exported {count} files")
PY

echo "security-gate: gitleaks directory + full git history (redacted)"
set +e
"$GITLEAKS_BIN" dir "$TREE" --config .gitleaks.toml --no-banner --redact --exit-code 1 \
  > "$REPORT_DIR/gitleaks-dir.txt" 2>&1
GL_DIR_RC=$?
"$GITLEAKS_BIN" git . --config .gitleaks.toml --no-banner --redact --exit-code 1 \
  > "$REPORT_DIR/gitleaks-git.txt" 2>&1
GL_GIT_RC=$?
set -e
if [ "$GL_DIR_RC" -ne 0 ] || [ "$GL_GIT_RC" -ne 0 ]; then
  echo "security-gate: gitleaks failed (dir=$GL_DIR_RC git=$GL_GIT_RC)" >&2
  tail -n 40 "$REPORT_DIR/gitleaks-dir.txt" >&2 || true
  tail -n 40 "$REPORT_DIR/gitleaks-git.txt" >&2 || true
  exit 1
fi
echo "security-gate: gitleaks clean (directory and full history)"

echo "security-gate: python dependency freezes + pip-audit + npm audit"
freeze_cmd='import importlib.metadata as m
for d in sorted(m.distributions(), key=lambda x: (x.metadata["Name"] or "").lower()):
    print(d.metadata["Name"] + "==" + d.version)'
docker run --rm trustfarm_innova2026-backend:latest python -c "$freeze_cmd" \
  > "$REPORT_DIR/backend-freeze.txt"
docker run --rm trustfarm_innova2026-ai_service:latest python -c "$freeze_cmd" \
  > "$REPORT_DIR/ai-freeze.txt"
[ -s "$REPORT_DIR/backend-freeze.txt" ] && [ -s "$REPORT_DIR/ai-freeze.txt" ] || {
  echo "security-gate: empty dependency freeze" >&2
  exit 1
}
set +e
"$PIP_AUDIT_BIN" --no-deps --disable-pip -r "$REPORT_DIR/backend-freeze.txt" \
  --format json --progress-spinner off --timeout 60 \
  > "$REPORT_DIR/pip-audit-backend.json" 2> "$REPORT_DIR/pip-audit-backend.err"
PIP_BACKEND_RC=$?
"$PIP_AUDIT_BIN" --no-deps --disable-pip -r "$REPORT_DIR/ai-freeze.txt" \
  --format json --progress-spinner off --timeout 60 \
  > "$REPORT_DIR/pip-audit-ai.json" 2> "$REPORT_DIR/pip-audit-ai.err"
PIP_AI_RC=$?
docker run --rm -v "$ROOT/web":/app -w /app "$NODE_AUDIT_IMAGE" \
  sh -c 'npm audit --omit=dev --json' \
  > "$REPORT_DIR/npm-audit.json" 2> "$REPORT_DIR/npm-audit.err"
NPM_RC=$?
set -e
for report in "$REPORT_DIR/pip-audit-backend.json" "$REPORT_DIR/pip-audit-ai.json" "$REPORT_DIR/npm-audit.json"; do
  python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$report" 2>/dev/null || {
    echo "security-gate: dependency audit did not produce valid JSON: $(basename "$report")" >&2
    case "$report" in
      *pip-audit-backend*) tail -n 20 "$REPORT_DIR/pip-audit-backend.err" >&2 || true ;;
      *pip-audit-ai*) tail -n 20 "$REPORT_DIR/pip-audit-ai.err" >&2 || true ;;
      *npm-audit*) tail -n 20 "$REPORT_DIR/npm-audit.err" >&2 || true ;;
    esac
    exit 1
  }
done
echo "security-gate: audits captured (pip-audit rc backend=$PIP_BACKEND_RC ai=$PIP_AI_RC; npm rc=$NPM_RC; evaluated by gate)"

echo "security-gate: bandit"
set +e
"$BANDIT_BIN" -r backend/app ai_service -f json -o "$REPORT_DIR/bandit.json" \
  > "$REPORT_DIR/bandit.log" 2>&1
BANDIT_RC=$?
set -e
[ -s "$REPORT_DIR/bandit.json" ] || {
  echo "security-gate: bandit did not produce a report (rc=$BANDIT_RC)" >&2
  tail -n 30 "$REPORT_DIR/bandit.log" >&2 || true
  exit 1
}
echo "security-gate: bandit report captured (rc=$BANDIT_RC; evaluated by gate)"

echo "security-gate: semgrep p/security-audit"
set +e
SEMGREP_SEND_METRICS=off "$SEMGREP_BIN" scan --config p/security-audit --metrics off \
  --json --output "$REPORT_DIR/semgrep.json" backend/app ai_service web/src \
  > "$REPORT_DIR/semgrep.log" 2>&1
SEMGREP_RC=$?
set -e
[ -s "$REPORT_DIR/semgrep.json" ] || {
  echo "security-gate: semgrep did not produce a report (rc=$SEMGREP_RC)" >&2
  tail -n 30 "$REPORT_DIR/semgrep.log" >&2 || true
  exit 1
}
echo "security-gate: semgrep report captured (rc=$SEMGREP_RC; evaluated by gate)"

TRIVY_EXTRA=()
if [ -n "${TRIVY_EXTRA_ARGS:-}" ]; then
  # shellcheck disable=SC2206
  TRIVY_EXTRA=(${TRIVY_EXTRA_ARGS})
fi

for spec in "${IMAGE_SPECS[@]}"; do
  key="${spec%%=*}"
  image="${spec#*=}"
  echo "security-gate: trivy image $key"
  "$TRIVY_BIN" image "${TRIVY_EXTRA[@]}" --scanners vuln,secret --format json \
    --output "$REPORT_DIR/image-$key.json" "$image" \
    > "$REPORT_DIR/image-$key.log" 2>&1 || {
      echo "security-gate: trivy image scan failed for $image" >&2
      tail -n 20 "$REPORT_DIR/image-$key.log" >&2 || true
      exit 1
    }
  [ -s "$REPORT_DIR/image-$key.json" ] || {
    echo "security-gate: trivy image produced no report for $image" >&2
    exit 1
  }
done

echo "security-gate: trivy filesystem + config"
"$TRIVY_BIN" fs "${TRIVY_EXTRA[@]}" --scanners vuln,secret,misconfig --format json \
  --output "$REPORT_DIR/trivy-fs.json" "$TREE" > "$REPORT_DIR/trivy-fs.log" 2>&1 || {
    echo "security-gate: trivy fs scan failed" >&2
    tail -n 20 "$REPORT_DIR/trivy-fs.log" >&2 || true
    exit 1
  }
"$TRIVY_BIN" config --format json --output "$REPORT_DIR/trivy-config.json" "$TREE" \
  > "$REPORT_DIR/trivy-config.log" 2>&1 || {
    echo "security-gate: trivy config scan failed" >&2
    tail -n 20 "$REPORT_DIR/trivy-config.log" >&2 || true
    exit 1
  }
[ -s "$REPORT_DIR/trivy-fs.json" ] && [ -s "$REPORT_DIR/trivy-config.json" ] || {
  echo "security-gate: trivy filesystem/config produced no report" >&2
  exit 1
}

GATE_ARGS=(
  --trivy-image "$REPORT_DIR/image-backend.json"
  --trivy-image "$REPORT_DIR/image-migrate.json"
  --trivy-image "$REPORT_DIR/image-ai_service.json"
  --trivy-image "$REPORT_DIR/image-web.json"
  --trivy-image "$REPORT_DIR/image-db.json"
  --trivy-image "$REPORT_DIR/image-mqtt.json"
  --trivy-image "$REPORT_DIR/image-clamav.json"
  --trivy-image "$REPORT_DIR/image-tools.json"
  --trivy "$REPORT_DIR/trivy-fs.json"
  --trivy "$REPORT_DIR/trivy-config.json"
  --semgrep "$REPORT_DIR/semgrep.json"
  --bandit "$REPORT_DIR/bandit.json"
  --pip-audit "$REPORT_DIR/pip-audit-backend.json"
  --pip-audit "$REPORT_DIR/pip-audit-ai.json"
  --npm-audit "$REPORT_DIR/npm-audit.json"
)
set +e
python3 ops/security_gate.py "${GATE_ARGS[@]}" --json \
  > "$REPORT_DIR/security-gate-report.json"
GATE_RC=$?
set -e
if [ ! -s "$REPORT_DIR/security-gate-report.json" ]; then
  echo "security-gate: policy evaluation failed to produce a report (rc=$GATE_RC)" >&2
  exit "${GATE_RC:-2}"
fi
python3 - "$REPORT_DIR/security-gate-report.json" <<'PY'
import json
import sys
report = json.load(open(sys.argv[1], encoding="utf-8"))
counts = report.get("counts") or {}
status = "PASS" if report.get("ok") else "FAIL"
print(f"security-gate: {status} exceptions_applied={len(report.get('applied_exceptions') or [])}")
print("counts: " + ", ".join(f"{k}={v}" for k, v in sorted(counts.items())))
for warning in (report.get("warnings") or [])[:10]:
    print("WARN " + str(warning))
for violation in (report.get("violations") or [])[:100]:
    print("FAIL " + str(violation))
PY
echo "security-gate: reports saved under $REPORT_DIR"
exit "$GATE_RC"
