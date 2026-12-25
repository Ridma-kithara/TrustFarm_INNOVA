"""Devices, provisioning, telemetry reads, alerts, tasks, work orders, chat and agronomy APIs."""
from __future__ import annotations

import hashlib
import math
import re
import secrets
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Optional
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.orm import Session

from . import broker_admin, energy, push
from .auth import (
    Actor, audit, can_access_farm, ensure_farm_access, require_perm, resolve_actor,
    revoke_all_sessions,
)
from .config import settings
from .db import get_context, get_db, restore_context, set_context
from .models import (
    Alert, CropCycle, Device, DeviceAssignment,
    DeviceCredential, DeviceEvent, EnergyRecord, EquipmentItem, Farm, FarmAssignment, HarvestRecord,
    Membership, Notification, NotificationDelivery, NotificationPreference, ProvisioningToken, PushDevice,
    Reading, Recommendation, ResourceLog, ServiceGrant, Task, TaskUpdate, TrustResult, User, WeatherSnapshot,
    WorkOrder, Zone, ZoneProfile,
)
from .pipeline import TelemetryError, ensure_legacy_device, process_reading, validate_measurements

router = APIRouter(tags=["operations"])
SERIAL_RE = re.compile(r"^[A-Za-z0-9_.:-]{3,64}$")
OFFLINE_AFTER_MINUTES = 15


def _iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat() if dt else None


def _require(actor: Actor, *perms: str) -> None:
    if not any(p in actor.permissions for p in perms):
        raise HTTPException(403, "Insufficient permission")


def _is_platform(actor: Actor) -> bool:
    return actor.org.type == "platform" and actor.platform_staff


def _farm_access(db: Session, actor: Actor, farm_id: int) -> Farm:
    farm = db.get(Farm, farm_id)
    if not farm or farm.org_id != actor.org_id or farm.status == "archived":
        raise HTTPException(404, "Farm not found")
    ensure_farm_access(actor, farm.id)
    return farm


def _zone_access(db: Session, actor: Actor, zone_id: int) -> tuple[Zone, Farm]:
    zone = db.get(Zone, zone_id)
    if not zone or zone.org_id != actor.org_id or zone.status == "archived":
        raise HTTPException(404, "Zone not found")
    farm = db.get(Farm, zone.farm_id)
    if not farm or farm.org_id != actor.org_id:
        raise HTTPException(404, "Zone not found")
    ensure_farm_access(actor, farm.id)
    return zone, farm


def _accessible_farms(db: Session, actor: Actor) -> list[Farm]:
    rows = db.scalars(select(Farm).where(Farm.org_id == actor.org_id, Farm.status != "archived")).all()
    return [f for f in rows if can_access_farm(actor, f.id)]


def _accessible_zones(db: Session, actor: Actor) -> list[Zone]:
    farm_ids = {f.id for f in _accessible_farms(db, actor)}
    if not farm_ids:
        return []
    return list(db.scalars(select(Zone).where(Zone.org_id == actor.org_id, Zone.farm_id.in_(farm_ids),
                                              Zone.status != "archived")))


def _latest(db: Session, model, zone_id: int, ts_col: str = "ts"):
    order = getattr(model, ts_col)
    return db.scalar(select(model).where(model.zone_id == zone_id).order_by(desc(order), desc(model.id)).limit(1))


def _device_assignment_info(db: Session, device: Device) -> tuple[Optional[DeviceAssignment], Optional[Zone], Optional[Farm]]:
    a = db.scalar(select(DeviceAssignment).where(
        DeviceAssignment.device_id == device.id, DeviceAssignment.removed_at.is_(None)
    ).order_by(desc(DeviceAssignment.installed_at)).limit(1))
    if not a:
        return None, None, None
    z = db.get(Zone, a.zone_id)
    f = db.get(Farm, z.farm_id) if z else None
    return a, z, f


def _device_visible(db: Session, actor: Actor, device: Device) -> bool:
    if device.org_id != actor.org_id:
        return False
    if actor.role in ("owner", "admin"):
        return True
    if actor.platform_staff and actor.grant:
        if device.org_id != actor.grant.org_id:
            return False
        if actor.grant.farm_id:
            _, _, f = _device_assignment_info(db, device)
            return bool(f and f.id == actor.grant.farm_id)
        return True
    if actor.farm_ids is None:
        return False
    _, _, f = _device_assignment_info(db, device)
    return bool(f and f.id in actor.farm_ids)


def _device_for_actor(db: Session, actor: Actor, device_id: int) -> Device:
    device = db.get(Device, device_id)
    if not device or not _device_visible(db, actor, device):
        raise HTTPException(404, "Device not found")
    return device


def _device_dict(db: Session, d: Device) -> dict:
    a, z, f = _device_assignment_info(db, d)
    now = datetime.now(timezone.utc)
    last_seen = d.last_seen_at
    age = (now - last_seen).total_seconds() / 60 if last_seen else None
    health = "unknown"
    if d.status in ("retired", "stolen", "faulty"):
        health = d.status
    elif d.status in ("inventory", "provisioning", "commissioning"):
        health = d.status
    elif age is not None and age <= OFFLINE_AFTER_MINUTES:
        health = "online"
    elif last_seen is not None:
        health = "offline"
    return {
        "id": d.id, "org_id": d.org_id, "serial_uid": d.serial_uid, "model": d.model,
        "hardware_revision": d.hardware_revision, "firmware_version": d.firmware_version,
        "status": d.status, "health": health, "blocklisted": bool(d.blocklisted_at),
        "blocklist_reason": d.blocklist_reason, "last_seen_at": _iso(d.last_seen_at),
        "minutes_since_seen": round(age, 1) if age is not None else None,
        "warranty_start": d.warranty_start.isoformat() if d.warranty_start else None,
        "warranty_end": d.warranty_end.isoformat() if d.warranty_end else None,
        "calibration": d.calibration or {},
        "assignment": None if not a else {"id": a.id, "zone_id": a.zone_id, "farm_id": z.farm_id if z else None,
                                          "zone_name": z.name if z else None, "farm_name": f.name if f else None,
                                          "installed_at": _iso(a.installed_at)},
        "created_at": _iso(d.created_at),
    }


# ---------------------------------------------------------------------------
# Device registry and provisioning
# ---------------------------------------------------------------------------
class PlatformDeviceIn(BaseModel):
    serial_uid: str = Field(min_length=3, max_length=64)
    model: str = Field(default="esp32-trustfarm", max_length=80)
    hardware_revision: Optional[str] = Field(default=None, max_length=60)
    firmware_version: Optional[str] = Field(default=None, max_length=60)
    warranty_start: Optional[date] = None
    warranty_end: Optional[date] = None


@router.get("/platform/devices")
def platform_list_devices(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if not _is_platform(actor):
        raise HTTPException(403, "Platform access required")
    _require(actor, "platform.devices", "orgs.manage", "workorders.manage")
    rows = db.scalars(select(Device).order_by(desc(Device.id)).limit(500)).all()
    return [_device_dict(db, d) for d in rows]


@router.post("/platform/devices", status_code=201)
def platform_register_device(body: PlatformDeviceIn, request: Request,
                             actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if not _is_platform(actor):
        raise HTTPException(403, "Platform access required")
    _require(actor, "platform.devices", "orgs.manage")
    if not SERIAL_RE.match(body.serial_uid):
        raise HTTPException(400, "Serial UID contains invalid characters")
    if db.scalar(select(Device).where(Device.serial_uid == body.serial_uid)):
        raise HTTPException(409, "Device serial UID already registered")
    d = Device(org_id=None, serial_uid=body.serial_uid, model=body.model, hardware_revision=body.hardware_revision,
               firmware_version=body.firmware_version, status="inventory", warranty_start=body.warranty_start,
               warranty_end=body.warranty_end)
    db.add(d)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="device.inventory_registered",
          resource_type="device", resource_id=str(d.id), metadata={"serial_uid": d.serial_uid, "model": d.model}, request=request)
    db.commit()
    return _device_dict(db, d)


class ProvisionTokenIn(BaseModel):
    farm_id: int
    zone_id: Optional[int] = None
    device_id: Optional[int] = None
    work_order_id: Optional[int] = None
    expires_minutes: int = Field(default=30, ge=5, le=120)


@router.post("/provisioning/tokens", status_code=201)
def create_provisioning_token(body: ProvisionTokenIn, request: Request,
                              actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if _is_platform(actor):
        raise HTTPException(403, "Request provisioning from a customer or work-order context")
    _require(actor, "devices.manage", "workorders.request")
    farm = _farm_access(db, actor, body.farm_id)
    if body.zone_id is not None:
        zone, _ = _zone_access(db, actor, body.zone_id)
        if zone.farm_id != farm.id:
            raise HTTPException(400, "Zone does not belong to the selected farm")
    if body.device_id is not None:
        # Platform inventory devices have org_id NULL and are hidden by tenant RLS; do a
        # narrow platform-context lookup by explicit id, then restore tenant context.
        prior_ctx = get_context(db)
        set_context(db, platform=True)
        try:
            d = db.get(Device, body.device_id)
        finally:
            restore_context(db, prior_ctx)
        if not d or d.org_id not in (None, actor.org_id):
            raise HTTPException(404, "Device not found")
        if d.org_id == actor.org_id and d.status not in ("inventory", "provisioning", "faulty"):
            raise HTTPException(409, "Device is already active or retired")
    if body.work_order_id is not None:
        wo = db.get(WorkOrder, body.work_order_id)
        if not wo or wo.org_id != actor.org_id:
            raise HTTPException(404, "Work order not found")
    raw = secrets.token_urlsafe(32)
    tok = ProvisioningToken(org_id=actor.org_id, token_hash=hashlib.sha256(raw.encode()).hexdigest(),
                            device_id=body.device_id, farm_id=farm.id, zone_id=body.zone_id,
                            work_order_id=body.work_order_id,
                            expires_at=datetime.now(timezone.utc) + timedelta(minutes=body.expires_minutes),
                            created_by=actor.user.id)
    db.add(tok)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="provisioning.token_created",
          resource_type="provisioning_token", resource_id=str(tok.id),
          metadata={"farm_id": farm.id, "zone_id": body.zone_id, "work_order_id": body.work_order_id}, request=request)
    db.commit()
    return {"id": tok.id, "token": raw, "expires_at": _iso(tok.expires_at), "farm_id": tok.farm_id,
            "zone_id": tok.zone_id, "note": "Single-use token shown once. Requirement: register device serial first or bind device_id."}


class ClaimIn(BaseModel):
    token: str
    serial_uid: str = Field(min_length=3, max_length=64)
    firmware_version: Optional[str] = Field(default=None, max_length=60)
    hardware_revision: Optional[str] = Field(default=None, max_length=60)


@router.post("/provisioning/claim")
def claim_provisioning(body: ClaimIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "devices.manage", "workorders.manage")
    if not SERIAL_RE.match(body.serial_uid):
        raise HTTPException(400, "Serial UID contains invalid characters")
    token_hash = hashlib.sha256(body.token.encode()).hexdigest()
    prior = get_context(db)
    # Token/work-order authorisation runs in the caller's natural RLS context:
    # platform-ingestion staff use platform context; customer and grant-workspace
    # actors can only resolve tokens in their active tenant.
    tok = db.scalar(
        select(ProvisioningToken).where(ProvisioningToken.token_hash == token_hash).with_for_update()
    )
    if not tok:
        raise HTTPException(404, "Invalid provisioning token")
    if actor.platform_staff:
        if actor.grant is not None:
            if tok.org_id != actor.org_id:
                raise HTTPException(404, "Invalid provisioning token")
            if actor.grant.farm_id is not None and tok.farm_id != actor.grant.farm_id:
                raise HTTPException(403, "Provisioning token is outside the granted farm scope")
            if actor.grant.work_order_id is not None and tok.work_order_id != actor.grant.work_order_id:
                raise HTTPException(403, "Provisioning token is outside the granted work order")
        if tok.work_order_id is None:
            raise HTTPException(403, "Platform claim requires a work order")
        wo = db.get(WorkOrder, tok.work_order_id)
        if not wo or wo.org_id != tok.org_id:
            raise HTTPException(403, "Work order is not valid for this token")
        if (wo.assignee_user_id not in (None, actor.user.id)
                and actor.role not in ("platform_owner", "platform_admin")):
            raise HTTPException(403, "Work order is not assigned to you")
    else:
        if tok.org_id != actor.org_id:
            raise HTTPException(404, "Invalid provisioning token")
        # Enforce the caller's farm/zone assignments as well as token tenancy.
        _farm_access(db, actor, tok.farm_id)
        if tok.zone_id:
            _zone_access(db, actor, tok.zone_id)
    now = datetime.now(timezone.utc)
    if tok.used_at or tok.expires_at < now:
        raise HTTPException(400, "Provisioning token expired or already used")
    # Device lookup/provisioning may transfer a platform-inventory device (org_id NULL)
    # into the token tenant. Authorisation is complete; use elevated RLS context only for
    # this bounded write phase with explicit org/serial checks below.
    set_context(db, platform=True)
    try:
        farm = db.get(Farm, tok.farm_id)
        if not farm or farm.org_id != tok.org_id or farm.status == "archived":
            raise HTTPException(400, "Provisioning farm is no longer available")
        zone = db.get(Zone, tok.zone_id) if tok.zone_id else None
        if tok.zone_id and (not zone or zone.org_id != tok.org_id or zone.status == "archived"):
            raise HTTPException(400, "Provisioning zone is no longer available")
        device = db.scalar(select(Device).where(Device.serial_uid == body.serial_uid))
        if not device:
            raise HTTPException(404, "Device is not registered in platform inventory")
        if tok.device_id and device.id != tok.device_id:
            raise HTTPException(400, "Serial does not match the token-bound device")
        if device.org_id not in (None, tok.org_id):
            raise HTTPException(409, "Device belongs to another organisation")
        if device.blocklisted_at or device.status in ("stolen", "retired"):
            raise HTTPException(409, "Device is blocklisted or retired")
        if device.org_id == tok.org_id and device.status == "active":
            active = db.scalar(select(DeviceAssignment).where(
                DeviceAssignment.device_id == device.id, DeviceAssignment.org_id == tok.org_id,
                DeviceAssignment.removed_at.is_(None)))
            if active:
                raise HTTPException(409, "Device already has an active installation")
        # Revoke prior credentials before issuing a fresh secret.
        old_creds = db.scalars(select(DeviceCredential).where(
            DeviceCredential.device_id == device.id,
            DeviceCredential.status == "active")).all()
        for oc in old_creds:
            oc.status = "revoked"
            try:
                broker_admin.revoke_device_client(oc.mqtt_username)
            except Exception:
                pass
        raw_secret = secrets.token_urlsafe(32)
        username = f"tf-dev-{body.serial_uid}"
        client_id = f"device:{body.serial_uid}"
        role = f"tf-device-{device.id}"
        try:
            broker_admin.provision_device_client(username=username, password=raw_secret, client_id=client_id,
                                                 role=role, serial_uid=body.serial_uid)
        except Exception as exc:
            db.rollback()
            raise HTTPException(502, "Broker credential provisioning failed; token was not consumed") from exc
        device.org_id = tok.org_id
        device.firmware_version = body.firmware_version or device.firmware_version
        device.hardware_revision = body.hardware_revision or device.hardware_revision
        device.status = "commissioning"
        _upsert_device_credential(db, org_id=tok.org_id, device_id=device.id, raw_secret=raw_secret,
                                  username=username, client_id=client_id)
        if zone:
            existing_assignments = db.scalars(select(DeviceAssignment).where(
                DeviceAssignment.device_id == device.id,
                DeviceAssignment.removed_at.is_(None))).all()
            for ea in existing_assignments:
                ea.removed_at = now
                ea.removed_by = actor.user.id
                ea.reason = ea.reason or "reassigned during provisioning"
            db.add(DeviceAssignment(org_id=tok.org_id, device_id=device.id, zone_id=zone.id,
                                    installed_by=actor.user.id, reason="provisioning claim"))
        tok.used_at = now
        tok.claimed_by = actor.user.id
        if tok.work_order_id:
            wo = db.get(WorkOrder, tok.work_order_id)
            if wo and wo.status in ("open", "scheduled"):
                wo.status = "in_progress"
        audit(db, org_id=tok.org_id, actor_user_id=actor.user.id, action="device.provisioned",
              resource_type="device", resource_id=str(device.id),
              metadata={"serial_uid": device.serial_uid, "zone_id": tok.zone_id, "work_order_id": tok.work_order_id}, request=request)
        db.flush()
        device_out = _device_dict(db, device)
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        restore_context(db, prior)
    return {
        "device": device_out,
        "mqtt": {
            "host": settings.mqtt_host, "port": 8883 if settings.mqtt_tls else settings.mqtt_port,
            "tls": settings.mqtt_tls, "username": username, "password": raw_secret, "client_id": client_id,
            "telemetry_topic": f"tf/v1/devices/{device.serial_uid}/telemetry",
            "status_topic": f"tf/v1/devices/{device.serial_uid}/status",
            "events_topic": f"tf/v1/devices/{device.serial_uid}/events",
        },
        "note": "Device secret is shown once. Store it in secure device storage; only its hash is retained.",
    }



def _upsert_device_credential(db: Session, *, org_id: int, device_id: int, raw_secret: str,
                              username: str, client_id: str) -> DeviceCredential:
    """Maintain one credential row per MQTT identity (unique username/client_id)."""
    cred = db.scalar(select(DeviceCredential).where(
        (DeviceCredential.mqtt_client_id == client_id) | (DeviceCredential.mqtt_username == username),
    ).order_by(desc(DeviceCredential.id)).limit(1))
    secret_hash = hashlib.sha256(raw_secret.encode()).hexdigest()
    now = datetime.now(timezone.utc)
    if cred:
        cred.org_id = org_id
        cred.device_id = device_id
        cred.credential_type = "password"
        cred.secret_hash = secret_hash
        cred.status = "active"
        cred.rotated_at = now
        cred.expires_at = None
        return cred
    cred = DeviceCredential(org_id=org_id, device_id=device_id, credential_type="password",
                            secret_hash=secret_hash, mqtt_client_id=client_id,
                            mqtt_username=username, status="active")
    db.add(cred)
    return cred

@router.get("/devices")
def list_devices(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "devices.view", "devices.manage", "farm.view")
    if _is_platform(actor):
        raise HTTPException(403, "Use the platform device inventory endpoint")
    q = select(Device).where(Device.org_id == actor.org_id)
    if actor.platform_staff and actor.grant:
        if actor.grant.farm_id is not None:
            allowed_zones = select(Zone.id).where(Zone.org_id == actor.org_id,
                                                  Zone.farm_id == actor.grant.farm_id)
            visible_devices = select(DeviceAssignment.device_id).where(
                DeviceAssignment.org_id == actor.org_id,
                DeviceAssignment.removed_at.is_(None),
                DeviceAssignment.zone_id.in_(allowed_zones),
            )
            q = q.where(Device.id.in_(visible_devices))
    elif actor.role not in ("owner", "admin"):
        farm_ids = actor.farm_ids if actor.farm_ids is not None else set()
        visible_devices = (
            select(DeviceAssignment.device_id)
            .join(Zone, Zone.id == DeviceAssignment.zone_id)
            .where(
                DeviceAssignment.org_id == actor.org_id,
                DeviceAssignment.removed_at.is_(None),
                Zone.org_id == actor.org_id,
                Zone.farm_id.in_(farm_ids or {-1}),
            )
        )
        q = q.where(Device.id.in_(visible_devices))
    rows = db.scalars(q.order_by(desc(Device.id)).limit(500)).all()
    return [_device_dict(db, d) for d in rows]


@router.get("/devices/{device_id}")
def get_device(device_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "devices.view", "devices.manage", "farm.view")
    d = _device_for_actor(db, actor, device_id)
    out = _device_dict(db, d)
    a, z, _ = _device_assignment_info(db, d)
    if z:
        latest_r = db.scalar(select(Reading).where(Reading.zone_id == z.id, Reading.device_id == d.id)
                             .order_by(desc(Reading.ts)).limit(1))
        out["latest_reading"] = None if not latest_r else {
            "ts": _iso(latest_r.ts), "soil1": latest_r.soil1, "soil2": latest_r.soil2,
            "temp": latest_r.temp, "hum": latest_r.hum, "batt_soc": latest_r.batt_soc,
        }
    return out


@router.get("/devices/{device_id}/health")
def device_health(device_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "devices.view", "devices.manage", "farm.view")
    d = _device_for_actor(db, actor, device_id)
    out = _device_dict(db, d)
    _, z, _ = _device_assignment_info(db, d)
    last_reading = db.scalar(select(Reading).where(Reading.device_id == d.id).order_by(desc(Reading.ts)).limit(1)) if z else None
    out["last_reading_at"] = _iso(last_reading.ts) if last_reading else None
    out["health_note"] = "Offline estimate based on last received telemetry" if out["health"] == "offline" else "OK"
    return out


@router.get("/devices/{device_id}/history")
def device_history(device_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "devices.view", "devices.manage", "farm.view")
    d = _device_for_actor(db, actor, device_id)
    rows = db.scalars(select(DeviceAssignment).where(DeviceAssignment.device_id == d.id)
                      .order_by(desc(DeviceAssignment.installed_at)).limit(100)).all()
    out = []
    for a in rows:
        z = db.get(Zone, a.zone_id)
        out.append({"id": a.id, "zone_id": a.zone_id, "zone_name": z.name if z else None,
                    "installed_at": _iso(a.installed_at), "removed_at": _iso(a.removed_at), "reason": a.reason})
    return out


@router.post("/devices/{device_id}/rotate-credential")
def rotate_device_credential(device_id: int, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "devices.manage")
    if _is_platform(actor):
        raise HTTPException(403, "Use a customer grant context")
    d = _device_for_actor(db, actor, device_id)
    if not d.org_id or d.status in ("retired", "stolen"):
        raise HTTPException(409, "Device is not active")
    raw_secret = secrets.token_urlsafe(32)
    username = f"tf-dev-{d.serial_uid}"
    client_id = f"device:{d.serial_uid}"
    role = f"tf-device-{d.id}"
    old = db.scalars(select(DeviceCredential).where(DeviceCredential.device_id == d.id,
                                                   DeviceCredential.status == "active")).all()
    for c in old:
        c.status = "revoked"
    try:
        broker_admin.provision_device_client(username=username, password=raw_secret, client_id=client_id,
                                             role=role, serial_uid=d.serial_uid)
    except Exception as exc:
        db.rollback()
        raise HTTPException(502, "Broker credential update failed") from exc
    _upsert_device_credential(db, org_id=d.org_id, device_id=d.id, raw_secret=raw_secret,
                              username=username, client_id=client_id)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="device.credential_rotated",
          resource_type="device", resource_id=str(d.id), request=request)
    db.commit()
    return {"device_id": d.id, "username": username, "password": raw_secret, "client_id": client_id,
            "note": "Secret shown once. Previous credential revoked."}


class RevokeDeviceIn(BaseModel):
    reason: str = Field(min_length=3, max_length=300)
    status: str = "retired"


@router.post("/devices/{device_id}/revoke")
def revoke_device(device_id: int, body: RevokeDeviceIn, request: Request,
                  actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "devices.manage")
    if _is_platform(actor):
        raise HTTPException(403, "Use a customer grant context")
    if body.status not in ("retired", "stolen", "faulty"):
        raise HTTPException(400, "Invalid status")
    d = _device_for_actor(db, actor, device_id)
    now = datetime.now(timezone.utc)
    d.status = body.status
    if body.status == "stolen":
        d.blocklisted_at = now
        d.blocklist_reason = body.reason
    for c in db.scalars(select(DeviceCredential).where(DeviceCredential.device_id == d.id,
                                                       DeviceCredential.status == "active")).all():
        c.status = "revoked"
        try:
            broker_admin.revoke_device_client(c.mqtt_username)
        except Exception:
            pass
    if body.status == "retired":
        for a in db.scalars(select(DeviceAssignment).where(DeviceAssignment.device_id == d.id,
                                                           DeviceAssignment.removed_at.is_(None))).all():
            a.removed_at = now
            a.removed_by = actor.user.id
            a.reason = body.reason
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="device.revoked",
          resource_type="device", resource_id=str(d.id), metadata={"status": body.status, "reason": body.reason}, request=request)
    db.commit()
    return _device_dict(db, d)


class AssignDeviceIn(BaseModel):
    zone_id: int
    reason: Optional[str] = Field(default=None, max_length=300)


@router.post("/devices/{device_id}/assign")
def assign_device(device_id: int, body: AssignDeviceIn, request: Request,
                  actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "devices.manage")
    if _is_platform(actor):
        raise HTTPException(403, "Use a customer grant context")
    d = _device_for_actor(db, actor, device_id)
    if d.org_id != actor.org_id or d.status in ("retired", "stolen"):
        raise HTTPException(409, "Device cannot be assigned")
    zone, farm = _zone_access(db, actor, body.zone_id)
    now = datetime.now(timezone.utc)
    for a in db.scalars(select(DeviceAssignment).where(DeviceAssignment.device_id == d.id,
                                                       DeviceAssignment.removed_at.is_(None))).all():
        a.removed_at = now
        a.removed_by = actor.user.id
        a.reason = body.reason or "reassigned"
    db.add(DeviceAssignment(org_id=actor.org_id, device_id=d.id, zone_id=zone.id,
                            installed_by=actor.user.id, reason=body.reason or "assignment"))
    if d.status in ("inventory", "provisioning"):
        d.status = "commissioning"
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="device.assigned",
          resource_type="device", resource_id=str(d.id), metadata={"zone_id": zone.id, "farm_id": farm.id}, request=request)
    db.commit()
    return _device_dict(db, d)


# ---------------------------------------------------------------------------
# Zone telemetry reads (canonical, ordered by receive/event timestamp)
# ---------------------------------------------------------------------------
@router.get("/zones/{zone_id}/status")
def zone_status(zone_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "telemetry.view", "farm.view")
    z, farm = _zone_access(db, actor, zone_id)
    r = _latest(db, Reading, z.id)
    t = _latest(db, TrustResult, z.id)
    rec = _latest(db, Recommendation, z.id)
    en = _latest(db, EnergyRecord, z.id)
    assignment = db.scalar(select(DeviceAssignment).where(DeviceAssignment.zone_id == z.id,
                                                         DeviceAssignment.removed_at.is_(None))
                           .order_by(desc(DeviceAssignment.installed_at)).limit(1))
    device = db.get(Device, assignment.device_id) if assignment else None
    if not en and r:
        en_decision = energy.decide(r.batt_soc, r.gen_w, r.load_w)
    else:
        en_decision = None
    return {
        "zone": {"id": z.id, "name": z.name, "farm_id": farm.id, "farm": farm.name, "crop": farm.crop},
        "reading": None if not r else {
            "id": r.id, "ts": _iso(r.ts), "received_at": _iso(r.received_at), "device_id": r.device_id,
            "soil1": r.soil1, "soil2": r.soil2, "temp": r.temp, "hum": r.hum, "rain": r.rain,
            "flow": r.flow, "batt_v": r.batt_v, "batt_soc": r.batt_soc, "gen_w": r.gen_w, "load_w": r.load_w,
        },
        "trust": None if not t else {"id": t.id, "ts": _iso(t.ts), "level": t.level, "score": t.score,
                                     "flags": t.flags or [], "engine_version": t.engine_version,
                                     "threshold_profile_version": t.threshold_profile_version},
        "recommendation": None if not rec else {
            "id": rec.id, "ts": _iso(rec.ts), "need": rec.need, "forecast_soil": rec.forecast_soil,
            "irrigate": rec.irrigate, "advice": rec.advice, "reason": rec.reason, "model_version": rec.model_version,
        },
        "energy": None if not en else {
            "ts": _iso(en.ts), "mode": en.mode, "irrigation_ok": en.irrigation_ok,
            "message": en.message, "gen_w": en.gen_w, "load_w": en.load_w, "batt_soc": en.batt_soc,
        } if en else en_decision,
        "device": None if not device else {"id": device.id, "serial_uid": device.serial_uid,
                                           "status": device.status, "last_seen_at": _iso(device.last_seen_at)},
        "advisory_only": True,
    }


@router.get("/zones/{zone_id}/readings")
def zone_readings(zone_id: int, hours: int = Query(default=24, ge=1, le=24 * 30),
                  actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "telemetry.view", "farm.view")
    z, _ = _zone_access(db, actor, zone_id)
    since = datetime.now(timezone.utc) - timedelta(hours=min(hours, 24 * 30))
    rows = db.scalars(select(Reading).where(Reading.zone_id == z.id, Reading.ts >= since)
                      .order_by(Reading.ts).limit(10000)).all()
    return [{"id": r.id, "ts": _iso(r.ts), "device_id": r.device_id, "soil1": r.soil1, "soil2": r.soil2,
             "temp": r.temp, "hum": r.hum, "rain": r.rain, "flow": r.flow, "batt_soc": r.batt_soc,
             "gen_w": r.gen_w, "load_w": r.load_w} for r in rows]


@router.get("/zones/{zone_id}/trust-history")
def zone_trust_history(zone_id: int, hours: int = Query(default=24, ge=1, le=24 * 30),
                       actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "telemetry.view", "farm.view")
    z, _ = _zone_access(db, actor, zone_id)
    since = datetime.now(timezone.utc) - timedelta(hours=min(hours, 24 * 30))
    rows = db.scalars(select(TrustResult).where(TrustResult.zone_id == z.id, TrustResult.ts >= since)
                      .order_by(TrustResult.ts).limit(10000)).all()
    return [{"ts": _iso(r.ts), "level": r.level, "score": r.score, "flags": r.flags or []} for r in rows]


@router.get("/zones/{zone_id}/recommendations")
def zone_recommendations(zone_id: int, limit: int = Query(default=50, ge=1, le=500),
                         actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "telemetry.view", "farm.view")
    z, _ = _zone_access(db, actor, zone_id)
    rows = db.scalars(select(Recommendation).where(Recommendation.zone_id == z.id)
                      .order_by(desc(Recommendation.ts)).limit(limit)).all()
    return [{"id": r.id, "ts": _iso(r.ts), "need": r.need, "forecast_soil": r.forecast_soil,
             "irrigate": r.irrigate, "advice": r.advice, "reason": r.reason,
             "model_version": r.model_version} for r in rows]


class LegacyTelemetryIn(BaseModel):
    ts: Optional[float] = None
    soil1: Optional[float] = None
    soil2: Optional[float] = None
    temp: Optional[float] = None
    hum: Optional[float] = None
    rain: Optional[float] = None
    flow: Optional[float] = None
    batt_v: Optional[float] = None
    batt_soc: Optional[float] = None
    gen_w: Optional[float] = None
    load_w: Optional[float] = None


@router.post("/zones/{zone_id}/telemetry")
def post_zone_telemetry(zone_id: int, body: LegacyTelemetryIn, request: Request,
                        actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    """Authenticated HTTP telemetry ingestion (legacy dashboard/dev integration path).

    Uses the same validation, trust, forecast, advice and alert pipeline as MQTT.
    Device credentials should use MQTT in production; this route requires device-management
    permission within the owning organisation.
    """
    _require(actor, "devices.manage", "crops.manage")
    zone, farm = _zone_access(db, actor, zone_id)
    payload = body.model_dump(exclude_none=True)
    ts = payload.pop("ts", None)
    if ts is not None and (isinstance(ts, bool) or not isinstance(ts, (int, float))):
        raise HTTPException(400, "ts must be a unix timestamp")
    if ts is not None:
        now = datetime.now(timezone.utc)
        try:
            device_ts = datetime.fromtimestamp(float(ts), timezone.utc)
        except (OverflowError, OSError, ValueError) as exc:
            raise HTTPException(400, "ts is outside the supported timestamp range") from exc
        if (device_ts - now).total_seconds() > settings.device_max_future_seconds:
            raise HTTPException(400, "Telemetry timestamp is in the future beyond allowed skew")
    else:
        device_ts = None
    try:
        measurements = validate_measurements(payload, require_core=False)
        if measurements.get("soil1") is None and measurements.get("soil2") is None and all(
                v is None for k, v in measurements.items() if k not in ("soil1", "soil2")):
            raise TelemetryError("At least one measurement is required")
        device = db.scalar(select(Device).where(Device.serial_uid == f"legacy-zone-{zone.id}"))
        if not device:
            device = ensure_legacy_device(db, zone)
        now = datetime.now(timezone.utc)
        result = process_reading(
            db, zone.id, measurements, org_id=actor.org_id, device_id=device.id,
            received_at=now, device_ts=device_ts, raw=body.model_dump(exclude_none=True),
        )
    except TelemetryError as exc:
        db.rollback()
        raise HTTPException(400, str(exc)) from exc
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="telemetry.http_ingested",
          resource_type="zone", resource_id=str(zone.id),
          metadata={"reading_id": result.get("reading_id"), "duplicate": result.get("duplicate")}, request=request)
    db.commit()
    return result


@router.get("/officer/zones")
def officer_zones(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    # Compatibility endpoint for managers/officers; capability-based, not legacy role-name based.
    _require(actor, "farm.view", "alerts.manage", "zones.manage")
    if actor.role in ("field_employee",):
        raise HTTPException(403, "Insufficient permission")
    out = []
    for z in _accessible_zones(db, actor):
        r = _latest(db, Reading, z.id)
        t = _latest(db, TrustResult, z.id)
        rec = _latest(db, Recommendation, z.id)
        out.append({"zone_id": z.id, "zone": z.name, "farm_id": z.farm_id, "last_seen": _iso(r.ts) if r else None,
                    "trust": t.level if t else None, "score": t.score if t else None,
                    "flags": t.flags if t else [], "batt_soc": r.batt_soc if r else None,
                    "advice": rec.advice if rec else None})
    return out


@router.get("/zones")
def list_zones(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "farm.view", "telemetry.view", "zones.manage")
    out = []
    for z in _accessible_zones(db, actor):
        f = db.get(Farm, z.farm_id)
        out.append({"id": z.id, "name": z.name, "farm_id": f.id if f else None, "farm": f.name if f else None,
                    "crop": f.crop if f else None})
    return out


# ---------------------------------------------------------------------------
# Alerts lifecycle
# ---------------------------------------------------------------------------
def _alert_visible(db: Session, actor: Actor, alert: Alert) -> bool:
    if alert.org_id != actor.org_id:
        return False
    if alert.zone_id is None:
        return actor.role in ("owner", "admin") or actor.platform_staff
    z = db.get(Zone, alert.zone_id)
    return bool(z and can_access_farm(actor, z.farm_id))


def _alert_dict(a: Alert) -> dict:
    return {"id": a.id, "org_id": a.org_id, "zone_id": a.zone_id, "device_id": a.device_id,
            "ts": _iso(a.ts), "severity": a.severity, "code": a.code, "message": a.message,
            "status": a.status, "acknowledged": a.status in ("acknowledged", "resolved") or bool(a.acknowledged),
            "acknowledged_by": a.acknowledged_by, "acknowledged_at": _iso(a.acknowledged_at),
            "resolved_by": a.resolved_by, "resolved_at": _iso(a.resolved_at), "assigned_to": a.assigned_to,
            "last_seen_at": _iso(a.last_seen_at)}


@router.get("/alerts")
def list_alerts(status: Optional[str] = None, severity: Optional[str] = None,
                limit: int = Query(default=100, ge=1, le=500),
                actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "alerts.view", "farm.view")
    q = select(Alert).where(Alert.org_id == actor.org_id)
    if actor.role not in ("owner", "admin"):
        farm_ids: set[int] = set()
        for f in db.scalars(select(Farm).where(Farm.org_id == actor.org_id)).all():
            if can_access_farm(actor, f.id):
                farm_ids.add(f.id)
        zone_ids = list(db.scalars(select(Zone.id).where(
            Zone.org_id == actor.org_id, Zone.farm_id.in_(farm_ids or {-1})).limit(5000)).all())
        conditions = [Alert.zone_id.in_(zone_ids or [-1])]
        if actor.platform_staff and actor.grant:
            conditions.append(Alert.zone_id.is_(None))
        q = q.where(or_(*conditions))
    if status:
        if status not in ("open", "acknowledged", "resolved"):
            raise HTTPException(400, "Invalid alert status")
        q = q.where(Alert.status == status)
    if severity:
        q = q.where(Alert.severity == severity)
    rows = db.scalars(q.order_by(desc(Alert.ts), desc(Alert.id)).limit(limit)).all()
    return [_alert_dict(a) for a in rows]


@router.post("/alerts/{alert_id}/acknowledge")
def acknowledge_alert(alert_id: int, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "alerts.manage")
    a = db.get(Alert, alert_id)
    if not a or not _alert_visible(db, actor, a):
        raise HTTPException(404, "Alert not found")
    if a.status == "resolved":
        raise HTTPException(409, "Alert is already resolved")
    now = datetime.now(timezone.utc)
    a.status = "acknowledged"
    a.acknowledged = True
    a.acknowledged_by = actor.user.id
    a.acknowledged_at = a.acknowledged_at or now
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="alert.acknowledged",
          resource_type="alert", resource_id=str(a.id), request=request)
    db.commit()
    return _alert_dict(a)


class ResolveAlertIn(BaseModel):
    resolution_note: Optional[str] = Field(default=None, max_length=1000)


@router.post("/alerts/{alert_id}/resolve")
def resolve_alert(alert_id: int, body: Optional[ResolveAlertIn] = None, request: Request = None,
                  actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "alerts.manage")
    a = db.get(Alert, alert_id)
    if not a or not _alert_visible(db, actor, a):
        raise HTTPException(404, "Alert not found")
    now = datetime.now(timezone.utc)
    a.status = "resolved"
    a.acknowledged = True
    a.acknowledged_by = a.acknowledged_by or actor.user.id
    a.acknowledged_at = a.acknowledged_at or now
    a.resolved_by = actor.user.id
    a.resolved_at = now
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="alert.resolved",
          resource_type="alert", resource_id=str(a.id),
          metadata={"note": body.resolution_note if body else None}, request=request)
    db.commit()
    return _alert_dict(a)


class AssignAlertIn(BaseModel):
    user_id: Optional[int] = None


@router.post("/alerts/{alert_id}/assign")
def assign_alert(alert_id: int, body: AssignAlertIn, request: Request,
                 actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "alerts.manage")
    a = db.get(Alert, alert_id)
    if not a or not _alert_visible(db, actor, a):
        raise HTTPException(404, "Alert not found")
    if body.user_id is not None:
        target = db.get(User, body.user_id)
        m = db.scalar(select(Membership).where(Membership.org_id == actor.org_id, Membership.user_id == body.user_id,
                                               Membership.status == "active"))
        if not target or not m:
            raise HTTPException(400, "Assignee is not an active member of this organisation")
    a.assigned_to = body.user_id
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="alert.assigned",
          resource_type="alert", resource_id=str(a.id), metadata={"assigned_to": body.user_id}, request=request)
    db.commit()
    return _alert_dict(a)


# ---------------------------------------------------------------------------
# Notifications
# ---------------------------------------------------------------------------
@router.get("/notifications")
def list_notifications(unread_only: bool = False, limit: int = Query(default=50, ge=1, le=200),
                       actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "notifications.view", "farm.view")
    q = select(Notification).where(Notification.org_id == actor.org_id, Notification.user_id == actor.user.id) \
        .order_by(desc(Notification.created_at)).limit(limit)
    if unread_only:
        q = q.where(Notification.read_at.is_(None))
    rows = db.scalars(q).all()
    return {"items": [{"id": n.id, "type": n.type, "severity": n.severity or "info",
                       "title": n.title, "body": n.body,
                       "resource_type": n.resource_type, "resource_id": n.resource_id,
                       "read_at": _iso(n.read_at), "created_at": _iso(n.created_at)} for n in rows],
            "unread": db.scalar(select(func.count(Notification.id)).where(
                Notification.org_id == actor.org_id, Notification.user_id == actor.user.id, Notification.read_at.is_(None))) or 0}


@router.post("/notifications/{notification_id}/read")
def mark_notification_read(notification_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    n = db.get(Notification, notification_id)
    if not n or n.org_id != actor.org_id or n.user_id != actor.user.id:
        raise HTTPException(404, "Notification not found")
    if not n.read_at:
        n.read_at = datetime.now(timezone.utc)
    db.commit()
    return {"ok": True}


@router.post("/notifications/read-all")
def mark_all_read(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    now = datetime.now(timezone.utc)
    for n in db.scalars(select(Notification).where(Notification.org_id == actor.org_id,
                                                  Notification.user_id == actor.user.id,
                                                  Notification.read_at.is_(None))).all():
        n.read_at = now
    db.commit()
    return {"ok": True}


class NotificationPrefIn(BaseModel):
    alert_severity_min: str = "warning"
    quiet_hours: dict = Field(default_factory=dict)
    email_enabled: bool = False
    push_enabled: bool = False
    sms_enabled: bool = False
    categories: dict = Field(default_factory=dict)
    timezone: str = "UTC"


def _prefs_dict(p: Optional[NotificationPreference]) -> dict:
    if not p:
        return {"alert_severity_min": "warning", "quiet_hours": {}, "categories": {},
                "timezone": "UTC", "email_enabled": False, "push_enabled": False, "sms_enabled": False}
    return {"alert_severity_min": p.alert_severity_min, "quiet_hours": p.quiet_hours or {},
            "categories": p.categories or {}, "timezone": p.timezone or "UTC",
            "email_enabled": p.email_enabled, "push_enabled": p.push_enabled, "sms_enabled": p.sms_enabled}


def _preference_for(db: Session, actor: Actor) -> Optional[NotificationPreference]:
    return db.scalar(select(NotificationPreference).where(
        NotificationPreference.org_id == actor.org_id,
        NotificationPreference.user_id == actor.user.id))


@router.get("/notifications/preferences")
def get_notification_prefs(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    return _prefs_dict(_preference_for(db, actor))


@router.put("/notifications/preferences")
def put_notification_prefs(body: NotificationPrefIn, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if body.alert_severity_min not in ("info", "warning", "critical"):
        raise HTTPException(400, "Invalid severity threshold")
    try:
        quiet_hours = push.validate_quiet_hours(body.quiet_hours)
        categories = push.validate_categories(body.categories)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    tz_name = (body.timezone or "UTC").strip()
    try:
        ZoneInfo(tz_name)
    except Exception:
        raise HTTPException(400, "Invalid timezone")
    p = _preference_for(db, actor)
    if not p:
        p = NotificationPreference(org_id=actor.org_id, user_id=actor.user.id)
        db.add(p)
    p.alert_severity_min = body.alert_severity_min
    p.quiet_hours = quiet_hours
    p.email_enabled = body.email_enabled
    p.push_enabled = body.push_enabled
    p.sms_enabled = body.sms_enabled
    p.categories = categories
    p.timezone = tz_name
    p.updated_at = datetime.now(timezone.utc)
    db.commit()
    return get_notification_prefs(actor, db)


# ---------------------------------------------------------------------------
# Push device registry + delivery observability
# ---------------------------------------------------------------------------
class PushDeviceIn(BaseModel):
    platform: str
    token: str = Field(min_length=8, max_length=4096)
    p256dh: Optional[str] = Field(default=None, max_length=512)
    auth: Optional[str] = Field(default=None, max_length=256)
    device_name: Optional[str] = Field(default=None, max_length=120)
    locale: Optional[str] = Field(default=None, max_length=32)
    timezone: Optional[str] = Field(default=None, max_length=64)


def _push_device_dict(d: PushDevice) -> dict:
    return {"id": d.id, "platform": d.platform, "device_name": d.device_name,
            "enabled": bool(d.enabled and not d.revoked_at), "revoked": bool(d.revoked_at),
            "revoked_at": _iso(d.revoked_at), "locale": d.locale, "timezone": d.timezone,
            "failure_count": int(d.failure_count or 0), "last_seen_at": _iso(d.last_seen_at),
            "last_success_at": _iso(d.last_success_at), "last_failure_at": _iso(d.last_failure_at),
            "created_at": _iso(d.created_at)}


def _revoke_push_device(d: PushDevice, now: datetime) -> None:
    d.enabled = False
    d.revoked_at = d.revoked_at or now
    d.token = ""
    d.p256dh = None
    d.auth_secret = None
    d.updated_at = now


def _validate_push_device(body: PushDeviceIn) -> dict:
    platform = (body.platform or "").strip().lower()
    if platform not in ("web", "android", "ios"):
        raise HTTPException(400, "Platform must be web, android or ios")
    token = body.token.strip()
    if not token or re.search(r"[\s\x00-\x1f\x7f]", token):
        raise HTTPException(400, "Invalid device token")
    p256dh = body.p256dh.strip() if body.p256dh else None
    auth_secret = body.auth.strip() if body.auth else None
    if platform == "web":
        parsed = urlparse(token)
        if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password or len(token) > 2048:
            raise HTTPException(400, "Web push endpoint must be an HTTPS URL")
        if not p256dh or not auth_secret:
            raise HTTPException(400, "Web push registration requires p256dh and auth keys")
        if not re.fullmatch(r"[A-Za-z0-9_\-]{16,256}={0,2}", p256dh) or \
                not re.fullmatch(r"[A-Za-z0-9_\-]{8,128}={0,2}", auth_secret):
            raise HTTPException(400, "Invalid web push subscription keys")
    else:
        if len(token) < 8 or len(token) > 4096 or not re.fullmatch(r"[A-Za-z0-9_.:\-]+", token):
            raise HTTPException(400, "Invalid native push token")
        p256dh = None
        auth_secret = None
    name = re.sub(r"[\x00-\x1f\x7f]+", " ", body.device_name or "").strip()[:120] or f"{platform} device"
    locale = body.locale.strip() if body.locale and re.fullmatch(r"[A-Za-z0-9_-]{2,16}", body.locale.strip()) else None
    tz_name = (body.timezone or "").strip() or None
    if tz_name:
        try:
            ZoneInfo(tz_name)
        except Exception:
            raise HTTPException(400, "Invalid timezone")
    return {"platform": platform, "token": token, "token_hash": push.token_hash(token),
            "p256dh": p256dh, "auth_secret": auth_secret, "device_name": name,
            "locale": locale, "timezone": tz_name}


@router.get("/push/config")
def push_config(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    pref = _preference_for(db, actor)
    summary = push.registry().summary()
    vcfg = summary.get("web", {})
    return {
        "web_push": {"enabled": bool(vcfg.get("configured") and settings.vapid_public_key),
                     "vapid_public_key": settings.vapid_public_key or None},
        "platforms": summary,
        "push_enabled": bool(pref.push_enabled) if pref else False,
        "categories": list(push.CATEGORIES),
        "worker_running": push.runtime_status().get("worker_running", False),
    }


@router.get("/push/devices")
def list_push_devices(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    rows = db.scalars(select(PushDevice).where(
        PushDevice.org_id == actor.org_id, PushDevice.user_id == actor.user.id
    ).order_by(desc(PushDevice.last_seen_at), desc(PushDevice.id)).limit(100)).all()
    active = sum(1 for d in rows if not d.revoked_at and d.enabled)
    return {"items": [_push_device_dict(d) for d in rows], "active": active,
            "max_devices": int(settings.push_max_devices_per_user)}


@router.post("/push/devices", status_code=201)
def register_push_device(body: PushDeviceIn, request: Request,
                         actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    data = _validate_push_device(body)
    now = datetime.now(timezone.utc)
    existing = db.scalar(select(PushDevice).where(
        PushDevice.org_id == actor.org_id, PushDevice.platform == data["platform"],
        PushDevice.token_hash == data["token_hash"], PushDevice.revoked_at.is_(None)).limit(1))
    if existing and existing.user_id != actor.user.id:
        _revoke_push_device(existing, now)
        audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="push.device_reassigned",
              resource_type="push_device", resource_id=str(existing.id),
              metadata={"previous_user_id": existing.user_id, "platform": data["platform"]}, request=request)
        db.flush()
        existing = None
    if existing:
        existing.token = data["token"]
        existing.p256dh = data["p256dh"]
        existing.auth_secret = data["auth_secret"]
        existing.device_name = data["device_name"]
        existing.locale = data["locale"]
        existing.timezone = data["timezone"]
        existing.enabled = True
        existing.failure_count = 0
        existing.last_seen_at = now
        existing.updated_at = now
        device = existing
        created = False
    else:
        active_count = db.scalar(select(func.count(PushDevice.id)).where(
            PushDevice.org_id == actor.org_id, PushDevice.user_id == actor.user.id,
            PushDevice.revoked_at.is_(None), PushDevice.enabled.is_(True))) or 0
        if int(active_count) >= int(settings.push_max_devices_per_user):
            raise HTTPException(400, "Push device limit reached; revoke an old device first")
        device = PushDevice(org_id=actor.org_id, user_id=actor.user.id, platform=data["platform"],
                            token=data["token"], token_hash=data["token_hash"],
                            p256dh=data["p256dh"], auth_secret=data["auth_secret"],
                            device_name=data["device_name"], locale=data["locale"], timezone=data["timezone"],
                            enabled=True, failure_count=0, last_seen_at=now, created_at=now, updated_at=now)
        db.add(device)
        created = True
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id,
          action="push.device_registered" if created else "push.device_refreshed",
          resource_type="push_device", resource_id=str(device.id),
          metadata={"platform": device.platform}, request=request)
    db.commit()
    out = _push_device_dict(device)
    out["created"] = created
    return out


@router.delete("/push/devices/{device_id}")
def revoke_push_device(device_id: int, request: Request,
                       actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    d = db.get(PushDevice, device_id)
    if not d or d.org_id != actor.org_id or d.user_id != actor.user.id:
        raise HTTPException(404, "Push device not found")
    now = datetime.now(timezone.utc)
    _revoke_push_device(d, now)
    for delivery in db.scalars(select(NotificationDelivery).where(
            NotificationDelivery.org_id == actor.org_id,
            NotificationDelivery.device_id == d.id,
            NotificationDelivery.status.in_(("queued", "retry"))).with_for_update()).all():
        delivery.status = "cancelled"
        delivery.last_error = "device_revoked"
        delivery.next_attempt_at = None
        delivery.updated_at = now
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="push.device_revoked",
          resource_type="push_device", resource_id=str(d.id), metadata={"platform": d.platform}, request=request)
    db.commit()
    return {"ok": True}


@router.get("/platform/push/status")
def platform_push_status(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if not _is_platform(actor):
        raise HTTPException(403, "Platform staff required")
    delivery_rows = db.execute(select(
        NotificationDelivery.status, func.count(NotificationDelivery.id)
    ).group_by(NotificationDelivery.status)).all()
    channel_rows = db.execute(select(
        NotificationDelivery.channel, NotificationDelivery.status, func.count(NotificationDelivery.id)
    ).group_by(NotificationDelivery.channel, NotificationDelivery.status)).all()
    device_rows = db.execute(select(
        PushDevice.platform, func.count(PushDevice.id)
    ).where(PushDevice.revoked_at.is_(None), PushDevice.enabled.is_(True)).group_by(PushDevice.platform)).all()
    return {
        "runtime": push.runtime_status(),
        "deliveries_by_status": {str(k): int(v) for k, v in delivery_rows},
        "deliveries_by_channel": [{"channel": c, "status": s, "count": int(n)} for c, s, n in channel_rows],
        "active_devices_by_platform": {str(p): int(n) for p, n in device_rows},
        "note": ("Providers remain disabled until server-side VAPID/FCM/APNs credentials are configured; "
                 "no secrets or device tokens are exposed. Delivery counts include unconfigured state."),
    }


# ---------------------------------------------------------------------------
# Tasks
# ---------------------------------------------------------------------------
def _member_for_org(db: Session, actor: Actor, membership_id: Optional[int]) -> Optional[Membership]:
    if membership_id is None:
        return None
    m = db.get(Membership, membership_id)
    if not m or m.org_id != actor.org_id or m.status != "active":
        raise HTTPException(400, "Assignee is not an active member of this organisation")
    return m


def _task_dict(db: Session, t: Task) -> dict:
    m = db.get(Membership, t.assignee_membership_id) if t.assignee_membership_id else None
    u = db.get(User, m.user_id) if m else None
    z = db.get(Zone, t.zone_id) if t.zone_id else None
    f = db.get(Farm, t.farm_id)
    return {"id": t.id, "org_id": t.org_id, "farm_id": t.farm_id, "farm_name": f.name if f else None,
            "zone_id": t.zone_id, "zone_name": z.name if z else None, "title": t.title,
            "description": t.description, "assignee_membership_id": t.assignee_membership_id,
            "assignee_name": u.name if u else None, "assignee_email": u.email if u else None,
            "created_by": t.created_by, "due_at": _iso(t.due_at), "priority": t.priority,
            "status": t.status, "completed_at": _iso(t.completed_at), "created_at": _iso(t.created_at),
            "updated_at": _iso(t.updated_at)}


def _task_visible(db: Session, actor: Actor, t: Task) -> bool:
    if t.org_id != actor.org_id:
        return False
    f = db.get(Farm, t.farm_id)
    if not f or not can_access_farm(actor, f.id):
        return False
    if actor.role == "field_employee" and actor.membership:
        return t.assignee_membership_id in (actor.membership.id, None)
    return True


class TaskIn(BaseModel):
    farm_id: int
    zone_id: Optional[int] = None
    title: str = Field(min_length=2, max_length=200)
    description: Optional[str] = Field(default=None, max_length=4000)
    assignee_membership_id: Optional[int] = None
    due_at: Optional[datetime] = None
    priority: str = "normal"


@router.get("/tasks")
def list_tasks(status: Optional[str] = None, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "tasks.view", "tasks.complete", "farm.view")
    farm_ids = {f.id for f in db.scalars(select(Farm).where(Farm.org_id == actor.org_id)).all()
                if can_access_farm(actor, f.id)}
    q = select(Task).where(Task.org_id == actor.org_id, Task.farm_id.in_(farm_ids or {-1}))
    if actor.role == "field_employee" and actor.membership:
        q = q.where(or_(Task.assignee_membership_id == actor.membership.id,
                        Task.assignee_membership_id.is_(None)))
    if status:
        q = q.where(Task.status == status)
    q = q.order_by(desc(Task.created_at)).limit(500)
    return [_task_dict(db, t) for t in db.scalars(q).all() if _task_visible(db, actor, t)]


@router.post("/tasks", status_code=201)
def create_task(body: TaskIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "tasks.manage")
    farm = _farm_access(db, actor, body.farm_id)
    if body.zone_id is not None:
        z, _ = _zone_access(db, actor, body.zone_id)
        if z.farm_id != farm.id:
            raise HTTPException(400, "Zone does not belong to the task farm")
    if body.priority not in ("low", "normal", "high", "urgent"):
        raise HTTPException(400, "Invalid priority")
    m = _member_for_org(db, actor, body.assignee_membership_id)
    if m and m.role not in ("owner", "admin"):
        assigned = db.scalar(select(FarmAssignment.id).where(FarmAssignment.membership_id == m.id,
                                                             FarmAssignment.farm_id == farm.id))
        if not assigned:
            raise HTTPException(400, "Assignee does not have access to this farm")
    t = Task(org_id=actor.org_id, farm_id=farm.id, zone_id=body.zone_id, title=body.title.strip(),
             description=body.description, assignee_membership_id=body.assignee_membership_id,
             created_by=actor.user.id, due_at=body.due_at, priority=body.priority, status="open")
    db.add(t)
    db.flush()
    if m:
        push.create_notification(db, org_id=actor.org_id, user_id=m.user_id, type_="task_assigned",
                                 title=f"New task: {t.title}", body=f"Due {_iso(t.due_at) or 'unscheduled'}",
                                 resource_type="task", resource_id=str(t.id),
                                 severity=push.SEVERITY_BY_PRIORITY.get(t.priority, "info"))
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="task.created",
          resource_type="task", resource_id=str(t.id), metadata={"farm_id": farm.id, "title": t.title}, request=request)
    db.commit()
    return _task_dict(db, t)


class TaskPatch(BaseModel):
    title: Optional[str] = Field(default=None, min_length=2, max_length=200)
    description: Optional[str] = Field(default=None, max_length=4000)
    assignee_membership_id: Optional[int] = None
    due_at: Optional[datetime] = None
    priority: Optional[str] = None
    status: Optional[str] = None


@router.patch("/tasks/{task_id}")
def update_task(task_id: int, body: TaskPatch, request: Request,
                actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t or not _task_visible(db, actor, t):
        raise HTTPException(404, "Task not found")
    is_manager = "tasks.manage" in actor.permissions
    is_assignee = bool(actor.membership and t.assignee_membership_id == actor.membership.id)
    if not is_manager and not (is_assignee and "tasks.complete" in actor.permissions):
        raise HTTPException(403, "Insufficient permission")
    if not is_manager:
        # Assignees may only progress/complete their own task.
        if body.status and body.status not in ("in_progress", "done"):
            raise HTTPException(403, "Only managers can change task status to " + body.status)
        if any(v is not None for v in (body.title, body.description, body.assignee_membership_id, body.due_at, body.priority)):
            raise HTTPException(403, "Only managers can edit task details or assignment")
    if body.priority and body.priority not in ("low", "normal", "high", "urgent"):
        raise HTTPException(400, "Invalid priority")
    if body.status and body.status not in ("open", "in_progress", "done", "cancelled"):
        raise HTTPException(400, "Invalid task status")
    if body.title is not None:
        t.title = body.title.strip()
    if body.description is not None:
        t.description = body.description
    if body.priority is not None:
        t.priority = body.priority
    if body.due_at is not None:
        t.due_at = body.due_at
    if "assignee_membership_id" in body.model_fields_set:
        m = _member_for_org(db, actor, body.assignee_membership_id)
        if m and m.role not in ("owner", "admin"):
            assigned = db.scalar(select(FarmAssignment.id).where(
                FarmAssignment.membership_id == m.id, FarmAssignment.farm_id == t.farm_id))
            if not assigned:
                raise HTTPException(400, "Assignee does not have access to this farm")
        t.assignee_membership_id = body.assignee_membership_id
        if m:
            push.create_notification(db, org_id=actor.org_id, user_id=m.user_id, type_="task_assigned",
                                     title=f"Task assigned: {t.title}", body=None, resource_type="task",
                                     resource_id=str(t.id),
                                     severity=push.SEVERITY_BY_PRIORITY.get(t.priority, "info"))
    if body.status is not None:
        t.status = body.status
        if body.status == "done":
            t.completed_at = datetime.now(timezone.utc)
        elif t.completed_at and body.status != "done":
            t.completed_at = None
    t.updated_at = datetime.now(timezone.utc)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="task.updated",
          resource_type="task", resource_id=str(t.id),
          metadata={k: (str(v) if isinstance(v, (datetime,)) else v) for k, v in body.model_dump(exclude_unset=True).items()},
          request=request)
    db.commit()
    return _task_dict(db, t)


class TaskUpdateIn(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


@router.post("/tasks/{task_id}/updates", status_code=201)
def add_task_update(task_id: int, body: TaskUpdateIn, request: Request,
                    actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t or not _task_visible(db, actor, t):
        raise HTTPException(404, "Task not found")
    if not ("tasks.manage" in actor.permissions or (actor.membership and t.assignee_membership_id == actor.membership.id)):
        raise HTTPException(403, "Insufficient permission")
    u = TaskUpdate(org_id=actor.org_id, task_id=t.id, author_user_id=actor.user.id, body=body.body.strip())
    db.add(u)
    t.updated_at = datetime.now(timezone.utc)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="task.update_added",
          resource_type="task", resource_id=str(t.id), metadata={"update_id": u.id}, request=request)
    db.commit()
    return {"id": u.id, "task_id": t.id, "author_user_id": u.author_user_id, "body": u.body, "created_at": _iso(u.created_at)}


@router.get("/tasks/{task_id}/updates")
def list_task_updates(task_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t or not _task_visible(db, actor, t):
        raise HTTPException(404, "Task not found")
    rows = db.scalars(select(TaskUpdate).where(TaskUpdate.task_id == t.id).order_by(TaskUpdate.created_at)).all()
    out = []
    for u in rows:
        author = db.get(User, u.author_user_id) if u.author_user_id else None
        out.append({"id": u.id, "body": u.body, "author_name": author.name if author else None,
                    "author_user_id": u.author_user_id, "created_at": _iso(u.created_at)})
    return out


# ---------------------------------------------------------------------------
# Work orders and equipment
# ---------------------------------------------------------------------------
def _work_order_dict(db: Session, w: WorkOrder) -> dict:
    f = db.get(Farm, w.farm_id)
    u = db.get(User, w.assignee_user_id) if w.assignee_user_id else None
    return {"id": w.id, "org_id": w.org_id, "farm_id": w.farm_id, "farm_name": f.name if f else None,
            "type": w.type, "status": w.status, "assignee_user_id": w.assignee_user_id,
            "assignee_name": u.name if u else None, "scheduled_for": _iso(w.scheduled_for),
            "completed_at": _iso(w.completed_at), "notes": w.notes, "checklist": w.checklist or [],
            "created_by": w.created_by, "created_at": _iso(w.created_at)}


class WorkOrderIn(BaseModel):
    farm_id: int
    type: str = "inspect"
    notes: Optional[str] = Field(default=None, max_length=2000)
    checklist: list = Field(default_factory=list)
    assignee_user_id: Optional[int] = None
    scheduled_for: Optional[datetime] = None


@router.get("/work-orders")
def list_work_orders(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "workorders.manage", "workorders.request", "farm.view")
    q = select(WorkOrder).order_by(desc(WorkOrder.id)).limit(200)
    if not _is_platform(actor):
        q = q.where(WorkOrder.org_id == actor.org_id)
    rows = db.scalars(q).all()
    if not _is_platform(actor):
        rows = [w for w in rows if _work_order_farm_visible(db, actor, w)]
    return [_work_order_dict(db, w) for w in rows]


def _work_order_farm_visible(db: Session, actor: Actor, w: WorkOrder) -> bool:
    f = db.get(Farm, w.farm_id)
    return bool(f and f.org_id == actor.org_id and can_access_farm(actor, f.id))


@router.post("/work-orders", status_code=201)
def create_work_order(body: WorkOrderIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if body.type not in ("install", "repair", "replace", "inspect"):
        raise HTTPException(400, "Invalid work order type")
    if _is_platform(actor):
        _require(actor, "workorders.manage")
        farm = db.get(Farm, body.farm_id)
        if not farm:
            raise HTTPException(404, "Farm not found")
        org_id = farm.org_id
    else:
        _require(actor, "workorders.request")
        farm = _farm_access(db, actor, body.farm_id)
        org_id = actor.org_id
    assignee_id = body.assignee_user_id if _is_platform(actor) else None
    if assignee_id is not None:
        tm = db.scalar(select(Membership).where(Membership.user_id == assignee_id, Membership.org_id == actor.org_id,
                                                Membership.status == "active")) if _is_platform(actor) else None
        if not tm or tm.role != "technician":
            raise HTTPException(400, "Assignee must be an active platform technician")
    w = WorkOrder(org_id=org_id, farm_id=farm.id, type=body.type, status="open", assignee_user_id=assignee_id,
                  scheduled_for=body.scheduled_for, notes=body.notes, checklist=body.checklist,
                  created_by=actor.user.id)
    db.add(w)
    db.flush()
    audit(db, org_id=org_id, actor_user_id=actor.user.id, action="work_order.created",
          resource_type="work_order", resource_id=str(w.id), metadata={"farm_id": farm.id, "type": w.type}, request=request)
    db.commit()
    return _work_order_dict(db, w)


class WorkOrderPatch(BaseModel):
    status: Optional[str] = None
    assignee_user_id: Optional[int] = None
    scheduled_for: Optional[datetime] = None
    notes: Optional[str] = Field(default=None, max_length=4000)
    checklist: Optional[list] = None


@router.patch("/work-orders/{work_order_id}")
def update_work_order(work_order_id: int, body: WorkOrderPatch, request: Request,
                      actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if not _is_platform(actor):
        raise HTTPException(403, "Platform technician or administrator required")
    _require(actor, "workorders.manage")
    w = db.get(WorkOrder, work_order_id)
    if not w:
        raise HTTPException(404, "Work order not found")
    if body.status is not None:
        if body.status not in ("open", "scheduled", "in_progress", "completed", "cancelled"):
            raise HTTPException(400, "Invalid work order status")
        w.status = body.status
        if body.status == "completed":
            w.completed_at = datetime.now(timezone.utc)
            for g in db.scalars(select(ServiceGrant).where(ServiceGrant.work_order_id == w.id, ServiceGrant.status == "active")).all():
                g.status = "revoked"
                g.revoked_at = w.completed_at
                g.revoked_by = actor.user.id
    if body.assignee_user_id is not None:
        tm = db.scalar(select(Membership).where(Membership.user_id == body.assignee_user_id, Membership.org_id == actor.org_id,
                                                Membership.status == "active"))
        if not tm or tm.role != "technician":
            raise HTTPException(400, "Assignee must be an active platform technician")
        w.assignee_user_id = body.assignee_user_id
    if body.scheduled_for is not None:
        w.scheduled_for = body.scheduled_for
    if body.notes is not None:
        w.notes = body.notes
    if body.checklist is not None:
        w.checklist = body.checklist
    audit(db, org_id=w.org_id, actor_user_id=actor.user.id, action="work_order.updated",
          resource_type="work_order", resource_id=str(w.id),
          metadata={k: (str(v) if isinstance(v, datetime) else v) for k, v in body.model_dump(exclude_unset=True).items()},
          request=request)
    db.commit()
    return _work_order_dict(db, w)


class EquipmentIn(BaseModel):
    farm_id: Optional[int] = None
    name: str = Field(min_length=2, max_length=160)
    category: str = "general"
    serial: Optional[str] = Field(default=None, max_length=120)
    quantity: int = Field(default=1, ge=0, le=100000)
    status: str = "available"
    purchase_ref: Optional[str] = Field(default=None, max_length=120)


@router.get("/equipment")
def list_equipment(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "equipment.manage", "farm.view")
    rows = db.scalars(select(EquipmentItem).where(EquipmentItem.org_id == actor.org_id).order_by(EquipmentItem.name)).all()
    out = []
    for e in rows:
        if e.farm_id and not can_access_farm(actor, e.farm_id):
            continue
        out.append({"id": e.id, "farm_id": e.farm_id, "name": e.name, "category": e.category,
                    "serial": e.serial, "quantity": e.quantity, "status": e.status,
                    "purchase_ref": e.purchase_ref, "created_at": _iso(e.created_at)})
    return out


@router.post("/equipment", status_code=201)
def create_equipment(body: EquipmentIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "equipment.manage")
    if body.farm_id is not None:
        _farm_access(db, actor, body.farm_id)
    e = EquipmentItem(org_id=actor.org_id, farm_id=body.farm_id, name=body.name.strip(), category=body.category,
                      serial=body.serial, quantity=body.quantity, status=body.status, purchase_ref=body.purchase_ref)
    db.add(e)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="equipment.created",
          resource_type="equipment_item", resource_id=str(e.id), request=request)
    db.commit()
    return {"id": e.id, "farm_id": e.farm_id, "name": e.name, "category": e.category, "serial": e.serial,
            "quantity": e.quantity, "status": e.status, "purchase_ref": e.purchase_ref, "created_at": _iso(e.created_at)}


@router.patch("/equipment/{item_id}")
def update_equipment(item_id: int, body: dict, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "equipment.manage")
    e = db.get(EquipmentItem, item_id)
    if not e or e.org_id != actor.org_id:
        raise HTTPException(404, "Equipment item not found")
    if e.farm_id and not can_access_farm(actor, e.farm_id):
        raise HTTPException(404, "Equipment item not found")
    for field in ("name", "category", "serial", "quantity", "status", "purchase_ref"):
        if field in body:
            if field == "quantity":
                qty = int(body[field])
                if qty < 0 or qty > 100000:
                    raise HTTPException(400, "Invalid quantity")
                e.quantity = qty
            else:
                setattr(e, field, str(body[field])[:255] if body[field] is not None else None)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="equipment.updated",
          resource_type="equipment_item", resource_id=str(e.id), request=request)
    db.commit()
    return {"id": e.id, "farm_id": e.farm_id, "name": e.name, "category": e.category, "serial": e.serial,
            "quantity": e.quantity, "status": e.status, "purchase_ref": e.purchase_ref, "created_at": _iso(e.created_at)}


# ---------------------------------------------------------------------------
# Crops, zone profiles, harvests, resource logs, weather
# ---------------------------------------------------------------------------
class CropCycleIn(BaseModel):
    farm_id: int
    zone_id: Optional[int] = None
    crop_name: str = Field(min_length=1, max_length=120)
    variety: Optional[str] = Field(default=None, max_length=120)
    planting_date: Optional[date] = None
    expected_harvest: Optional[date] = None
    status: str = "active"
    notes: Optional[str] = Field(default=None, max_length=2000)


def _crop_dict(c: CropCycle, z: Optional[Zone]) -> dict:
    return {"id": c.id, "farm_id": c.farm_id, "zone_id": c.zone_id, "zone_name": z.name if z else None,
            "crop_name": c.crop_name, "variety": c.variety,
            "planting_date": c.planting_date.isoformat() if c.planting_date else None,
            "expected_harvest": c.expected_harvest.isoformat() if c.expected_harvest else None,
            "status": c.status, "notes": c.notes, "created_at": _iso(c.created_at)}


@router.get("/crop-cycles")
def list_crop_cycles(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "crops.view", "crops.manage", "farm.view")
    farm_ids = {f.id for f in _accessible_farms(db, actor)}
    rows = db.scalars(select(CropCycle).where(CropCycle.org_id == actor.org_id).order_by(desc(CropCycle.id)).limit(300)).all()
    return [_crop_dict(c, db.get(Zone, c.zone_id) if c.zone_id else None) for c in rows if c.farm_id in farm_ids]


@router.post("/crop-cycles", status_code=201)
def create_crop_cycle(body: CropCycleIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "crops.manage")
    farm = _farm_access(db, actor, body.farm_id)
    if body.zone_id is not None:
        z, _ = _zone_access(db, actor, body.zone_id)
        if z.farm_id != farm.id:
            raise HTTPException(400, "Zone does not belong to farm")
    if body.status not in ("planned", "active", "harvested", "abandoned"):
        raise HTTPException(400, "Invalid crop cycle status")
    c = CropCycle(org_id=actor.org_id, farm_id=farm.id, zone_id=body.zone_id, crop_name=body.crop_name.strip(),
                  variety=body.variety, planting_date=body.planting_date, expected_harvest=body.expected_harvest,
                  status=body.status, notes=body.notes)
    db.add(c)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="crop_cycle.created",
          resource_type="crop_cycle", resource_id=str(c.id), request=request)
    db.commit()
    return _crop_dict(c, db.get(Zone, c.zone_id) if c.zone_id else None)


class ProfileIn(BaseModel):
    soil_thresholds: dict
    irrigation_rules: dict = Field(default_factory=lambda: {"advisory_only": True})
    sensor_calibration: dict = Field(default_factory=dict)
    model_profile: str = "default-v1"


@router.get("/zones/{zone_id}/profile")
def get_zone_profile(zone_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "telemetry.view", "farm.view", "crops.view")
    z, _ = _zone_access(db, actor, zone_id)
    p = db.scalar(select(ZoneProfile).where(ZoneProfile.zone_id == z.id).order_by(desc(ZoneProfile.version)).limit(1))
    if not p:
        raise HTTPException(404, "Zone profile not found")
    return {"id": p.id, "zone_id": p.zone_id, "version": p.version, "soil_thresholds": p.soil_thresholds,
            "irrigation_rules": p.irrigation_rules, "sensor_calibration": p.sensor_calibration,
            "model_profile": p.model_profile, "advisory_only": True, "created_at": _iso(p.created_at)}


@router.put("/zones/{zone_id}/profile")
def put_zone_profile(zone_id: int, body: ProfileIn, request: Request,
                     actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "crops.manage")
    z, _ = _zone_access(db, actor, zone_id)
    th = body.soil_thresholds or {}
    try:
        high = float(th.get("high_below", 25)); med = float(th.get("medium_below", 35)); wilt = float(th.get("wilting", 20))
    except (TypeError, ValueError):
        raise HTTPException(400, "Thresholds must be numeric")
    if not (0 <= wilt < high < med <= 100):
        raise HTTPException(400, "Thresholds must satisfy 0 <= wilting < high_below < medium_below <= 100")
    if body.irrigation_rules.get("actuation") or body.irrigation_rules.get("auto_control"):
        raise HTTPException(400, "TrustFarm is advisory-only; automatic actuation rules are not accepted")
    prev = db.scalar(select(ZoneProfile).where(ZoneProfile.zone_id == z.id).order_by(desc(ZoneProfile.version)).limit(1))
    version = (prev.version + 1) if prev else 1
    p = ZoneProfile(org_id=actor.org_id, zone_id=z.id, soil_thresholds={"high_below": high, "medium_below": med, "wilting": wilt},
                    irrigation_rules={**body.irrigation_rules, "advisory_only": True},
                    sensor_calibration=body.sensor_calibration, model_profile=body.model_profile, version=version)
    db.add(p)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="zone_profile.updated",
          resource_type="zone_profile", resource_id=str(p.id), metadata={"zone_id": z.id, "version": version}, request=request)
    db.commit()
    return {"id": p.id, "zone_id": z.id, "version": p.version, "soil_thresholds": p.soil_thresholds,
            "irrigation_rules": p.irrigation_rules, "sensor_calibration": p.sensor_calibration,
            "model_profile": p.model_profile, "advisory_only": True}


class HarvestIn(BaseModel):
    farm_id: int
    zone_id: Optional[int] = None
    crop_cycle_id: Optional[int] = None
    crop_name: str = Field(min_length=1, max_length=120)
    quantity_kg: float = Field(gt=0, le=10_000_000)
    grade: Optional[str] = Field(default=None, max_length=40)
    harvested_at: date = Field(default_factory=date.today)
    notes: Optional[str] = Field(default=None, max_length=1000)


@router.get("/harvests")
def list_harvests(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "crops.view", "crops.manage", "farm.view")
    farm_ids = {f.id for f in _accessible_farms(db, actor)}
    rows = db.scalars(select(HarvestRecord).where(HarvestRecord.org_id == actor.org_id).order_by(desc(HarvestRecord.harvested_at)).limit(200)).all()
    return [{"id": h.id, "farm_id": h.farm_id, "zone_id": h.zone_id, "crop_name": h.crop_name,
             "quantity_kg": h.quantity_kg, "grade": h.grade, "harvested_at": h.harvested_at.isoformat(),
             "notes": h.notes, "created_at": _iso(h.created_at)} for h in rows if h.farm_id in farm_ids]


@router.post("/harvests", status_code=201)
def create_harvest(body: HarvestIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "crops.manage")
    farm = _farm_access(db, actor, body.farm_id)
    if body.zone_id is not None:
        z, _ = _zone_access(db, actor, body.zone_id)
        if z.farm_id != farm.id:
            raise HTTPException(400, "Zone does not belong to farm")
    h = HarvestRecord(org_id=actor.org_id, farm_id=farm.id, zone_id=body.zone_id, crop_cycle_id=body.crop_cycle_id,
                      crop_name=body.crop_name, quantity_kg=body.quantity_kg, grade=body.grade,
                      harvested_at=body.harvested_at, notes=body.notes, recorded_by=actor.user.id)
    db.add(h)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="harvest.recorded",
          resource_type="harvest_record", resource_id=str(h.id), metadata={"quantity_kg": h.quantity_kg}, request=request)
    db.commit()
    return {"id": h.id, "farm_id": h.farm_id, "zone_id": h.zone_id, "crop_name": h.crop_name,
            "quantity_kg": h.quantity_kg, "grade": h.grade, "harvested_at": h.harvested_at.isoformat(),
            "notes": h.notes, "created_at": _iso(h.created_at)}


class ResourceLogIn(BaseModel):
    farm_id: int
    zone_id: Optional[int] = None
    resource_type: str
    quantity: float = Field(gt=0, le=10_000_000)
    unit: str = Field(min_length=1, max_length=30)
    product_name: Optional[str] = Field(default=None, max_length=160)
    applied_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    notes: Optional[str] = Field(default=None, max_length=1000)


@router.get("/resource-logs")
def list_resource_logs(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "crops.view", "crops.manage", "farm.view")
    farm_ids = {f.id for f in _accessible_farms(db, actor)}
    rows = db.scalars(select(ResourceLog).where(ResourceLog.org_id == actor.org_id).order_by(desc(ResourceLog.applied_at)).limit(200)).all()
    return [{"id": r.id, "farm_id": r.farm_id, "zone_id": r.zone_id, "resource_type": r.resource_type,
             "quantity": r.quantity, "unit": r.unit, "product_name": r.product_name,
             "applied_at": _iso(r.applied_at), "notes": r.notes} for r in rows if r.farm_id in farm_ids]


@router.post("/resource-logs", status_code=201)
def create_resource_log(body: ResourceLogIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "crops.manage")
    if body.resource_type not in ("water", "fertilizer", "pesticide", "fuel", "labour", "other"):
        raise HTTPException(400, "Invalid resource type")
    farm = _farm_access(db, actor, body.farm_id)
    if body.zone_id is not None:
        z, _ = _zone_access(db, actor, body.zone_id)
        if z.farm_id != farm.id:
            raise HTTPException(400, "Zone does not belong to farm")
    r = ResourceLog(org_id=actor.org_id, farm_id=farm.id, zone_id=body.zone_id, resource_type=body.resource_type,
                    quantity=body.quantity, unit=body.unit, product_name=body.product_name,
                    applied_at=body.applied_at, notes=body.notes, recorded_by=actor.user.id)
    db.add(r)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="resource_log.recorded",
          resource_type="resource_log", resource_id=str(r.id), metadata={"resource_type": r.resource_type, "quantity": r.quantity}, request=request)
    db.commit()
    return {"id": r.id, "farm_id": r.farm_id, "zone_id": r.zone_id, "resource_type": r.resource_type,
            "quantity": r.quantity, "unit": r.unit, "product_name": r.product_name,
            "applied_at": _iso(r.applied_at), "notes": r.notes, "created_at": _iso(r.created_at)}


@router.get("/farms/{farm_id}/weather")
def farm_weather(farm_id: int, refresh: bool = False, request: Request = None,
                 actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "farm.view", "telemetry.view")
    farm = _farm_access(db, actor, farm_id)
    now = datetime.now(timezone.utc)
    latest = db.scalar(select(WeatherSnapshot).where(WeatherSnapshot.farm_id == farm.id)
                       .order_by(desc(WeatherSnapshot.ts)).limit(1))
    if latest and ((now - latest.ts).total_seconds() < 1800 or (
            refresh and (now - latest.ts).total_seconds() < 60)):
        return {"farm_id": farm.id, "source": latest.source, "ts": _iso(latest.ts), "cached": True,
                "payload": latest.payload}
    if farm.latitude is None or farm.longitude is None:
        if latest:
            return {"farm_id": farm.id, "source": latest.source, "ts": _iso(latest.ts), "cached": True,
                    "payload": latest.payload, "note": "Set farm coordinates to refresh weather."}
        raise HTTPException(400, "Set farm latitude and longitude to fetch weather")
    # Fixed external provider URL; no user-supplied URL (SSRF-safe).
    try:
        resp = httpx.get("https://api.open-meteo.com/v1/forecast", params={
            "latitude": farm.latitude, "longitude": farm.longitude,
            "current": "temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m",
            "hourly": "precipitation_probability,temperature_2m,relative_humidity_2m",
            "forecast_days": 3, "timezone": farm.timezone,
        }, timeout=6.0)
        resp.raise_for_status()
        payload = resp.json()
    except Exception as exc:
        if latest:
            return {"farm_id": farm.id, "source": latest.source, "ts": _iso(latest.ts), "cached": True,
                    "stale": True, "payload": latest.payload, "note": "Weather provider unavailable; showing cached snapshot."}
        raise HTTPException(503, "Weather provider unavailable") from exc
    snap = WeatherSnapshot(org_id=actor.org_id, farm_id=farm.id, ts=now, source="open-meteo", payload=payload)
    db.add(snap)
    db.commit()
    return {"farm_id": farm.id, "source": snap.source, "ts": _iso(snap.ts), "cached": False, "payload": payload}
