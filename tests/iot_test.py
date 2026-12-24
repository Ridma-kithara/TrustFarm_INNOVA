"""End-to-end IoT provisioning, MQTT isolation, telemetry validation, DLQ and replay tests.

Requires the Docker Compose stack with the hardened Mosquitto dynamic-security broker.
Run: python3 tests/iot_test.py
"""
from __future__ import annotations

import hashlib
import json
import sys
import time
import traceback

from harness import (
    admin_credentials, admin_token, call, cleanup_qa, expect, login, mqtt_probe, new_suffix,
    owner_exec, rls_exec, wait_health,
)

STEPS = 0


def ok(label: str, detail: str = ""):
    global STEPS
    STEPS += 1
    print(f"  PASS {STEPS:03d} {label}" + (f" — {detail}" if detail else ""))


def create_tenant(platform_token: str, suffix: str, tag: str, password: str):
    email = f"qa_e2e_{suffix}_iot{tag}@trustfarm-qa.com"
    org = expect(call("POST", "/platform/customers", {
        "name": f"QA IoT {tag} {suffix}", "slug": f"qa-e2e-{suffix}-iot-{tag}",
        "country": "LK", "plan_code": "qa-iot", "owner_email": email,
    }, token=platform_token), 201, f"create tenant {tag}")
    expect(call("POST", "/auth/invitations/accept", {
        "token": org["owner_invite_token"], "password": password, "name": f"IoT Owner {tag}"},
        None), 200, "accept owner invite")
    session = expect(login(email, password), 200, f"login tenant {tag}")
    expect(call("POST", f"/platform/customers/{org['id']}/status", {
        "status": "active", "reason": "QA IoT activation"}, token=platform_token), 200, "activate tenant")
    return {"id": org["id"], "email": email, "token": session["token"], "user": session["user"],
            "password": password}


def poll_until(fn, label: str, timeout: float = 30.0, interval: float = 0.5):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = fn()
        if last:
            return last
        time.sleep(interval)
    raise AssertionError(f"timed out waiting for {label}; last={str(last)[:300]}")


def readings_for(token: str, zone_id: int):
    return expect(call("GET", f"/zones/{zone_id}/readings?hours=24", token=token), 200, "zone readings")


def dead_letters(ptoken: str):
    return expect(call("GET", "/platform/dead-letters", token=ptoken), 200, "platform dead letters")


def find_dl(token: str, *, predicate, timeout: float = 25.0):
    def check():
        for row in dead_letters(token):
            if predicate(row):
                return row
        return None
    return poll_until(check, "dead letter entry", timeout=timeout)


def run():
    suffix = new_suffix()
    password = "Qa-iot-Strong-Pass-2026!"
    admin_email, admin_pw = admin_credentials()
    wait_health()
    cleanup_qa()
    ok("pre-test synthetic QA cleanup")

    demo = expect(login(admin_email, admin_pw), 200, "demo admin login")
    platform_m = next(m for m in demo["user"]["memberships"] if m["org_type"] == "platform")
    platform_org_id = platform_m["org_id"]
    platform_token, _ = admin_token(platform_org_id)

    tenant = create_tenant(platform_token, suffix, "a", password)
    tok = tenant["token"]
    tenant_b = create_tenant(platform_token, suffix, "b", password)
    btok = tenant_b["token"]
    ok("synthetic tenants ready")

    farm = expect(call("POST", "/farms", {"name": "IoT Farm", "crop": "Tomato"}, token=tok), 201, "farm")
    zones = {}
    for key, name in (("main", "IoT Main"), ("replay", "IoT Replay"), ("later", "IoT Later"),
                      ("rate", "IoT Rate"), ("legacy", "IoT Legacy")):
        zones[key] = expect(call("POST", f"/farms/{farm['id']}/zones", {"name": name, "area_ha": 0.5},
                                 token=tok), 201, f"zone {key}")
    zone = {k: v["id"] for k, v in zones.items()}

    # Platform inventory registration
    serials = {k: f"QA-E2E-IOT-{suffix}-{k.upper()}" for k in ("main", "replay", "later", "rate")}
    devices = {}
    for key, serial in serials.items():
        d = expect(call("POST", "/platform/devices", {
            "serial_uid": serial, "model": "esp32-trustfarm", "hardware_revision": "revA"}, token=platform_token),
            201, f"register device {key}")
        assert d["status"] == "inventory" and d["org_id"] is None
        devices[key] = d
    plist = expect(call("GET", "/platform/devices", token=platform_token), 200, "platform device list")
    assert {d["id"] for d in devices.values()}.issubset({d["id"] for d in plist})
    expect(call("POST", "/platform/devices", {"serial_uid": serials["main"]}, token=platform_token), 409,
           "duplicate serial rejected")
    expect(call("POST", "/platform/devices", {"serial_uid": "bad serial!"}, token=platform_token), 400,
           "invalid serial rejected")
    expect(call("POST", "/platform/devices", {"serial_uid": f"QA-E2E-IOT-{suffix}-X"}, token=tok), 403,
           "customer cannot register platform inventory device")
    expect(call("GET", "/platform/devices", token=tok), 403, "customer cannot list platform inventory")
    ok("platform device inventory registration and validation")

    # Provisioning tokens + claim
    def provision(key, zone_key):
        body = {"farm_id": farm["id"], "device_id": devices[key]["id"], "expires_minutes": 30}
        if zone_key is not None:
            body["zone_id"] = zone[zone_key]
        r = expect(call("POST", "/provisioning/tokens", body, token=tok), 201, f"provision token {key}")
        assert r["token"] and r["token"].startswith("qa") is False
        return r

    ptoken_main = provision("main", "main")
    # Claim errors leave token unconsumed
    expect(call("POST", "/provisioning/claim", {
        "token": ptoken_main["token"], "serial_uid": serials["replay"]}, token=tok), 400,
        "claim with mismatched serial rejected")
    expect(call("POST", "/provisioning/claim", {
        "token": "invalid-token", "serial_uid": serials["main"]}, token=tok), 404, "invalid claim token")
    expect(call("POST", "/provisioning/claim", {
        "token": ptoken_main["token"], "serial_uid": serials["main"]}, token=btok), 404,
        "cross-tenant claim rejected")
    claimed = expect(call("POST", "/provisioning/claim", {
        "token": ptoken_main["token"], "serial_uid": serials["main"],
        "firmware_version": "qa-fw-1.0"}, token=tok), 200, "claim device main")
    assert claimed["device"]["status"] == "commissioning"
    assert claimed["mqtt"]["username"] == f"tf-dev-{serials['main']}"
    assert claimed["mqtt"]["client_id"] == f"device:{serials['main']}"
    assert claimed["mqtt"]["telemetry_topic"] == f"tf/v1/devices/{serials['main']}/telemetry"
    expect(call("POST", "/provisioning/claim", {
        "token": ptoken_main["token"], "serial_uid": serials["main"]}, token=tok), 400,
        "claim token single use")
    # Secret only stored hashed
    secret_main = claimed["mqtt"]["password"]
    cred_rows = owner_exec(
        f"SELECT secret_hash, status FROM device_credentials WHERE device_id = {devices['main']['id']}")["results"][0]["rows"]
    assert len(cred_rows) == 1 and cred_rows[0]["status"] == "active"
    assert cred_rows[0]["secret_hash"] == hashlib.sha256(secret_main.encode()).hexdigest()
    assert secret_main not in cred_rows[0]["secret_hash"]
    dview = expect(call("GET", f"/devices/{devices['main']['id']}", token=tok), 200, "get device")
    assert "password" not in json.dumps(dview).lower() and dview["assignment"]["zone_id"] == zone["main"]
    assert dview["firmware_version"] == "qa-fw-1.0"
    ok("provisioning token claim, single-use, hashed credential and assignment")

    # Provision/claim remaining devices
    claims = {}
    for key, zone_key in (("replay", "replay"), ("later", None), ("rate", "rate")):
        pt = provision(key, zone_key)
        cl = expect(call("POST", "/provisioning/claim", {
            "token": pt["token"], "serial_uid": serials[key], "firmware_version": "qa-fw-1.0"}, token=tok),
            200, f"claim device {key}")
        claims[key] = cl["mqtt"]
    ok("devices replay/later/rate provisioned and claimed")

    # MQTT authentication & client-id binding
    mqtt_main = claimed["mqtt"]
    conn = mqtt_probe({"action": "connect", "username": mqtt_main["username"],
                       "password": mqtt_main["password"], "client_id": mqtt_main["client_id"]})
    assert conn["connected"] is True and conn["rc"] == 0, conn
    bad_pw = mqtt_probe({"action": "connect", "username": mqtt_main["username"],
                         "password": "wrong-password-xyz", "client_id": mqtt_main["client_id"]})
    assert bad_pw["connected"] is False, bad_pw
    bad_cid = mqtt_probe({"action": "connect", "username": mqtt_main["username"],
                          "password": mqtt_main["password"], "client_id": "device:other-client"})
    assert bad_cid["connected"] is False, bad_cid
    ok("per-device MQTT credentials and client-id pinning")

    # ACL: device cannot subscribe to telemetry or publish another device's topic
    acl_sub = mqtt_probe({
        "action": "acl", "listener_user": mqtt_main["username"], "listener_password": mqtt_main["password"],
        "listener_client_id": mqtt_main["client_id"], "subscribe_topic": mqtt_main["telemetry_topic"],
        "publisher_user": "@operator", "publisher_client_id": "tf-acl-operator",
        "publish_topic": f"tf/v1/devices/{serials['main']}/status", "payload": {"event": "acl-probe"},
    })
    assert acl_sub["listener_connected"] is True, acl_sub
    assert acl_sub["received"] == [], acl_sub
    codes = acl_sub.get("subscribe_codes")
    assert codes and all(code != 0 for code in codes), f"device subscribe should be denied: {acl_sub}"
    acl_pub = mqtt_probe({
        "action": "acl", "listener_user": "@backend", "listener_client_id": "tf-acl-listener",
        "subscribe_topic": mqtt_main["telemetry_topic"],
        "publisher_user": claims["replay"]["username"], "publisher_password": claims["replay"]["password"],
        "publisher_client_id": claims["replay"]["client_id"],
        "publish_topic": mqtt_main["telemetry_topic"],
        "payload": {"schema_version": 1, "sequence": 1, "ts_device": int(time.time()),
                    "measurements": {"soil1": 1.0, "soil2": 2.0}},
    })
    assert acl_pub["listener_connected"] is True, acl_pub
    assert acl_pub["received"] == [], f"cross-device publish must be blocked: {acl_pub}"
    ok("broker dynamic-security ACL blocks cross-device publish and device subscriptions")

    # Valid telemetry ingestion
    now = int(time.time())
    topic_main = mqtt_main["telemetry_topic"]
    payload1 = {
        "schema_version": 1, "sequence": 1, "ts_device": now, "firmware": "qa-fw-1.1",
        "measurements": {"soil1": 33.3, "soil2": 34.1, "temp": 26.2, "hum": 68.0,
                         "batt_soc": 82.0, "gen_w": 70.0, "load_w": 12.0},
    }
    pub = mqtt_probe({"action": "publish", "username": mqtt_main["username"],
                      "password": mqtt_main["password"], "client_id": mqtt_main["client_id"],
                      "topic": topic_main, "payload": payload1})
    assert pub["connected"] and pub["published"], pub
    st = poll_until(lambda: (lambda r: r.body if r.status == 200 and (r.body or {}).get("reading", {}).get("soil1") == 33.3 else None)(
        call("GET", f"/zones/{zone['main']}/status", token=tok)), "valid MQTT telemetry ingestion")
    assert st["trust"] is not None and st["recommendation"] is not None and st["advisory_only"] is True
    dmain = expect(call("GET", f"/devices/{devices['main']['id']}", token=tok), 200, "device after telemetry")
    assert dmain["status"] == "active" and dmain["health"] == "online" and dmain["firmware_version"] == "qa-fw-1.1"
    health = expect(call("GET", f"/devices/{devices['main']['id']}/health", token=tok), 200, "device health")
    assert health["last_reading_at"] and health["health"] == "online"
    hist = expect(call("GET", f"/devices/{devices['main']['id']}/history", token=tok), 200, "device history")
    assert len(hist) >= 1 and hist[0]["zone_id"] == zone["main"]
    ok("valid per-device MQTT telemetry -> trust/advice/device health")

    # Duplicate replay identical payload
    mqtt_probe({"action": "publish", "username": mqtt_main["username"],
                "password": mqtt_main["password"], "client_id": mqtt_main["client_id"],
                "topic": topic_main, "payload": payload1})
    time.sleep(1.5)
    rs = readings_for(tok, zone["main"])
    assert sum(1 for r in rs if r["soil1"] == 33.3) == 1, "duplicate MQTT payload must create one reading"
    # Next sequence accepted
    payload2 = dict(payload1, sequence=2, ts_device=int(time.time()), measurements=dict(payload1["measurements"], soil1=33.9))
    mqtt_probe({"action": "publish", "username": mqtt_main["username"],
                "password": mqtt_main["password"], "client_id": mqtt_main["client_id"],
                "topic": topic_main, "payload": payload2})
    poll_until(lambda: (lambda r: r.status == 200 and r.body.get("reading", {}).get("soil1") == 33.9)(
        call("GET", f"/zones/{zone['main']}/status", token=tok)), "next sequence telemetry")
    ok("idempotent duplicate handling and subsequent sequence processing")

    # Clock skew: server receive time authoritative, clock skew flagged and trust downgraded
    skew_payload = dict(payload1, sequence=3, ts_device=int(time.time()) - 900,
                        measurements=dict(payload1["measurements"], soil1=32.5))
    mqtt_probe({"action": "publish", "username": mqtt_main["username"],
                "password": mqtt_main["password"], "client_id": mqtt_main["client_id"],
                "topic": topic_main, "payload": skew_payload})
    st_skew = poll_until(lambda: (lambda r: r.body if r.status == 200 and (r.body or {}).get("reading", {}).get("soil1") == 32.5 else None)(
        call("GET", f"/zones/{zone['main']}/status", token=tok)), "clock-skew reading ingestion")
    skew_codes = {f["code"] for f in st_skew["trust"]["flags"]}
    assert "CLOCK_SKEW" in skew_codes, st_skew["trust"]
    assert st_skew["trust"]["level"] == "Amber"
    ts_row = owner_exec(
        f"SELECT ts, device_ts FROM readings WHERE zone_id = {zone['main']} AND soil1 = 32.5 ORDER BY id DESC LIMIT 1")["results"][0]["rows"][0]
    from datetime import datetime
    ts_server = datetime.fromisoformat(ts_row["ts"].replace("Z", "+00:00"))
    ts_dev = datetime.fromisoformat(ts_row["device_ts"].replace("Z", "+00:00"))
    assert abs((ts_server - ts_dev).total_seconds() - 900) < 40, (ts_server, ts_dev)
    assert abs((time.time() - ts_server.timestamp())) < 60
    ok("clock skew flagged as CLOCK_SKEW with server receive time authoritative")

    # Validation / hostile payloads go to DLQ and do not create readings
    before_validation = len(readings_for(tok, zone["main"]))
    bad_cases = [
        ("bad schema", {"schema_version": 99, "sequence": 10, "ts_device": int(time.time()),
                        "measurements": {"soil1": 30, "soil2": 31}}, "Unsupported schema_version"),
        ("out of range", {"schema_version": 1, "sequence": 11, "ts_device": int(time.time()),
                          "measurements": {"soil1": 150, "soil2": 31}}, "plausible range"),
        ("future timestamp", {"schema_version": 1, "sequence": 12, "ts_device": int(time.time()) + 3600,
                              "measurements": {"soil1": 30, "soil2": 31}}, "future"),
        ("stale timestamp", {"schema_version": 1, "sequence": 13, "ts_device": int(time.time()) - 40 * 86400,
                             "measurements": {"soil1": 30, "soil2": 31}}, "replay window"),
        ("missing soil", {"schema_version": 1, "sequence": 14, "ts_device": int(time.time()),
                          "measurements": {"temp": 25.0}}, "soil measurement"),
    ]
    for name, payload, expected_error in bad_cases:
        mqtt_probe({"action": "publish", "username": mqtt_main["username"],
                    "password": mqtt_main["password"], "client_id": mqtt_main["client_id"],
                    "topic": topic_main, "payload": payload})
        find_dl(platform_token, predicate=lambda r, e=expected_error: serials["main"] in (r.get("device_uid") or "") and e in r["error"])
    # Malformed JSON via ephemeral broker operator injector (scoped to the test topic, revoked after publish)
    mqtt_probe({"action": "publish", "username": "@operator", "client_id": "tf-qa-raw",
                "topic": topic_main, "payload": "{not-json"})
    find_dl(platform_token, predicate=lambda r: r["error"] == "Invalid JSON")
    # Unknown device via ephemeral broker operator injector
    unknown_uid = f"QA-E2E-UNKNOWN-{suffix}"
    mqtt_probe({"action": "publish", "username": "@operator", "client_id": "tf-qa-unknown",
                "topic": f"tf/v1/devices/{unknown_uid}/telemetry",
                "payload": {"schema_version": 1, "sequence": 1, "ts_device": int(time.time()),
                            "measurements": {"soil1": 20, "soil2": 21}}})
    unknown_dl = find_dl(platform_token, predicate=lambda r: r["device_uid"] == unknown_uid)
    assert unknown_dl["org_id"] is None and "Unknown device" in unknown_dl["error"]
    # Raw broker publish to unknown topic not subscribed is ignored; tenant cannot read platform DLQ
    expect(call("GET", "/platform/dead-letters", token=tok), 403, "tenant cannot list platform DLQ")
    expect(call("GET", "/platform/dead-letters", token=btok), 403, "tenant B cannot list platform DLQ")
    after_validation = len(readings_for(tok, zone["main"]))
    assert after_validation == before_validation, (before_validation, after_validation)
    # RLS: tenant context cannot see tenant-less unknown-device dead letter; platform can
    rls = rls_exec([
        {"new_tx": True, "context": {"org_id": tenant["id"]},
         "sql": "SELECT count(*) AS c FROM telemetry_dead_letters WHERE device_uid = :u", "params": {"u": unknown_uid}},
        {"new_tx": True, "context": {"org_id": tenant["id"]},
         "sql": "SELECT count(*) AS c FROM telemetry_dead_letters WHERE org_id <> :o", "params": {"o": tenant["id"]}},
        {"new_tx": True, "context": {"platform": True},
         "sql": "SELECT count(*) AS c FROM telemetry_dead_letters WHERE device_uid = :u", "params": {"u": unknown_uid}},
    ])["results"]
    assert rls[0]["rows"][0]["c"] == 0 and rls[1]["rows"][0]["c"] == 0, rls
    assert rls[2]["rows"][0]["c"] >= 1, rls
    ok("malformed/unknown/out-of-range/future/stale payloads dead-lettered with RLS protection")

    # Replay x10 -> exactly one reading/trust/recommendation/energy row
    mqtt_replay = claims["replay"]
    replay_payload = {
        "schema_version": 1, "sequence": 1, "ts_device": int(time.time()),
        "measurements": {"soil1": 41.1, "soil2": 42.2, "temp": 25.0, "hum": 70.0, "batt_soc": 80.0,
                         "gen_w": 60.0, "load_w": 10.0},
    }
    topic_replay = f"tf/v1/devices/{serials['replay']}/telemetry"
    res = mqtt_probe({"action": "publish_many", "username": mqtt_replay["username"],
                      "password": mqtt_replay["password"], "client_id": mqtt_replay["client_id"],
                      "items": [{"topic": topic_replay, "payload": replay_payload} for _ in range(10)]})
    assert res["connected"] and all(res["results"]), res
    def replay_counts():
        row = owner_exec(
            f"SELECT (SELECT count(*) FROM readings WHERE zone_id = {zone['replay']}) AS readings, "
            f"(SELECT count(*) FROM trust_results WHERE zone_id = {zone['replay']}) AS trusts, "
            f"(SELECT count(*) FROM recommendations WHERE zone_id = {zone['replay']}) AS recs, "
            f"(SELECT count(*) FROM energy_records WHERE zone_id = {zone['replay']}) AS energies"
        )["results"][0]["rows"][0]
        return row if row["energies"] >= 1 else None
    counts = poll_until(replay_counts, "replay x10 ingestion", timeout=30)
    time.sleep(2.0)  # allow any late duplicates to surface
    counts = owner_exec(
        f"SELECT (SELECT count(*) FROM readings WHERE zone_id = {zone['replay']}) AS readings, "
        f"(SELECT count(*) FROM trust_results WHERE zone_id = {zone['replay']}) AS trusts, "
        f"(SELECT count(*) FROM recommendations WHERE zone_id = {zone['replay']}) AS recs, "
        f"(SELECT count(*) FROM energy_records WHERE zone_id = {zone['replay']}) AS energies"
    )["results"][0]["rows"][0]
    assert counts == {"readings": 1, "trusts": 1, "recs": 1, "energies": 1}, counts
    ok("replaying identical QoS message x10 creates exactly one reading/trust/recommendation/energy")

    # Dead-letter controlled replay workflow (unassigned device -> assign -> replay)
    mqtt_later = claims["later"]
    later_payload = {"schema_version": 1, "sequence": 1, "ts_device": int(time.time()),
                     "measurements": {"soil1": 44.4, "soil2": 45.5, "temp": 26.0, "hum": 70.0,
                                      "batt_soc": 85.0, "gen_w": 50.0, "load_w": 11.0}}
    mqtt_probe({"action": "publish", "username": mqtt_later["username"],
                "password": mqtt_later["password"], "client_id": mqtt_later["client_id"],
                "topic": f"tf/v1/devices/{serials['later']}/telemetry", "payload": later_payload})
    dl_later = find_dl(platform_token, predicate=lambda r: r["device_uid"] == serials["later"]
                       and "no active zone assignment" in r["error"])
    assert dl_later["org_id"] == tenant["id"]
    expect(call("POST", f"/platform/dead-letters/{dl_later['id']}/replay", {"reason": "valid reason"},
                token=tok), 403, "tenant cannot replay dead letter")
    expect(call("POST", f"/platform/dead-letters/{dl_later['id']}/replay", {"reason": "x"},
                token=platform_token), 422, "replay reason length enforced")
    expect(call("POST", f"/platform/dead-letters/{dl_later['id']}/replay", {"reason": "Device unassigned; retry"},
                token=platform_token), 422, "replay of still-invalid entry rejected")
    expect(call("POST", f"/devices/{devices['later']['id']}/assign", {"zone_id": zone["later"], "reason": "QA install"},
                token=tok), 200, "assign later device to zone")
    rep = expect(call("POST", f"/platform/dead-letters/{dl_later['id']}/replay", {
        "reason": "Device assigned to zone; replaying queued reading"}, token=platform_token), 200, "replay accepted")
    assert rep["replayed"] is True and rep["result"]["ok"] is True
    expect(call("POST", f"/platform/dead-letters/{dl_later['id']}/replay", {
        "reason": "Duplicate replay attempt"}, token=platform_token), 409, "dead letter single replay")
    poll_until(lambda: (lambda r: r.status == 200 and r.body.get("reading", {}).get("soil1") == 44.4)(
        call("GET", f"/zones/{zone['later']}/status", token=tok)), "replayed reading visible")
    # Tenant-less dead letters cannot be replayed
    expect(call("POST", f"/platform/dead-letters/{unknown_dl['id']}/replay", {
        "reason": "Attempt replay unknown device"}, token=platform_token), 409,
        "unknown-device dead letter cannot be auto-replayed")
    aud = expect(call("GET", "/audit-events?action=dead_letter.replayed&limit=20", token=platform_token),
                 200, "replay audit")
    assert any(i["resource_id"] == str(dl_later["id"]) for i in aud["items"]), aud
    ok("controlled dead-letter replay with validation, single-use and audit")

    # Credential rotation
    old_main = mqtt_main
    rot = expect(call("POST", f"/devices/{devices['main']['id']}/rotate-credential", {}, token=tok),
                 200, "rotate device credential")
    assert rot["password"] != old_main["password"] and rot["username"] == old_main["username"]
    old_conn = mqtt_probe({"action": "connect", "username": old_main["username"],
                           "password": old_main["password"], "client_id": old_main["client_id"]})
    assert old_conn["connected"] is False, old_conn
    new_conn = mqtt_probe({"action": "connect", "username": rot["username"],
                           "password": rot["password"], "client_id": rot["client_id"]})
    assert new_conn["connected"] is True, new_conn
    active_creds = owner_exec(
        f"SELECT count(*) AS c FROM device_credentials WHERE device_id = {devices['main']['id']} AND status = 'active'"
    )["results"][0]["rows"][0]["c"]
    assert active_creds == 1
    payload4 = dict(payload1, sequence=4, ts_device=int(time.time()),
                    measurements=dict(payload1["measurements"], soil1=34.7))
    pub4 = mqtt_probe({"action": "publish", "username": rot["username"], "password": rot["password"],
                       "client_id": rot["client_id"], "topic": topic_main, "payload": payload4})
    assert pub4["connected"] and pub4["published"], pub4
    poll_until(lambda: (lambda r: r.status == 200 and r.body.get("reading", {}).get("soil1") == 34.7)(
        call("GET", f"/zones/{zone['main']}/status", token=tok)), "telemetry after rotation")
    ok("device credential rotation invalidates old broker secret and keeps telemetry working")

    # Device revocation (stolen) blocks broker and ingestion even via shared account
    rev = expect(call("POST", f"/devices/{devices['replay']['id']}/revoke", {
        "reason": "QA theft simulation", "status": "stolen"}, token=tok), 200, "revoke stolen device")
    assert rev["status"] == "stolen" and rev["blocklisted"] is True
    blocked_conn = mqtt_probe({"action": "connect", "username": mqtt_replay["username"],
                               "password": mqtt_replay["password"], "client_id": mqtt_replay["client_id"]})
    assert blocked_conn["connected"] is False, blocked_conn
    stolen_payload = dict(replay_payload, sequence=2, ts_device=int(time.time()),
                          measurements=dict(replay_payload["measurements"], soil1=55.5))
    mqtt_probe({"action": "publish", "username": "@operator", "client_id": "tf-qa-stolen",
                "topic": topic_replay, "payload": stolen_payload})
    dl_stolen = find_dl(platform_token, predicate=lambda r: r["device_uid"] == serials["replay"]
                        and "not active (stolen)" in r["error"])
    assert dl_stolen["org_id"] == tenant["id"]
    expect(call("POST", f"/platform/dead-letters/{dl_stolen['id']}/replay", {
        "reason": "Attempt replay from stolen device"}, token=platform_token), 422,
        "stolen-device dead letter replay rejected")
    ok("device revocation deletes broker client and ingestion refuses stolen device")

    # Rate limit (limit 120/min) on dedicated device
    mqtt_rate = claims["rate"]
    topic_rate = f"tf/v1/devices/{serials['rate']}/telemetry"
    base_ts = int(time.time())
    items = [{"topic": topic_rate, "payload": {
        "schema_version": 1, "sequence": i, "ts_device": base_ts + (i // 2),
        "measurements": {"soil1": 40.0 + (i % 5) * 0.1, "soil2": 41.0, "temp": 25.0, "hum": 70.0,
                         "batt_soc": 85.0, "gen_w": 50.0, "load_w": 10.0}}} for i in range(1, 125)]
    rate_res = mqtt_probe({"action": "publish_many", "username": mqtt_rate["username"],
                           "password": mqtt_rate["password"], "client_id": mqtt_rate["client_id"],
                           "items": items}, timeout=120)
    assert rate_res["connected"] and all(rate_res["results"]), rate_res
    find_dl(platform_token, predicate=lambda r: r["device_uid"] == serials["rate"]
            and "rate limit" in r["error"].lower(), timeout=90)
    def rate_count():
        c = owner_exec(f"SELECT count(*) AS c FROM readings WHERE zone_id = {zone['rate']}")["results"][0]["rows"][0]["c"]
        return c if c >= 120 else None
    accepted = poll_until(rate_count, "rate-limited device ingestion", timeout=90, interval=1.0)
    time.sleep(3.0)
    final_count = owner_exec(f"SELECT count(*) AS c FROM readings WHERE zone_id = {zone['rate']}")["results"][0]["rows"][0]["c"]
    assert 110 <= final_count <= 121 and final_count == accepted, (accepted, final_count)
    ok("per-device telemetry rate limit dead-letters excess publishes", f"accepted={final_count}")

    # Legacy bridge compatibility on dedicated zone
    legacy_topic = f"trustfarm/zone/{zone['legacy']}/telemetry"
    legacy_payload = {"ts": time.time(), "soil1": 41.0, "soil2": 42.0, "temp": 25.0, "hum": 70.0,
                      "batt_soc": 80.0, "gen_w": 40.0, "load_w": 12.0}
    lpub = mqtt_probe({"action": "publish", "username": "@backend", "client_id": "tf-qa-legacy",
                       "topic": legacy_topic, "payload": legacy_payload})
    assert lpub["connected"] and lpub["published"], lpub
    poll_until(lambda: (lambda r: r.status == 200 and r.body.get("reading", {}).get("soil1") == 41.0)(
        call("GET", f"/zones/{zone['legacy']}/status", token=tok)), "legacy bridge telemetry")
    legacy_dev = owner_exec(
        f"SELECT id, serial_uid, status FROM devices WHERE serial_uid = 'legacy-zone-{zone['legacy']}'")["results"][0]["rows"]
    assert legacy_dev and legacy_dev[0]["status"] == "active"
    lpub2 = mqtt_probe({"action": "publish", "username": "@backend", "client_id": "tf-qa-legacy",
                        "topic": legacy_topic, "payload": {"soil1": 43.0, "ts": time.time() + 3600}})
    assert lpub2["published"]
    find_dl(platform_token, predicate=lambda r: r["device_uid"] == f"legacy-zone-{zone['legacy']}"
            and "future" in r["error"].lower())
    ok("legacy MQTT bridge ingests validated readings and dead-letters future timestamp")

    # Cross-tenant device access denial
    expect(call("GET", f"/devices/{devices['main']['id']}", token=btok), 404, "B cannot read A device")
    expect(call("POST", f"/devices/{devices['main']['id']}/rotate-credential", {}, token=btok), 404,
           "B cannot rotate A device credential")
    expect(call("POST", f"/devices/{devices['main']['id']}/revoke", {"reason": "hijack", "status": "retired"},
                token=btok), 404, "B cannot revoke A device")
    expect(call("GET", f"/zones/{zone['main']}/status", token=btok), 404, "B cannot read A zone status")
    expect(call("GET", f"/devices/{devices['main']['id']}/health", token=btok), 404,
           "B cannot read A device health")
    bdevices = expect(call("GET", "/devices", token=btok), 200, "B device list")
    assert all(d["id"] != devices["main"]["id"] for d in bdevices)
    ok("cross-tenant device and telemetry isolation")

    return {"suffix": suffix}


if __name__ == "__main__":
    result = None
    failed = None
    try:
        result = run()
        print(f"\nALL {STEPS} IOT CHECKS PASSED")
    except Exception:
        failed = traceback.format_exc()
        print("\nFAILED:\n" + failed)
    finally:
        try:
            cleanup_qa()
            print("synthetic QA data cleaned up")
        except Exception as exc:
            print(f"WARNING cleanup failed: {exc}")
            if not failed:
                failed = f"cleanup failed: {exc}"
    sys.exit(1 if failed else 0)
