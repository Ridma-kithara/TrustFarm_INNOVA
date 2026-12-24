"""Measured synthetic load test (PERF-01 evidence) for the live local stack.

Runs a k6 read-path load profile against a disposable QA tenant while a provisioned
simulator publishes MQTT telemetry, then reports latency/error/ingest numbers and
cleans up the QA tenant. Budgets remain owner decision D33; thresholds here are
smoke-level guardrails, not approved launch targets.

Run: python3 tests/load_test.py
Requires: Docker Compose stack running and a k6 binary (K6_BIN or PATH).
"""
from __future__ import annotations

import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time
import traceback

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
from harness import (  # noqa: E402
    admin_credentials, admin_token, call, cleanup_qa, expect, login, new_suffix, wait_health,
)

def find_k6() -> str | None:
    cand = os.environ.get("K6_BIN")
    if cand:
        path = pathlib.Path(cand)
        if path.is_dir():
            path = path / "k6"
        if path.exists():
            return str(path)
    return shutil.which("k6")


def poll(fn, label: str, timeout: float = 30.0):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = fn()
        if last:
            return last
        time.sleep(0.5)
    raise AssertionError(f"timed out waiting for {label}: {str(last)[:300]}")


def dead_letter_count(ptoken: str) -> int:
    return len(expect(call("GET", "/platform/dead-letters", token=ptoken), 200, "dead letters"))


def run():
    k6 = find_k6()
    if not k6:
        raise SystemExit("k6 binary not found; set K6_BIN or install k6 to run tests/load_test.py")
    wait_health()
    cleanup_qa()
    suffix = new_suffix()
    password = "Qa-Load-Strong-Pass-2026!"
    admin_email, admin_pw = admin_credentials()
    demo = expect(login(admin_email, admin_pw), 200, "admin login")
    platform_m = next(m for m in demo["user"]["memberships"] if m["org_type"] == "platform")
    ptoken, _ = admin_token(platform_m["org_id"])

    email = f"qa_e2e_{suffix}_load@trustfarm-qa.com"
    org = expect(call("POST", "/platform/customers", {
        "name": f"QA Load {suffix}", "slug": f"qa-e2e-{suffix}-load", "country": "LK",
        "plan_code": "qa-load", "owner_email": email,
    }, token=ptoken), 201, "create tenant")
    expect(call("POST", "/auth/invitations/accept", {
        "token": org["owner_invite_token"], "password": password, "name": "Load Owner"}, None), 200, "accept")
    session = expect(login(email, password), 200, "login owner")
    tok = session["token"]
    expect(call("POST", f"/platform/customers/{org['id']}/status", {
        "status": "active", "reason": "QA load verification"}, token=ptoken), 200, "activate")
    expect(call("POST", f"/platform/customers/{org['id']}/plan", {
        "plan_code": "qa-load-plan", "status": "active", "payment_status": "not_invoiced",
        "entitlements": {"max_farms": 5, "max_zones": 10, "max_members": 10, "max_devices": 10,
                         "assistant_enabled": False, "retention_days": 365},
    }, token=ptoken), 200, "plan")

    farm = expect(call("POST", "/farms", {"name": "Load Farm", "crop": "Tomato"}, token=tok), 201, "farm")
    zone = expect(call("POST", f"/farms/{farm['id']}/zones", {"name": "Load Zone", "area_ha": 1.0}, token=tok), 201, "zone")
    serial = f"QA-E2E-LOAD-{suffix.upper()}"
    dev = expect(call("POST", "/platform/devices", {
        "serial_uid": serial, "model": "esp32-trustfarm", "hardware_revision": "revA"}, token=ptoken), 201, "device")
    pt = expect(call("POST", "/provisioning/tokens", {"farm_id": farm["id"], "zone_id": zone["id"]}, token=tok), 201, "token")
    claim = expect(call("POST", "/provisioning/claim", {
        "token": pt["token"], "serial_uid": serial, "firmware_version": "sim-2.0.0"}, token=tok), 200, "claim")
    mq = claim["mqtt"]

    # Stay comfortably below the default 120 publishes/minute per-device ingestion rate
    # limit so the concurrent MQTT load is accepted rather than dead-lettered.
    sim_name = f"qa-load-sim-{suffix}"
    sim_cmd = [
        "docker", "compose", "--profile", "demo", "run", "--rm", "--no-deps", "--name", sim_name,
        "simulator", "--host", "mqtt", "--uid", serial, "--username", mq["username"],
        "--password", mq["password"], "--interval", "1.0",
    ]
    sim = subprocess.Popen(sim_cmd, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    summary_path = pathlib.Path(tempfile.mkdtemp(prefix="tf-k6-")) / "summary.json"
    dlq_before = dead_letter_count(ptoken)
    try:
        poll(lambda: (lambda r: r.status == 200 and (r.body or {}).get("reading"))(
            call("GET", f"/zones/{zone['id']}/status", token=tok)), "initial simulator reading", timeout=25)
        env = dict(os.environ)
        env.update({
            "BASE_URL": "http://localhost:8000",
            "API_TOKEN": tok,
            "FARM_ID": str(farm["id"]),
            "ZONE_ID": str(zone["id"]),
        })
        proc = subprocess.run(
            [k6, "run", "--quiet", "--summary-export", str(summary_path), str(ROOT / "tests" / "load_test.js")],
            cwd=ROOT, env=env, capture_output=True, text=True, timeout=240,
        )
        print(proc.stdout[-1500:])
        if proc.returncode != 0:
            print(proc.stderr[-2000:], file=sys.stderr)
            raise AssertionError(f"k6 thresholds failed (exit {proc.returncode})")
        summary = json.loads(summary_path.read_text())
        metrics = summary["metrics"]
        dur = metrics["http_req_duration"]
        report = {
            "suffix": suffix,
            "iterations": metrics["iterations"]["count"],
            "http_requests": metrics["http_reqs"]["count"],
            "http_req_rate_per_s": round(metrics["http_reqs"]["rate"], 2),
            "http_req_failed_rate": round(float(metrics["http_req_failed"].get("value", 0.0)), 5),
            "checks_rate": round(float(metrics["checks"].get("value", 0.0)), 4),
            "duration_ms": {
                "avg": round(dur["avg"], 2), "med": round(dur["med"], 2),
                "p90": round(dur["p(90)"], 2), "p95": round(dur["p(95)"], 2),
                "p99": round(dur["p(99)"], 2), "max": round(dur["max"], 2),
            },
            "endpoint_p95_ms": {
                k.replace("http_req_duration{endpoint:", "").rstrip("}"): round(v["p(95)"], 2)
                for k, v in metrics.items()
                if k.startswith("http_req_duration{endpoint:") and "p(95)" in v
            },
        }
    finally:
        subprocess.run(["docker", "stop", sim_name], capture_output=True, text=True, timeout=30)
        try:
            sim.wait(timeout=15)
        except Exception:
            sim.kill()

    dlq_after = dead_letter_count(ptoken)
    dstate = expect(call("GET", f"/devices/{dev['id']}", token=tok), 200, "device state")
    readings = expect(call("GET", f"/zones/{zone['id']}/readings?hours=1&limit=500", token=tok), 200, "readings")
    report["mirrored_device_health"] = dstate["health"]
    report["telemetry_readings_ingested"] = len(readings) if isinstance(readings, list) else len(readings.get("items", []))
    report["dead_letters_before"] = dlq_before
    report["dead_letters_after"] = dlq_after
    report["note"] = "Synthetic QA tenant; thresholds are local guardrails, launch budgets await D33."
    print("LOAD_TEST_REPORT " + json.dumps(report, indent=2))
    assert dlq_after == dlq_before, "MQTT telemetry errors appeared during load test"
    assert dstate["status"] == "active" and dstate["health"] == "online"
    cleanup_qa()
    print("LOAD_TEST_OK")


if __name__ == "__main__":
    try:
        run()
    except Exception:
        traceback.print_exc()
        try:
            cleanup_qa()
        except Exception:
            pass
        sys.exit(1)
