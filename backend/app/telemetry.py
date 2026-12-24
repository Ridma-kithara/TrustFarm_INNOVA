"""Hostile-input-safe telemetry ingestion for MQTT (new device topics + legacy bridge)."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .db import SessionLocal, set_context
from .models import (
    Device, DeviceAssignment, DeviceCredential, DeviceEvent, TelemetryDeadLetter, Zone,
)
from .pipeline import TelemetryError, ensure_legacy_device, legacy_device_for_zone, process_reading, validate_measurements

log = logging.getLogger("trustfarm.ingest")

DEVICE_TOPIC_RE = re.compile(r"^tf/v1/devices/([A-Za-z0-9_.:-]{1,128})/(telemetry|status|events)$")
LEGACY_TOPIC_RE = re.compile(r"^trustfarm/zone/(\d+)/telemetry$")
_rate_buckets: dict[str, deque] = defaultdict(deque)
_rate_lock = threading.Lock()
_MAX_RATE_BUCKETS = 5000


def _rate_ok(key: str, limit: int | None = None) -> bool:
    limit = limit or settings.telemetry_rate_limit_per_minute
    now = time.time()
    with _rate_lock:
        q = _rate_buckets[key]
        while q and now - q[0] > 60:
            q.popleft()
        allowed = len(q) < limit
        if allowed:
            q.append(now)
        # Bound memory under hostile/random device identities.
        if len(_rate_buckets) > _MAX_RATE_BUCKETS:
            for k in list(_rate_buckets.keys()):
                if len(_rate_buckets) <= _MAX_RATE_BUCKETS:
                    break
                if k == key:
                    continue
                dq = _rate_buckets.get(k)
                if not dq or now - dq[-1] > 120:
                    _rate_buckets.pop(k, None)
    return allowed


def _dead_letter(db: Session, *, org_id: Optional[int], device_uid: Optional[str], topic: str,
                 payload, error: str, platform: bool = False) -> None:
    set_context(db, org_id=org_id, platform=platform and org_id is None)
    if org_id is not None:
        set_context(db, org_id=org_id, platform=False)
    safe_payload = payload if isinstance(payload, dict) else {"raw": str(payload)[:2000]}
    db.add(TelemetryDeadLetter(org_id=org_id, device_uid=device_uid, topic=topic[:300],
                               payload=safe_payload, error=error[:500]))
    db.commit()


def _device_for_uid(db: Session, uid: str) -> tuple[Optional[Device], Optional[DeviceAssignment], Optional[Zone]]:
    # Narrow platform-context lookup because the tenant is derived from the device identity.
    set_context(db, platform=True)
    device = db.scalar(select(Device).where(Device.serial_uid == uid))
    if not device:
        return None, None, None
    if device.org_id is None:
        return device, None, None
    set_context(db, org_id=device.org_id, platform=False)
    assignment = db.scalar(
        select(DeviceAssignment).where(
            DeviceAssignment.device_id == device.id,
            DeviceAssignment.org_id == device.org_id,
            DeviceAssignment.removed_at.is_(None),
        ).order_by(DeviceAssignment.installed_at.desc()).limit(1)
    )
    zone = db.get(Zone, assignment.zone_id) if assignment else None
    return device, assignment, zone


def validate_device_payload(payload: dict, now: datetime) -> tuple[dict, int, Optional[int], datetime, list[str]]:
    errors: list[str] = []
    if not isinstance(payload, dict):
        raise TelemetryError("Payload must be a JSON object")
    try:
        encoded = json.dumps(payload)
    except Exception:
        raise TelemetryError("Payload is not JSON serialisable")
    if len(encoded.encode()) > settings.telemetry_max_payload_bytes:
        raise TelemetryError("Payload exceeds maximum size")
    schema_version = payload.get("schema_version")
    if schema_version != 1:
        raise TelemetryError(f"Unsupported schema_version: {schema_version!r}")
    sequence = payload.get("sequence")
    if isinstance(sequence, bool) or not isinstance(sequence, int) or sequence < 0:
        raise TelemetryError("sequence must be a non-negative integer")
    ts_device_raw = payload.get("ts_device")
    if isinstance(ts_device_raw, bool) or not isinstance(ts_device_raw, (int, float)):
        raise TelemetryError("ts_device must be a unix timestamp")
    raw_ts = float(ts_device_raw)
    if raw_ts > 1e11:  # device sent epoch milliseconds
        raw_ts = raw_ts / 1000.0
    try:
        device_ts = datetime.fromtimestamp(raw_ts, timezone.utc)
    except Exception:
        raise TelemetryError("ts_device is invalid")
    future_delta = (device_ts - now).total_seconds()
    if future_delta > settings.device_max_future_seconds:
        raise TelemetryError("Device timestamp is in the future beyond allowed skew")
    if (now - device_ts).total_seconds() > 30 * 24 * 3600:
        raise TelemetryError("Device timestamp is older than the accepted replay window")
    if future_delta < -settings.device_max_clock_skew_seconds:
        errors.append("clock_skew")
    measurements = payload.get("measurements")
    if not isinstance(measurements, dict):
        raise TelemetryError("measurements object is required")
    validate_measurements(measurements, require_core=True)
    return measurements, int(schema_version), int(sequence), device_ts, errors


def ingest_payload(topic: str, payload_bytes: bytes | str | dict, db: Optional[Session] = None) -> dict:
    """Validate and ingest one MQTT payload. Never raises into the MQTT callback loop."""
    own = db is None
    session = db or SessionLocal()
    now = datetime.now(timezone.utc)
    try:
        if len(payload_bytes if isinstance(payload_bytes, (bytes, bytearray)) else str(payload_bytes).encode()) > settings.telemetry_max_payload_bytes:
            _dead_letter(session, org_id=None, device_uid=None, topic=topic,
                         payload={}, error="Payload exceeds maximum size", platform=False)
            return {"ok": False, "error": "payload_too_large"}
        try:
            payload = payload_bytes if isinstance(payload_bytes, dict) else json.loads(
                payload_bytes.decode() if isinstance(payload_bytes, (bytes, bytearray)) else payload_bytes
            )
        except Exception:
            _dead_letter(session, org_id=None, device_uid=None, topic=topic, payload={}, error="Invalid JSON")
            return {"ok": False, "error": "invalid_json"}

        dev_match = DEVICE_TOPIC_RE.match(topic)
        legacy_match = LEGACY_TOPIC_RE.match(topic)
        if dev_match:
            uid, kind = dev_match.group(1), dev_match.group(2)
            device, assignment, zone = _device_for_uid(session, uid)
            if kind != "telemetry":
                if not device or device.org_id is None:
                    return {"ok": False, "error": "unknown_device"}
                if device.blocklisted_at or device.status in ("stolen", "retired", "inventory"):
                    return {"ok": True, "ignored": True, "kind": kind}
                set_context(session, org_id=device.org_id, platform=False)
                device.last_seen_at = now
                session.add(DeviceEvent(
                    org_id=device.org_id, device_id=device.id, event_type=f"device_{kind}",
                    severity="warning" if kind == "events" else "info",
                    payload=payload if isinstance(payload, dict) else {"raw": str(payload)[:1000]},
                ))
                session.commit()
                return {"ok": True, "ignored": True, "kind": kind, "device_id": device.id}
            if not device:
                _dead_letter(session, org_id=None, device_uid=uid, topic=topic, payload=payload,
                             error="Unknown device identity")
                return {"ok": False, "error": "unknown_device"}
            org_id = device.org_id
            if org_id is None:
                return _reject(session, org_id, uid, topic, payload, "Device is not claimed by a customer")
            if device.blocklisted_at or device.status in ("stolen", "retired", "inventory", "faulty"):
                return _reject(session, org_id, uid, topic, payload, f"Device is not active ({device.status})")
            if not assignment or not zone or zone.org_id != org_id or zone.status != "active":
                return _reject(session, org_id, uid, topic, payload, "Device has no active zone assignment")
            cred = session.scalar(select(DeviceCredential).where(
                DeviceCredential.device_id == device.id, DeviceCredential.status == "active"))
            if not cred:
                return _reject(session, org_id, uid, topic, payload, "Device credential is revoked")
            if not _rate_ok(f"device:{device.id}"):
                return _reject(session, org_id, uid, topic, payload, "Device publish rate limit exceeded", rate=True)
            try:
                measurements, schema_version, sequence, device_ts, flags = validate_device_payload(payload, now)
            except TelemetryError as exc:
                return _reject(session, org_id, uid, topic, payload, str(exc))
            dedupe_key = f"device:{device.id}:{int(device_ts.timestamp() * 1000)}:{sequence}"
            set_context(session, org_id=org_id, platform=False)
            device.last_seen_at = now
            if payload.get("firmware"):
                device.firmware_version = str(payload["firmware"])[:64]
            if device.status == "commissioning":
                device.status = "active"
            result = process_reading(
                session, zone.id, measurements, org_id=org_id, device_id=device.id,
                received_at=now, device_ts=device_ts, sequence=sequence,
                schema_version=schema_version, dedupe_key=dedupe_key, raw=payload, require_core=True,
                device_flags=flags,
            )
            if flags:
                result["flags"] = flags
            return {"ok": True, "device_id": device.id, "zone_id": zone.id, **result}
        if legacy_match:
            if not settings.mqtt_allow_legacy:
                return {"ok": False, "error": "legacy_topic_disabled"}
            zone_id = int(legacy_match.group(1))
            set_context(session, platform=True)
            zone = session.get(Zone, zone_id)
            if not zone:
                _dead_letter(session, org_id=None, device_uid=f"legacy-zone-{zone_id}", topic=topic,
                             payload=payload, error="Unknown legacy zone")
                return {"ok": False, "error": "unknown_zone"}
            org_id = zone.org_id
            set_context(session, org_id=org_id, platform=False)
            device = ensure_legacy_device(session, zone)
            if not _rate_ok(f"device:{device.id}"):
                return _reject(session, org_id, device.serial_uid, topic, payload, "Device publish rate limit exceeded", rate=True)
            if not isinstance(payload, dict):
                return _reject(session, org_id, device.serial_uid, topic, payload, "Payload must be an object")
            try:
                measurements = validate_measurements(payload, require_core=False)
            except TelemetryError as exc:
                return _reject(session, org_id, device.serial_uid, topic, payload, str(exc))
            device_ts = None
            raw_ts = payload.get("ts")
            if isinstance(raw_ts, (int, float)) and not isinstance(raw_ts, bool):
                try:
                    device_ts = datetime.fromtimestamp(float(raw_ts), timezone.utc)
                    if (device_ts - now).total_seconds() > settings.device_max_future_seconds:
                        return _reject(session, org_id, device.serial_uid, topic, payload,
                                       "Device timestamp is in the future beyond allowed skew")
                except Exception:
                    device_ts = None
            dedupe_src = f"legacy:{device.id}:{raw_ts}:{json.dumps(payload, sort_keys=True)}"
            dedupe_key = "legacy:" + hashlib.sha256(dedupe_src.encode()).hexdigest()[:48]
            device.last_seen_at = now
            result = process_reading(
                session, zone.id, measurements, org_id=org_id, device_id=device.id,
                received_at=now, device_ts=device_ts, dedupe_key=dedupe_key, raw=payload,
            )
            return {"ok": True, "device_id": device.id, "zone_id": zone.id, **result}
        return {"ok": False, "error": "unknown_topic"}
    except Exception as exc:
        log.exception("Telemetry ingestion failed for topic %s", topic)
        try:
            session.rollback()
            _dead_letter(session, org_id=None, device_uid=None, topic=topic, payload={}, error=f"Internal error: {type(exc).__name__}")
        except Exception:
            pass
        return {"ok": False, "error": "internal_error"}
    finally:
        if own:
            session.close()


def _reject(db: Session, org_id: Optional[int], uid: Optional[str], topic: str, payload,
            error: str, rate: bool = False) -> dict:
    _dead_letter(db, org_id=org_id, device_uid=uid, topic=topic, payload=payload, error=error)
    return {"ok": False, "error": error, "dead_letter": True}


def render_mosquitto_acl(db: Session) -> str:
    """Generate a Mosquitto ACL file from the device registry (backend reloads/restarts broker)."""
    set_context(db, platform=True)
    lines = [
        "# Generated from TrustFarm device registry. Do not edit by hand.",
        f"user {settings.mqtt_user}",
        "topic readwrite tf/v1/devices/+/telemetry",
        "topic readwrite tf/v1/devices/+/status",
        "topic readwrite tf/v1/devices/+/events",
    ]
    if settings.mqtt_allow_legacy:
        lines += ["topic readwrite trustfarm/zone/+/telemetry"]
    for dev, cred in db.execute(
        select(Device, DeviceCredential).join(DeviceCredential, DeviceCredential.device_id == Device.id)
        .where(DeviceCredential.status == "active", DeviceCredential.mqtt_username.notlike("legacy:%"))
    ):
        lines += ["", f"user {cred.mqtt_username}", f"topic write tf/v1/devices/{dev.serial_uid}/telemetry",
                  f"topic write tf/v1/devices/{dev.serial_uid}/status",
                  f"topic write tf/v1/devices/{dev.serial_uid}/events"]
    return "\n".join(lines) + "\n"
