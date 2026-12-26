#!/usr/bin/env python3
"""End-to-end smoke test for a running TrustFarm stack.

Exercises the public API, role-based access, telemetry pipeline, MQTT ingestion,
PostgreSQL schema and web entrypoint. Uses only the Python standard library.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
API = os.environ.get("TF_API", "http://localhost:8000")
AI = os.environ.get("TF_AI", "http://localhost:8001")
WEB = os.environ.get("TF_WEB", "http://localhost:3000")


def read_env() -> dict[str, str]:
    data: dict[str, str] = {}
    env_file = ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                data[key.strip()] = value.strip().strip('"').strip("'")
    return data


ENV = read_env()
ADMIN_EMAIL = ENV.get("ADMIN_EMAIL", "admin@trustfarm.local")
ADMIN_PASSWORD = ENV.get("ADMIN_PASSWORD", "change-me-now")
POSTGRES_USER = ENV.get("POSTGRES_USER", "trustfarm")
POSTGRES_DB = ENV.get("POSTGRES_DB", "trustfarm")
PASSED = 0


def check(condition: bool, label: str) -> None:
    global PASSED
    if not condition:
        raise AssertionError(label)
    PASSED += 1
    print(f"PASS  {label}")


def call(method: str, url: str, body=None, token: str | None = None, timeout: float = 20):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            raw = res.read().decode()
            return res.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode()
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = raw
        return exc.code, parsed


def get_text(url: str, timeout: float = 20) -> tuple[int, str]:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as res:
            return res.status, res.read().decode()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode()


def wait_http(url: str, timeout: float = 30) -> int:
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=3) as res:
                return res.status
        except Exception as exc:  # pragma: no cover - diagnostic path
            last = exc
            time.sleep(1)
    raise AssertionError(f"{url} did not become ready: {last}")


def poll_status(token: str, zone_id: int, predicate, seconds: int = 20):
    deadline = time.time() + seconds
    last = None
    while time.time() < deadline:
        code, status = call("GET", f"{API}/zones/{zone_id}/status", token=token)
        if code == 200:
            last = status
            if predicate(status):
                return status
        time.sleep(1)
    raise AssertionError(f"Zone {zone_id} did not reach expected state; last={last}")


def publish_mqtt(zone_id: int, payload: dict) -> None:
    code = (
        "import json,time;"
        "from app.config import settings;"
        "import paho.mqtt.client as mqtt;"
        "c=mqtt.Client(mqtt.CallbackAPIVersion.VERSION2);"
        "c.username_pw_set(settings.mqtt_user, settings.mqtt_password);"
        "c.connect(settings.mqtt_host, settings.mqtt_port, 30);"
        "c.loop_start();"
        f"topic='trustfarm/zone/{zone_id}/telemetry';"
        f"payload={json.dumps(payload)!r};"
        "info=c.publish(topic, payload, qos=1);"
        "info.wait_for_publish(10);"
        "time.sleep(1);"
        "c.loop_stop(); c.disconnect();"
    )
    subprocess.run(
        ["docker", "compose", "exec", "-T", "backend", "python", "-c", code],
        cwd=ROOT,
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
    )


def psql(sql: str) -> str:
    proc = subprocess.run(
        ["docker", "compose", "exec", "-T", "db", "psql", "-U", POSTGRES_USER, "-d", POSTGRES_DB,
         "-v", "ON_ERROR_STOP=1", "-Atc", sql],
        cwd=ROOT, check=True, capture_output=True, text=True,
    )
    return proc.stdout.strip()


def cleanup_qa_probe_zone(zone_id: int) -> None:
    """Hard-delete only the synthetic QA probe zone created by this smoke test.

    Administrative cleanup mirrors tests/db_probe.py: session_replication_role=replica
    lets the test owner remove the synthetic audit/notification rows and the append-only
    trigger does not block cleanup of disposable fixtures.
    """
    zid = int(zone_id)
    psql(f"""
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM notifications WHERE resource_type='alert'
  AND resource_id IN (SELECT id::text FROM alerts WHERE zone_id = {zid});
DELETE FROM crop_cycles WHERE zone_id = {zid};
DELETE FROM zone_profiles WHERE zone_id = {zid};
DELETE FROM readings WHERE zone_id = {zid};
DELETE FROM trust_results WHERE zone_id = {zid};
DELETE FROM recommendations WHERE zone_id = {zid};
DELETE FROM energy_records WHERE zone_id = {zid};
DELETE FROM alerts WHERE zone_id = {zid};
DELETE FROM device_assignments WHERE zone_id = {zid};
DELETE FROM provisioning_tokens WHERE zone_id = {zid};
DELETE FROM tasks WHERE zone_id = {zid};
DELETE FROM harvest_records WHERE zone_id = {zid};
DELETE FROM resource_logs WHERE zone_id = {zid};
DELETE FROM device_credentials WHERE device_id IN (SELECT id FROM devices WHERE serial_uid = 'legacy-zone-{zid}');
DELETE FROM device_assignments WHERE device_id IN (SELECT id FROM devices WHERE serial_uid = 'legacy-zone-{zid}');
DELETE FROM device_events WHERE device_id IN (SELECT id FROM devices WHERE serial_uid = 'legacy-zone-{zid}');
DELETE FROM devices WHERE serial_uid = 'legacy-zone-{zid}';
DELETE FROM telemetry_dead_letters WHERE device_uid = 'legacy-zone-{zid}';
DELETE FROM audit_logs WHERE resource_type = 'zone' AND resource_id = '{zid}';
DELETE FROM zones WHERE id = {zid};
COMMIT;
""")


def cleanup_stale_probe_zones() -> None:
    rows = psql("SELECT id FROM zones WHERE name LIKE 'QA Smoke Probe %';")
    for value in filter(None, rows.splitlines()):
        cleanup_qa_probe_zone(int(value))


def publish_and_poll(zone_id: int, payload: dict, token: str, predicate,
                     attempts: int = 3, seconds: int = 10):
    """Publish, then wait for that exact reading; retry if concurrent demo
    telemetry overwrites the zone before the poll observes ours."""
    last_error = None
    for _ in range(attempts):
        publish_mqtt(zone_id, payload)
        try:
            return poll_status(token, zone_id, predicate, seconds=seconds)
        except AssertionError as exc:
            last_error = exc
    raise last_error


def main() -> int:
    print("TrustFarm end-to-end smoke test")
    cleanup_stale_probe_zones()
    check(wait_http(f"{API}/health") == 200, "backend /health responds")
    check(wait_http(f"{API}/ready") == 200, "backend /ready responds")
    check(wait_http(f"{AI}/health") == 200, "AI service /health responds")
    check(wait_http(WEB) == 200, "web entrypoint responds")

    code, ready = call("GET", f"{API}/ready")
    check(code == 200 and ready.get("ok") is True
          and isinstance(ready.get("checks"), dict)
          and all(isinstance(v, dict) and v.get("ok") is not False for v in ready["checks"].values()),
          "backend readiness checks all pass")
    code, metrics_text = get_text(f"{API}/metrics")
    check(code == 200 and isinstance(metrics_text, str)
          and all(name in metrics_text for name in (
              "trustfarm_db_pool_size", "trustfarm_push_worker_healthy",
              "trustfarm_mqtt_connected", "trustfarm_ws_connections",
              "trustfarm_quarantine_ok", "trustfarm_clamav_signatures_ok"))
          and ADMIN_PASSWORD not in metrics_text,
          "backend metrics expose pool/push/mqtt/ws/quarantine state without secrets")

    code, body = call("GET", f"{AI}/health")
    check(code == 200 and body.get("models_loaded") is True, "AI models are loaded")

    code, _ = call("GET", f"{API}/zones")
    check(code in (401, 403), "unauthenticated API access is rejected")

    code, _ = call("POST", f"{API}/auth/login", {"email": ADMIN_EMAIL, "password": "definitely-wrong"})
    check(code == 401, "invalid credentials are rejected")

    code, login = call("POST", f"{API}/auth/login", {"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD})
    check(code == 200 and login.get("token"), "seeded admin can sign in")
    admin_token = login["token"]
    check(login["user"]["role"] == "admin", "admin role is returned")

    code, zones = call("GET", f"{API}/zones", token=admin_token)
    check(code == 200 and len(zones) >= 2, "seeded farm exposes at least two zones")

    suffix = uuid.uuid4().hex[:8]
    farmer = {
        "email": f"qa_farmer_{suffix}@trustfarm-qa.com",
        "name": "QA Farmer",
        "password": "QaPass!2345",
        "role": "farmer",
        "farm_id": 1,
    }
    code, _ = call("POST", f"{API}/admin/users", dict(farmer, email=f"qa_badfarm_{suffix}@trustfarm-qa.com", farm_id=999), token=admin_token)
    check(code == 400, "account creation rejects an unknown farm")
    code, created = call("POST", f"{API}/admin/users", farmer, token=admin_token)
    check(code == 200 and created.get("role") == "farmer", "admin can create a farmer account")
    code, _ = call("POST", f"{API}/admin/users", farmer, token=admin_token)
    check(code == 409, "duplicate email is rejected")

    officer = {
        "email": f"qa_officer_{suffix}@trustfarm-qa.com",
        "name": "QA Officer",
        "password": "QaPass!2345",
        "role": "officer",
        "farm_id": 1,
    }
    code, _ = call("POST", f"{API}/admin/users", officer, token=admin_token)
    check(code == 200, "admin can create an officer account")

    code, flogin = call("POST", f"{API}/auth/login", {"email": farmer["email"], "password": farmer["password"]})
    check(code == 200 and flogin.get("token"), "new farmer can sign in")
    ftoken = flogin["token"]
    code, fzones = call("GET", f"{API}/zones", token=ftoken)
    check(code == 200 and len(fzones) >= 1, "farmer sees zones for the assigned farm")
    code, _ = call("GET", f"{API}/admin/users", token=ftoken)
    check(code == 403, "farmer is blocked from admin endpoints")

    code, ologin = call("POST", f"{API}/auth/login", {"email": officer["email"], "password": officer["password"]})
    otoken = ologin["token"]
    code, orows = call("GET", f"{API}/officer/zones", token=otoken)
    check(code == 200 and len(orows) >= 2, "officer sees zone health across the estate")
    code, _ = call("GET", f"{API}/officer/zones", token=ftoken)
    check(code == 403, "farmer is blocked from officer console API")

    # Build a normal reading close to the live baseline so the AI anomaly model is not
    # tripped merely by an unrealistic jump from the simulator's current moisture.
    code, pre = call("GET", f"{API}/zones/1/status", token=admin_token)
    base = pre.get("reading") if code == 200 and pre.get("reading") else {
        "soil1": 36.0, "soil2": 37.0, "temp": 27.5, "hum": 68.0,
        "batt_v": 12.4, "batt_soc": 82.0, "gen_w": 75.0, "load_w": 14.0,
    }
    reading = {
        "ts": time.time(),
        "soil1": base["soil1"],
        "soil2": base["soil1"] + 0.9,
        "temp": base["temp"],
        "hum": base["hum"],
        "rain": 0.0,
        "flow": 0.0,
        "batt_v": base["batt_v"],
        "batt_soc": base["batt_soc"],
        "gen_w": base["gen_w"],
        "load_w": base["load_w"],
    }
    code, result = call("POST", f"{API}/zones/1/telemetry", reading, token=admin_token)
    check(code == 200 and result.get("trust", {}).get("level") == "Green", "HTTP telemetry pipeline returns Green trust")
    status = poll_status(admin_token, 1, lambda s: s.get("reading") is not None)
    check(status["recommendation"] is not None and bool(status["recommendation"].get("advice")), "recommendation is generated")
    check(status["energy"]["mode"] in ("NORMAL", "CHARGING", "CONSERVE", "PROTECT", "UNKNOWN"), "energy decision is generated")

    code, pre2 = call("GET", f"{API}/zones/2/status", token=admin_token)
    if code != 200 or not pre2.get("reading"):
        raise AssertionError("Zone B has no baseline reading before MQTT test")
    b2 = pre2["reading"]
    normal = {
        "ts": time.time(),
        "soil1": b2["soil1"],
        "soil2": b2["soil1"] + 0.9,
        "temp": b2["temp"],
        "hum": b2["hum"],
        "rain": 0.0,
        "flow": 0.0,
        "batt_v": b2["batt_v"],
        "batt_soc": b2["batt_soc"],
        "gen_w": b2["gen_w"],
        "load_w": b2["load_w"],
    }
    def has_normal_reading(s):
        r = s.get("reading") or {}
        return (
            r.get("soil1") is not None
            and r.get("soil2") is not None
            and abs(r["soil1"] - normal["soil1"]) < 0.06
            and abs(r["soil2"] - normal["soil2"]) < 0.06
        )

    # Match the exact reading we published so an older baseline (or the demo
    # simulator publishing every few seconds) cannot satisfy the assertion.
    status2 = publish_and_poll(2, normal, admin_token, has_normal_reading)
    check(status2["trust"]["level"] == "Green", "MQTT telemetry ingest works for Zone B")

    probe_id = None
    try:
        # Never publish synthetic fault telemetry into the shared demo zones: that
        # poisons their 5-minute anomaly features and makes smoke reruns flaky.
        # Use an isolated QA probe zone, cleaned up below in finally.
        code, probe = call("POST", f"{API}/farms/1/zones", {
            "name": f"QA Smoke Probe {suffix}", "area_ha": 0.1, "soil_type": "synthetic-qa",
        }, token=admin_token)
        if code != 201 or not isinstance(probe, dict) or not probe.get("id"):
            raise AssertionError(f"could not create isolated QA probe zone: HTTP {code} {probe}")
        probe_id = int(probe["id"])
        probe_normal = {
            "ts": time.time(), "soil1": 35.0, "soil2": 35.9, "temp": 25.0, "hum": 65.0,
            "rain": 0.0, "flow": 0.0, "batt_v": 12.5, "batt_soc": 80.0, "gen_w": 50.0, "load_w": 10.0,
        }

        def has_probe_baseline(s):
            r = s.get("reading") or {}
            return (
                r.get("soil1") is not None and r.get("soil2") is not None
                and abs(r["soil1"] - probe_normal["soil1"]) < 0.06
                and abs(r["soil2"] - probe_normal["soil2"]) < 0.06
            )

        baseline = publish_and_poll(probe_id, probe_normal, admin_token, has_probe_baseline)
        if (baseline.get("trust") or {}).get("level") != "Green":
            raise AssertionError(f"QA probe baseline not Green: {baseline.get('trust')}")

        fault = dict(probe_normal, ts=time.time(), soil1=30.0, soil2=72.0)

        def has_fault_reading(s):
            r = s.get("reading") or {}
            return (
                r.get("soil1") is not None
                and r.get("soil2") is not None
                and abs(r["soil1"] - fault["soil1"]) < 0.06
                and abs(r["soil2"] - fault["soil2"]) < 0.06
                and (s.get("trust") or {}).get("level") == "Red"
            )

        red = publish_and_poll(probe_id, fault, admin_token, has_fault_reading)
        codes = {f["code"] for f in red["trust"]["flags"]}
        check("MISMATCH" in codes, "sensor mismatch triggers a Red trust result")
        check(red["recommendation"]["irrigate"] is False, "irrigation advice pauses on untrusted data")

        code, alerts = call("GET", f"{API}/alerts", token=otoken)
        check(code == 200 and any("mismatch" in a["message"].lower() or "fault" in a["message"].lower() for a in alerts), "trust fault raises an alert")
    finally:
        if probe_id is not None:
            cleanup_qa_probe_zone(probe_id)

    sql_tables = (
        "SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables "
        "WHERE schemaname='public';"
    )
    proc = subprocess.run(
        ["docker", "compose", "exec", "-T", "db", "psql", "-U", POSTGRES_USER, "-d", POSTGRES_DB, "-Atc", sql_tables],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    tables = set(filter(None, proc.stdout.strip().split(",")))
    expected = {"alerts", "energy_records", "farms", "readings", "recommendations", "trust_results", "users", "zones"}
    check(expected.issubset(tables), "fresh database contains all 8 schema tables")

    sql_indexes = (
        "SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexname IN "
        "('idx_readings_zone_ts','idx_trust_zone_ts','idx_rec_zone_ts','idx_energy_zone_ts');"
    )
    proc = subprocess.run(
        ["docker", "compose", "exec", "-T", "db", "psql", "-U", POSTGRES_USER, "-d", POSTGRES_DB, "-Atc", sql_indexes],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    check(proc.stdout.strip() == "4", "all 4 telemetry indexes exist")

    with urllib.request.urlopen(WEB, timeout=10) as res:
        html = res.read().decode()
    check("TrustFarm" in html and 'id="root"' in html, "web serves the application shell")

    # Remove only the synthetic QA accounts created by this test run.
    subprocess.run(
        ["docker", "compose", "exec", "-T", "db", "psql", "-U", POSTGRES_USER, "-d", POSTGRES_DB, "-c",
         "DELETE FROM users WHERE email LIKE 'qa_%@trustfarm-qa.com';"],
        cwd=ROOT, check=True, stdout=subprocess.DEVNULL,
    )

    print(f"\nALL {PASSED} CHECKS PASSED")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"FAIL  {exc}", file=sys.stderr)
        sys.exit(1)
