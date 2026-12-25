"""Validated telemetry ingestion -> trust -> forecast -> advice -> energy -> alerts."""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import desc, select, text
from sqlalchemy.orm import Session

from . import ai_client, energy
from .models import (
    Alert, Device, DeviceAssignment, DeviceCredential, EnergyRecord, Membership,
    Notification, Reading, Recommendation, TrustResult, User, Zone, ZoneProfile,
)

HISTORY_HOURS = 7
MEASUREMENT_FIELDS = ("soil1", "soil2", "temp", "hum", "rain", "flow", "batt_v", "batt_soc", "gen_w", "load_w")
RANGES = {
    "soil1": (0, 100), "soil2": (0, 100), "temp": (-40, 85), "hum": (0, 100),
    "rain": (0, 1000), "flow": (0, 10000), "batt_v": (0, 60), "batt_soc": (0, 100),
    "gen_w": (0, 50000), "load_w": (0, 50000),
}


class TelemetryError(ValueError):
    pass


def validate_measurements(data: dict, require_core: bool = False) -> dict:
    if not isinstance(data, dict):
        raise TelemetryError("Payload must be an object")
    out: dict = {}
    for field in MEASUREMENT_FIELDS:
        val = data.get(field)
        if val is None:
            out[field] = None
            continue
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            raise TelemetryError(f"{field} must be numeric")
        f = float(val)
        if math.isnan(f) or math.isinf(f):
            raise TelemetryError(f"{field} must be finite")
        lo, hi = RANGES[field]
        if f < lo or f > hi:
            raise TelemetryError(f"{field} out of plausible range [{lo}, {hi}]")
        out[field] = round(f, 4)
    if require_core and out.get("soil1") is None and out.get("soil2") is None:
        raise TelemetryError("At least one soil measurement is required")
    return out


def legacy_device_for_zone(db: Session, zone: Zone) -> Optional[Device]:
    return db.scalar(select(Device).where(Device.serial_uid == f"legacy-zone-{zone.id}"))


def ensure_legacy_device(db: Session, zone: Zone) -> Device:
    device = legacy_device_for_zone(db, zone)
    if device:
        return device
    device = Device(org_id=zone.org_id, serial_uid=f"legacy-zone-{zone.id}", model="legacy-bridge",
                    firmware_version="legacy", status="active")
    db.add(device)
    db.flush()
    db.add(DeviceAssignment(org_id=zone.org_id, device_id=device.id, zone_id=zone.id, reason="legacy compatibility"))
    db.add(DeviceCredential(org_id=zone.org_id, device_id=device.id, mqtt_client_id=f"legacy-zone-{zone.id}",
                            mqtt_username=f"legacy:{device.serial_uid}", status="active", secret_hash=None))
    db.flush()
    return device


def _history(db: Session, zone_id: int, device_id: Optional[int]) -> list[dict]:
    since = datetime.now(timezone.utc) - timedelta(hours=HISTORY_HOURS)
    q = select(Reading).where(Reading.zone_id == zone_id, Reading.ts >= since)
    if device_id is not None:
        # Never compare values across a device replacement boundary.
        q = q.where(Reading.device_id == device_id)
    rows = db.scalars(q.order_by(Reading.ts).limit(5000)).all()
    return [{"ts": r.ts.isoformat(), "soil1": r.soil1, "soil2": r.soil2,
             "temp": r.temp, "hum": r.hum, "rain": r.rain or 0.0} for r in rows]


def _notify_org(db: Session, org_id: int, farm_id: int, *, type_: str, title: str, body: str,
                resource_type: str = "alert", resource_id: Optional[str] = None,
                severity: str = "warning") -> None:
    """Create in-app notifications + queued push deliveries for active users who can see the farm."""
    from . import push
    members = db.scalars(
        select(Membership).where(Membership.org_id == org_id, Membership.status == "active")
    ).all()
    user_ids = {m.user_id for m in members}
    if not user_ids:
        return
    for uid in user_ids:
        # Skip users with no farm assignment unless they are owner/admin.
        m = next((x for x in members if x.user_id == uid), None)
        if m and m.role not in ("owner", "admin"):
            from .models import FarmAssignment
            assigned = db.scalar(select(FarmAssignment.id).where(
                FarmAssignment.membership_id == m.id, FarmAssignment.farm_id == farm_id))
            if not assigned:
                continue
        push.create_notification(db, org_id=org_id, user_id=uid, type_=type_, title=title,
                                 body=body[:1000], resource_type=resource_type,
                                 resource_id=resource_id, severity=severity)


def create_alert(db: Session, *, org_id: int, zone_id: Optional[int], device_id: Optional[int],
                 farm_id: Optional[int], severity: str, code: str, message: str,
                 dedupe_key: Optional[str] = None, notify: bool = True) -> Alert:
    now = datetime.now(timezone.utc)
    key = dedupe_key or f"{code}:{zone_id}"
    # Serialise concurrent alert creation for the same org/zone/key so a burst of readings
    # cannot create duplicate active alerts across parallel ingestion transactions.
    db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"),
               {"k": f"alert:{org_id}:{zone_id}:{key}"})
    existing = db.scalar(
        select(Alert).where(
            Alert.org_id == org_id,
            Alert.zone_id == zone_id,
            Alert.dedupe_key == key,
            Alert.status.in_(("open", "acknowledged")),
        ).order_by(desc(Alert.id)).limit(1)
    )
    if existing:
        existing.last_seen_at = now
        existing.severity = severity
        return existing
    alert = Alert(org_id=org_id, zone_id=zone_id, device_id=device_id, ts=now, severity=severity,
                  code=code, message=message, status="open", acknowledged=False,
                  dedupe_key=key, last_seen_at=now)
    db.add(alert)
    db.flush()
    if notify and farm_id is not None:
        _notify_org(db, org_id, farm_id, type_="alert", title=f"{severity.title()} farm alert: {code}",
                    body=message, resource_type="alert", resource_id=str(alert.id),
                    severity=severity if severity in ("info", "warning", "critical") else "warning")
    return alert


def process_reading(
    db: Session,
    zone_id: int,
    d: dict,
    *,
    org_id: Optional[int] = None,
    device_id: Optional[int] = None,
    received_at: Optional[datetime] = None,
    device_ts: Optional[datetime] = None,
    sequence: Optional[int] = None,
    schema_version: int = 1,
    dedupe_key: Optional[str] = None,
    raw: Optional[dict] = None,
    require_core: bool = False,
    device_flags: Optional[list[str]] = None,
) -> dict:
    zone = db.get(Zone, zone_id)
    if not zone:
        raise TelemetryError("Zone not found")
    if org_id is not None and zone.org_id != org_id:
        raise TelemetryError("Zone/tenant mismatch")
    values = validate_measurements(d, require_core=require_core)
    now = received_at or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)

    if dedupe_key:
        existing = db.scalar(select(Reading).where(Reading.dedupe_key == dedupe_key))
        if existing:
            trust = db.scalar(select(TrustResult).where(TrustResult.reading_id == existing.id).limit(1))
            rec = db.scalar(select(Recommendation).where(Recommendation.reading_id == existing.id).limit(1))
            return {
                "duplicate": True,
                "reading_id": existing.id,
                "ts": existing.ts.isoformat(),
                "trust": {"level": trust.level, "score": trust.score, "flags": trust.flags,
                          "engine_version": trust.engine_version} if trust else None,
                "advice": rec.advice if rec else None,
            }

    reading = Reading(
        org_id=zone.org_id, zone_id=zone.id, device_id=device_id, ts=now, received_at=now,
        device_ts=device_ts, sequence=sequence, schema_version=schema_version,
        dedupe_key=dedupe_key, raw=raw, **values,
    )
    db.add(reading)
    db.flush()

    profile = db.scalar(select(ZoneProfile).where(ZoneProfile.zone_id == zone.id).order_by(desc(ZoneProfile.version)).limit(1))
    thresholds = (profile.soil_thresholds if profile else None) or {"high_below": 25, "medium_below": 35, "wilting": 20}
    profile_version = profile.version if profile else 1
    history = _history(db, zone.id, device_id)
    trust = dict(ai_client.trust(history, thresholds))
    trust_flags = list(trust.get("flags") or [])
    if device_flags:
        if "clock_skew" in device_flags:
            trust_flags.append({"code": "CLOCK_SKEW",
                                "message": "Device clock differs from server time; verify NTP sync before relying on device timestamps."})
            if trust.get("level") == "Green":
                trust["level"] = "Amber"
        for flag in device_flags:
            if flag != "clock_skew":
                trust_flags.append({"code": str(flag).upper(), "message": f"Device-reported provenance flag: {flag}"})
    trust["flags"] = trust_flags
    trust_row = TrustResult(
        org_id=zone.org_id, zone_id=zone.id, device_id=device_id, reading_id=reading.id, ts=now,
        level=trust["level"], score=float(trust["score"]), flags=trust.get("flags", []),
        engine_version=trust.get("engine_version", "trust-v1"),
        model_version=trust.get("model_version"),
        threshold_profile_version=profile_version,
    )
    db.add(trust_row)

    en = energy.decide(reading.batt_soc, reading.gen_w, reading.load_w)
    db.add(EnergyRecord(org_id=zone.org_id, zone_id=zone.id, ts=now, gen_w=reading.gen_w,
                        load_w=reading.load_w, batt_soc=reading.batt_soc, mode=en["mode"],
                        irrigation_ok=en["irrigation_ok"], message=en["message"]))
    if en["mode"] == "PROTECT":
        create_alert(db, org_id=zone.org_id, zone_id=zone.id, device_id=device_id, farm_id=zone.farm_id,
                     severity="warning", code="ENERGY_PROTECT", message=en["message"],
                     dedupe_key=f"ENERGY_PROTECT:{zone.id}")

    level = trust["level"]
    if level == "Red":
        names = ", ".join(f["message"] for f in trust.get("flags", [])[:3])
        rec = Recommendation(org_id=zone.org_id, zone_id=zone.id, device_id=device_id, reading_id=reading.id,
                             ts=now, need=None, irrigate=False,
                             advice="Irrigation advice paused - sensor data not trusted",
                             reason=f"Data Trust is Red: {names}",
                             model_version=trust.get("model_version"))
        code = (trust.get("flags") or [{}])[0].get("code", "TRUST_RED")
        create_alert(db, org_id=zone.org_id, zone_id=zone.id, device_id=device_id, farm_id=zone.farm_id,
                     severity="critical", code=f"TRUST_{code if code != 'ALERT' else 'RED'}",
                     message=f"Sensor fault suspected: {names}",
                     dedupe_key=f"TRUST:{code}:{zone.id}")
    else:
        pred = ai_client.predict(history, thresholds)
        need = pred.get("need")
        reason = pred.get("reason") or ""
        if pred.get("forecast_soil") is None:
            advice, irrigate = "Advice unavailable - forecast service offline", False
            create_alert(db, org_id=zone.org_id, zone_id=zone.id, device_id=device_id, farm_id=zone.farm_id,
                         severity="warning", code="FORECAST_UNAVAILABLE",
                         message="Forecast service unavailable; irrigation advice withheld",
                         dedupe_key=f"FORECAST_UNAVAILABLE:{zone.id}")
        elif level == "Amber":
            advice = "Please check the sensors manually before irrigating"
            irrigate = False
            reason = "Data Trust is Amber (cautious guidance). " + reason
            create_alert(db, org_id=zone.org_id, zone_id=zone.id, device_id=device_id, farm_id=zone.farm_id,
                         severity="warning", code="TRUST_AMBER",
                         message="Data Trust Amber - quick sensor check recommended",
                         dedupe_key=f"TRUST_AMBER:{zone.id}")
        elif need == "High" and en["irrigation_ok"]:
            advice, irrigate = "Irrigate now", True
        elif need == "High":
            advice, irrigate = "Irrigation needed but energy is low - delay or use manual supply", False
            reason += " " + en["message"] + "."
        elif need == "Medium":
            advice, irrigate = "Prepare to irrigate soon", False
        else:
            advice, irrigate = "No irrigation needed", False
        rec = Recommendation(org_id=zone.org_id, zone_id=zone.id, device_id=device_id, reading_id=reading.id,
                             ts=now, need=need, forecast_soil=pred.get("forecast_soil"),
                             irrigate=irrigate, advice=advice, reason=reason,
                             model_version=pred.get("model_version"))
    db.add(rec)
    db.commit()
    return {
        "duplicate": False,
        "reading_id": reading.id,
        "ts": now.isoformat(),
        "trust": {**trust, "threshold_profile_version": profile_version},
        "energy": en,
        "advice": rec.advice,
        "reason": rec.reason,
    }
