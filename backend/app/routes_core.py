"""Tenancy, identity administration, farms/zones, audit, reports, exports and service desk APIs."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import desc, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import push
from .auth import (
    Actor, CUSTOMER_ROLES, PLATFORM_ROLES, audit, can_access_farm, ensure_farm_access,
    hash_password, hash_token, legacy_role_for_membership, require_perm, resolve_actor,
    revoke_all_sessions,
)
from .config import settings
from .db import get_context, get_db, restore_context, set_context
from .models import (
    Alert, AuditLog, Conversation, ConversationParticipant, Device, DeviceAssignment,
    DeviceCredential, EnergyRecord, ExportJob, Farm, FarmAssignment, Invitation, Membership,
    Organization, Reading, Recommendation, ServiceGrant, Subscription, SupportTicket, Task,
    TrustResult, User, WorkOrder, Zone, ZoneProfile,
)

router = APIRouter(tags=["core"])

ROLE_LABELS = {
    "platform_owner": "Platform owner", "platform_admin": "Platform administrator",
    "support_agent": "Support agent", "technician": "Technician",
    "owner": "Owner", "admin": "Administrator", "farm_manager": "Farm manager",
    "field_employee": "Field employee", "viewer": "Viewer", "guest_consultant": "Guest consultant",
}
DEFAULT_ENTITLEMENTS = {
    "max_farms": 5, "max_zones": 20, "max_members": 25, "max_devices": 50,
    "assistant_enabled": False, "retention_days": 730,
}


def _iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat() if dt else None


def _require(actor: Actor, *perms: str) -> None:
    if not any(p in actor.permissions for p in perms):
        raise HTTPException(403, "Insufficient permission")


def _is_platform_actor(actor: Actor) -> bool:
    return actor.org.type == "platform" and actor.platform_staff


def _require_platform_actor(actor: Actor) -> None:
    if not _is_platform_actor(actor):
        raise HTTPException(403, "Platform access required")


def _slugify(value: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", value.lower().strip()).strip("-")
    return (s or "org")[:60]


def _subscription(db: Session, org_id: int) -> Optional[Subscription]:
    return db.scalar(select(Subscription).where(Subscription.org_id == org_id).order_by(desc(Subscription.id)).limit(1))


def _entitlements(db: Session, org_id: int) -> dict:
    sub = _subscription(db, org_id)
    ent = dict(DEFAULT_ENTITLEMENTS)
    if sub and isinstance(sub.entitlements, dict):
        ent.update(sub.entitlements)
    return ent


def _org_usage(db: Session, org_id: int) -> dict:
    first = lambda stmt: db.scalar(stmt) or 0  # noqa: E731
    return {
        "farms": first(select(func.count(Farm.id)).where(Farm.org_id == org_id, Farm.status != "archived")),
        "zones": first(select(func.count(Zone.id)).where(Zone.org_id == org_id, Zone.status != "archived")),
        "members": first(select(func.count(Membership.id)).where(Membership.org_id == org_id, Membership.status == "active")),
        "devices": first(select(func.count(Device.id)).where(Device.org_id == org_id)),
    }


def _check_entitlement(db: Session, org_id: int, key: str) -> None:
    ent = _entitlements(db, org_id)
    limit = int(ent.get(key, 0) or 0)
    usage_key = {"max_farms": "farms", "max_zones": "zones", "max_members": "members", "max_devices": "devices"}[key]
    if limit > 0 and _org_usage(db, org_id)[usage_key] >= limit:
        raise HTTPException(409, f"Plan limit reached for {usage_key} ({limit})")


def _org_dict(org: Organization, db: Optional[Session] = None) -> dict:
    out = {
        "id": org.id, "name": org.name, "slug": org.slug, "type": org.type, "status": org.status,
        "timezone": org.timezone, "country": org.country, "assistant_enabled": org.assistant_enabled,
        "settings": org.settings or {}, "created_at": _iso(org.created_at), "archived_at": _iso(org.archived_at),
    }
    if db is not None:
        sub = _subscription(db, org.id)
        out["subscription"] = None if not sub else {
            "plan_code": sub.plan_code, "status": sub.status, "payment_status": sub.payment_status,
            "started_at": _iso(sub.started_at), "ends_at": _iso(sub.ends_at),
            "entitlements": sub.entitlements,
        }
        out["entitlements"] = _entitlements(db, org.id)
        out["usage"] = _org_usage(db, org.id)
    return out


def _farm_dict(f: Farm, zone_count: Optional[int] = None) -> dict:
    out = {
        "id": f.id, "org_id": f.org_id, "name": f.name, "location": f.location, "crop": f.crop,
        "district": f.district, "address": f.address, "latitude": f.latitude, "longitude": f.longitude,
        "timezone": f.timezone, "status": f.status, "created_at": _iso(f.created_at), "updated_at": _iso(f.updated_at),
    }
    if zone_count is not None:
        out["zone_count"] = zone_count
    return out


def _zone_dict(z: Zone, farm: Optional[Farm] = None) -> dict:
    return {
        "id": z.id, "org_id": z.org_id, "farm_id": z.farm_id, "name": z.name,
        "area_ha": z.area_ha, "soil_type": z.soil_type, "status": z.status,
        "farm": farm.name if farm else None, "crop": farm.crop if farm else None,
        "location": farm.location if farm else None, "created_at": _iso(z.created_at),
    }


def _member_dict(m: Membership, user: Optional[User], farm_ids: list[int]) -> dict:
    return {
        "id": m.id, "org_id": m.org_id, "user_id": m.user_id,
        "email": user.email if user else None, "name": user.name if user else None,
        "user_status": user.status if user else None, "mfa_enabled": bool(user.mfa_enabled) if user else False,
        "role": m.role, "role_label": ROLE_LABELS.get(m.role, m.role), "status": m.status,
        "joined_at": _iso(m.joined_at), "created_at": _iso(m.created_at), "farm_ids": sorted(farm_ids),
    }


def _active_membership(db: Session, org_id: int, user_id: int) -> Optional[Membership]:
    return db.scalar(select(Membership).where(
        Membership.org_id == org_id, Membership.user_id == user_id, Membership.status == "active"))


def _farms_for_membership(db: Session, m: Membership) -> list[int]:
    rows = db.scalars(select(FarmAssignment.farm_id).where(
        FarmAssignment.membership_id == m.id,
        (FarmAssignment.ends_at.is_(None)) | (FarmAssignment.ends_at >= datetime.now(timezone.utc))))
    return list(rows)


def _ensure_zone(db: Session, actor: Actor, zone_id: int) -> tuple[Zone, Farm]:
    z = db.get(Zone, zone_id)
    if not z or z.org_id != actor.org_id or z.status == "archived":
        raise HTTPException(404, "Zone not found")
    f = db.get(Farm, z.farm_id)
    if not f or f.org_id != actor.org_id:
        raise HTTPException(404, "Zone not found")
    ensure_farm_access(actor, f.id)
    return z, f


def _ensure_farm(db: Session, actor: Actor, farm_id: int) -> Farm:
    f = db.get(Farm, farm_id)
    if not f or f.org_id != actor.org_id or f.status == "archived":
        raise HTTPException(404, "Farm not found")
    ensure_farm_access(actor, f.id)
    return f


def _serialize_audit(a: AuditLog) -> dict:
    return {
        "id": a.id, "org_id": a.org_id, "actor_user_id": a.actor_user_id, "actor_type": a.actor_type,
        "action": a.action, "resource_type": a.resource_type, "resource_id": a.resource_id,
        "metadata": a.metadata_json or {}, "created_at": _iso(a.created_at),
    }


# ---------------------------------------------------------------------------
# Current organisation, farms, zones
# ---------------------------------------------------------------------------
@router.get("/orgs/current")
def current_org(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    return _org_dict(actor.org, db)


class OrgPatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=160)
    timezone: Optional[str] = Field(default=None, max_length=64)
    country: Optional[str] = Field(default=None, max_length=2)


@router.patch("/orgs/current")
def update_org(body: OrgPatch, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "org.manage")
    if actor.org.type == "platform":
        raise HTTPException(403, "Use platform customer administration for the platform organisation")
    changes = {}
    if body.name is not None:
        actor.org.name = body.name.strip()
        changes["name"] = actor.org.name
    if body.timezone is not None:
        actor.org.timezone = body.timezone.strip()
        changes["timezone"] = actor.org.timezone
    if body.country is not None:
        actor.org.country = body.country.upper()
        changes["country"] = actor.org.country
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="org.updated",
          resource_type="organization", resource_id=str(actor.org_id), metadata=changes, request=request)
    db.commit()
    return _org_dict(actor.org, db)


@router.get("/farms")
def list_farms(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    rows = db.scalars(select(Farm).where(Farm.org_id == actor.org_id, Farm.status != "archived").order_by(Farm.name)).all()
    counts = dict(db.execute(
        select(Zone.farm_id, func.count(Zone.id)).where(Zone.org_id == actor.org_id, Zone.status != "archived").group_by(Zone.farm_id)
    ).all())
    return [_farm_dict(f, counts.get(f.id, 0)) for f in rows if can_access_farm(actor, f.id)]


class FarmIn(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    location: Optional[str] = Field(default=None, max_length=255)
    crop: Optional[str] = Field(default=None, max_length=120)
    district: Optional[str] = Field(default=None, max_length=120)
    address: Optional[str] = Field(default=None, max_length=500)
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)
    timezone: str = Field(default="Asia/Colombo", max_length=64)


@router.post("/farms", status_code=201)
def create_farm(body: FarmIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "farms.manage")
    if actor.org.type != "customer":
        raise HTTPException(403, "Customer organisation required")
    _check_entitlement(db, actor.org_id, "max_farms")
    farm = Farm(org_id=actor.org_id, name=body.name.strip(), location=body.location, crop=body.crop,
                district=body.district, address=body.address, latitude=body.latitude, longitude=body.longitude,
                timezone=body.timezone)
    db.add(farm)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="farm.created",
          resource_type="farm", resource_id=str(farm.id), metadata={"name": farm.name}, request=request)
    db.commit()
    return _farm_dict(farm, 0)


@router.get("/farms/{farm_id}")
def get_farm(farm_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    farm = _ensure_farm(db, actor, farm_id)
    zones = db.scalars(select(Zone).where(Zone.farm_id == farm.id, Zone.status != "archived").order_by(Zone.name)).all()
    out = _farm_dict(farm, len(zones))
    out["zones"] = [_zone_dict(z, farm) for z in zones]
    return out


@router.patch("/farms/{farm_id}")
def update_farm(farm_id: int, body: FarmIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "farms.manage")
    farm = _ensure_farm(db, actor, farm_id)
    before = _farm_dict(farm)
    farm.name = body.name.strip()
    farm.location = body.location
    farm.crop = body.crop
    farm.district = body.district
    farm.address = body.address
    farm.latitude = body.latitude
    farm.longitude = body.longitude
    farm.timezone = body.timezone
    farm.updated_at = datetime.now(timezone.utc)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="farm.updated",
          resource_type="farm", resource_id=str(farm.id), metadata={"before": before, "after": _farm_dict(farm)}, request=request)
    db.commit()
    return _farm_dict(farm)


@router.delete("/farms/{farm_id}")
def archive_farm(farm_id: int, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "farms.manage")
    if actor.role not in ("owner", "admin"):
        raise HTTPException(403, "Only owners or administrators can archive farms")
    farm = _ensure_farm(db, actor, farm_id)
    farm.status = "archived"
    farm.updated_at = datetime.now(timezone.utc)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="farm.archived",
          resource_type="farm", resource_id=str(farm.id), request=request)
    db.commit()
    return {"ok": True, "status": farm.status}


@router.get("/farms/{farm_id}/zones")
def list_farm_zones(farm_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    farm = _ensure_farm(db, actor, farm_id)
    zones = db.scalars(select(Zone).where(Zone.farm_id == farm.id, Zone.status != "archived").order_by(Zone.name)).all()
    return [_zone_dict(z, farm) for z in zones]


class ZoneIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    area_ha: Optional[float] = Field(default=None, ge=0, le=100000)
    soil_type: Optional[str] = Field(default=None, max_length=120)


@router.post("/farms/{farm_id}/zones", status_code=201)
def create_zone(farm_id: int, body: ZoneIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "zones.manage")
    farm = _ensure_farm(db, actor, farm_id)
    _check_entitlement(db, actor.org_id, "max_zones")
    zone = Zone(org_id=actor.org_id, farm_id=farm.id, name=body.name.strip(), area_ha=body.area_ha, soil_type=body.soil_type)
    db.add(zone)
    db.flush()
    db.add(ZoneProfile(org_id=actor.org_id, zone_id=zone.id, soil_thresholds={"high_below": 25, "medium_below": 35, "wilting": 20},
                       irrigation_rules={"advisory_only": True}, model_profile="default-v1", version=1))
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="zone.created",
          resource_type="zone", resource_id=str(zone.id), metadata={"farm_id": farm.id, "name": zone.name}, request=request)
    db.commit()
    return _zone_dict(zone, farm)


@router.get("/zones/{zone_id}")
def get_zone(zone_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    zone, farm = _ensure_zone(db, actor, zone_id)
    out = _zone_dict(zone, farm)
    profile = db.scalar(select(ZoneProfile).where(ZoneProfile.zone_id == zone.id).order_by(desc(ZoneProfile.version)).limit(1))
    out["profile"] = None if not profile else {
        "id": profile.id, "version": profile.version, "soil_thresholds": profile.soil_thresholds,
        "irrigation_rules": profile.irrigation_rules, "sensor_calibration": profile.sensor_calibration,
        "model_profile": profile.model_profile, "advisory_only": True,
    }
    return out


@router.patch("/zones/{zone_id}")
def update_zone(zone_id: int, body: ZoneIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "zones.manage")
    zone, farm = _ensure_zone(db, actor, zone_id)
    before = _zone_dict(zone)
    zone.name = body.name.strip()
    zone.area_ha = body.area_ha
    zone.soil_type = body.soil_type
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="zone.updated",
          resource_type="zone", resource_id=str(zone.id), metadata={"before": before, "after": _zone_dict(zone)}, request=request)
    db.commit()
    return _zone_dict(zone, farm)


@router.delete("/zones/{zone_id}")
def archive_zone(zone_id: int, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "zones.manage")
    zone, _ = _ensure_zone(db, actor, zone_id)
    active = db.scalar(select(func.count(DeviceAssignment.id)).where(
        DeviceAssignment.zone_id == zone.id, DeviceAssignment.removed_at.is_(None)))
    if active:
        raise HTTPException(409, "Unassign active devices before archiving this zone")
    zone.status = "archived"
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="zone.archived",
          resource_type="zone", resource_id=str(zone.id), request=request)
    db.commit()
    return {"ok": True, "status": zone.status}


# ---------------------------------------------------------------------------
# Members, invitations, farm assignments
# ---------------------------------------------------------------------------
@router.get("/members")
def list_members(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "members.manage")
    rows = db.scalars(select(Membership).where(Membership.org_id == actor.org_id).order_by(Membership.id)).all()
    out = []
    for m in rows:
        user = db.get(User, m.user_id)
        out.append(_member_dict(m, user, _farms_for_membership(db, m)))
    return out


class InvitationIn(BaseModel):
    email: EmailStr
    role: str
    farm_ids: list[int] = Field(default_factory=list)
    expires_hours: int = Field(default=72, ge=1, le=168)


@router.post("/invitations", status_code=201)
def create_invitation(body: InvitationIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "members.manage")
    if actor.org.type != "customer":
        raise HTTPException(403, "Customer organisation required")
    if actor.org.status == "closing":
        raise HTTPException(409, "Organisation is closing; new invitations are disabled")
    if body.role not in CUSTOMER_ROLES:
        raise HTTPException(400, "Invalid customer role")
    if body.role in ("owner", "admin") and actor.role not in ("owner", "admin"):
        raise HTTPException(403, "Only owner/admin can invite privileged roles")
    if body.role == "owner" and actor.role != "owner":
        raise HTTPException(403, "Only an owner can invite another owner")
    _check_entitlement(db, actor.org_id, "max_members")
    farm_ids: list[int] = []
    for fid in set(body.farm_ids):
        f = db.get(Farm, fid)
        if not f or f.org_id != actor.org_id or f.status == "archived":
            raise HTTPException(400, "Farm not found in this organisation")
        farm_ids.append(fid)
    email = body.email.lower().strip()
    existing_user = db.scalar(select(User).where(User.email == email))
    if existing_user and _active_membership(db, actor.org_id, existing_user.id):
        raise HTTPException(409, "User is already a member of this organisation")
    raw = secrets.token_urlsafe(32)
    inv = Invitation(org_id=actor.org_id, email=email, role=body.role, farm_ids=farm_ids,
                     token_hash=hash_token(raw), expires_at=datetime.now(timezone.utc) + timedelta(hours=body.expires_hours),
                     created_by=actor.user.id)
    db.add(inv)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="invitation.created",
          resource_type="invitation", resource_id=str(inv.id), metadata={"email": email, "role": body.role, "farm_ids": farm_ids}, request=request)
    db.commit()
    return {
        "id": inv.id, "email": inv.email, "role": inv.role, "farm_ids": farm_ids,
        "expires_at": _iso(inv.expires_at), "accepted_at": None,
        "invite_token": raw, "note": "Single-use token shown once; deliver it through a secure channel.",
    }


@router.get("/invitations")
def list_invitations(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "members.manage")
    rows = db.scalars(select(Invitation).where(Invitation.org_id == actor.org_id).order_by(desc(Invitation.id)).limit(100)).all()
    return [{"id": i.id, "email": i.email, "role": i.role, "farm_ids": i.farm_ids,
             "expires_at": _iso(i.expires_at), "accepted_at": _iso(i.accepted_at), "created_at": _iso(i.created_at)} for i in rows]


@router.delete("/invitations/{invitation_id}")
def cancel_invitation(invitation_id: int, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "members.manage")
    inv = db.get(Invitation, invitation_id)
    if not inv or inv.org_id != actor.org_id:
        raise HTTPException(404, "Invitation not found")
    if inv.accepted_at:
        raise HTTPException(409, "Invitation already accepted")
    inv.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="invitation.cancelled",
          resource_type="invitation", resource_id=str(inv.id), request=request)
    db.commit()
    return {"ok": True}


class MemberPatch(BaseModel):
    role: Optional[str] = None
    status: Optional[str] = None
    farm_ids: Optional[list[int]] = None


def _ensure_owner_remains(db: Session, org_id: int, exclude_membership_id: int) -> None:
    owners = db.scalar(select(func.count(Membership.id)).where(
        Membership.org_id == org_id, Membership.role == "owner", Membership.status == "active",
        Membership.id != exclude_membership_id))
    if not owners:
        raise HTTPException(409, "Organisation must retain at least one active owner")


@router.patch("/members/{membership_id}")
def update_member(membership_id: int, body: MemberPatch, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "members.manage")
    m = db.get(Membership, membership_id)
    if not m or m.org_id != actor.org_id:
        raise HTTPException(404, "Member not found")
    if actor.org.type != "customer":
        raise HTTPException(403, "Customer organisation required")
    if m.role == "owner" and actor.role != "owner":
        raise HTTPException(403, "Only an owner can modify an owner")
    if body.role is not None:
        if body.role not in CUSTOMER_ROLES:
            raise HTTPException(400, "Invalid customer role")
        if body.role == "owner" and actor.role != "owner":
            raise HTTPException(403, "Only an owner can grant owner role")
        if m.user_id == actor.user.id and body.role != m.role:
            raise HTTPException(409, "You cannot change your own role")
        if m.role == "owner" and body.role != "owner":
            _ensure_owner_remains(db, actor.org_id, m.id)
        m.role = body.role
        u = db.get(User, m.user_id)
        if u:
            u.role = legacy_role_for_membership(m.role)
            u.token_version += 1
    if body.status is not None:
        if body.status not in ("active", "suspended", "revoked"):
            raise HTTPException(400, "Invalid status")
        if m.user_id == actor.user.id and body.status != "active":
            raise HTTPException(409, "You cannot suspend or revoke yourself")
        if m.role == "owner" and body.status != "active":
            _ensure_owner_remains(db, actor.org_id, m.id)
        m.status = body.status
        if body.status != "active":
            revoke_all_sessions(db, m.user_id)
            push.revoke_push_access(db, org_id=actor.org_id, user_id=m.user_id,
                                    reason=f"membership_{body.status}")
        audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="member.status_changed",
              resource_type="membership", resource_id=str(m.id), metadata={"status": body.status}, request=request)
    if body.farm_ids is not None:
        valid: set[int] = set()
        for fid in set(body.farm_ids):
            f = db.get(Farm, fid)
            if not f or f.org_id != actor.org_id:
                raise HTTPException(400, "Farm not found in this organisation")
            valid.add(fid)
        current = db.scalars(select(FarmAssignment).where(FarmAssignment.membership_id == m.id)).all()
        current_ids = {a.farm_id for a in current}
        for a in current:
            if a.farm_id not in valid:
                db.delete(a)
        for fid in valid - current_ids:
            db.add(FarmAssignment(org_id=actor.org_id, membership_id=m.id, farm_id=fid))
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="member.updated",
          resource_type="membership", resource_id=str(m.id),
          metadata={k: v for k, v in body.model_dump().items() if v is not None}, request=request)
    db.commit()
    return _member_dict(m, db.get(User, m.user_id), _farms_for_membership(db, m))


@router.post("/members/{membership_id}/revoke")
def revoke_member(membership_id: int, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "members.manage")
    m = db.get(Membership, membership_id)
    if not m or m.org_id != actor.org_id:
        raise HTTPException(404, "Member not found")
    if m.user_id == actor.user.id:
        raise HTTPException(409, "You cannot remove yourself")
    if m.role == "owner":
        if actor.role != "owner":
            raise HTTPException(403, "Only an owner can remove an owner")
        _ensure_owner_remains(db, actor.org_id, m.id)
    m.status = "revoked"
    revoke_all_sessions(db, m.user_id)
    push.revoke_push_access(db, org_id=actor.org_id, user_id=m.user_id, reason="membership_revoked")
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="member.revoked",
          resource_type="membership", resource_id=str(m.id), request=request)
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Legacy compatibility administration
# ---------------------------------------------------------------------------
class LegacyUserIn(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=10, max_length=200)
    role: str = "farmer"
    farm_id: Optional[int] = None


@router.get("/admin/users")
def legacy_list_users(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "members.manage")
    if actor.org.type != "customer":
        raise HTTPException(403, "Customer organisation required")
    members = db.scalars(select(Membership).where(Membership.org_id == actor.org_id, Membership.status != "revoked")).all()
    out = []
    for m in members:
        u = db.get(User, m.user_id)
        if not u:
            continue
        out.append({"id": u.id, "email": u.email, "name": u.name, "role": u.role, "farm_id": u.farm_id,
                    "membership_id": m.id, "membership_role": m.role, "status": m.status})
    return out


@router.post("/admin/users")
def legacy_create_user(body: LegacyUserIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "members.manage")
    if actor.org.type != "customer":
        raise HTTPException(403, "Customer organisation required")
    if body.role not in ("farmer", "officer", "admin"):
        raise HTTPException(400, "Invalid role")
    if body.farm_id is not None:
        farm = db.get(Farm, body.farm_id)
        if not farm or farm.org_id != actor.org_id:
            raise HTTPException(400, "Farm not found")
    email = body.email.lower().strip()
    role_map = {"farmer": "field_employee", "officer": "farm_manager", "admin": "admin"}
    new_role = role_map[body.role]
    if new_role == "admin" and actor.role not in ("owner", "admin"):
        raise HTTPException(403, "Insufficient role")
    _check_entitlement(db, actor.org_id, "max_members")
    # Identity rows are global; creation requires a narrow platform-scoped transaction
    # step and then returns to the actor's tenant context for membership/audit writes.
    prior = get_context(db)
    set_context(db, platform=True)
    try:
        if db.scalar(select(User).where(User.email == email)):
            raise HTTPException(409, "Account could not be created")
        u = User(email=email, name=body.name.strip(), role=body.role, farm_id=body.farm_id,
                 password_hash=hash_password(body.password), status="active")
        db.add(u)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Account could not be created")
    finally:
        restore_context(db, prior)
    m = Membership(org_id=actor.org_id, user_id=u.id, role=new_role, status="active", invited_by=actor.user.id,
                   joined_at=datetime.now(timezone.utc))
    db.add(m)
    db.flush()
    if body.farm_id is not None and new_role not in ("owner", "admin"):
        db.add(FarmAssignment(org_id=actor.org_id, membership_id=m.id, farm_id=body.farm_id))
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="member.created",
          resource_type="membership", resource_id=str(m.id), metadata={"email": u.email, "role": new_role}, request=request)
    db.commit()
    return {"id": u.id, "email": u.email, "name": u.name, "role": u.role, "farm_id": u.farm_id,
            "membership_id": m.id, "membership_role": m.role}


# ---------------------------------------------------------------------------
# Platform customer directory and lifecycle
# ---------------------------------------------------------------------------
class CustomerIn(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    slug: Optional[str] = Field(default=None, max_length=60)
    timezone: str = "Asia/Colombo"
    country: Optional[str] = Field(default=None, max_length=2)
    plan_code: str = "pilot"
    owner_email: Optional[EmailStr] = None
    owner_name: Optional[str] = Field(default=None, max_length=120)


@router.get("/platform/customers")
def platform_customers(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    _require(actor, "orgs.manage", "platform.support", "platform.audit.view", "tickets.manage")
    orgs = db.scalars(select(Organization).where(Organization.type == "customer").order_by(Organization.id)).all()
    out = []
    for o in orgs:
        out.append(_org_dict(o, db))
    return out


@router.post("/platform/customers", status_code=201)
def platform_create_customer(body: CustomerIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    _require(actor, "orgs.manage")
    slug = _slugify(body.slug or body.name)
    if db.scalar(select(Organization).where(Organization.slug == slug)):
        raise HTTPException(409, "Organisation slug already exists")
    org = Organization(name=body.name.strip(), slug=slug, type="customer", status="onboarding",
                       timezone=body.timezone, country=body.country.upper() if body.country else None,
                       assistant_enabled=False, settings={"onboarding": {"created": True, "checklist": ["Create first farm", "Provision device", "Invite team"]}})
    db.add(org)
    db.flush()
    ent = dict(DEFAULT_ENTITLEMENTS)
    ent["assistant_enabled"] = False
    db.add(Subscription(org_id=org.id, plan_code=body.plan_code, status="trial", entitlements=ent))
    invite_token = None
    if body.owner_email:
        raw = secrets.token_urlsafe(32)
        invite_token = raw
        db.add(Invitation(org_id=org.id, email=body.owner_email.lower().strip(), role="owner", farm_ids=[],
                          token_hash=hash_token(raw), expires_at=datetime.now(timezone.utc) + timedelta(hours=72),
                          created_by=actor.user.id))
    audit(db, org_id=org.id, actor_user_id=actor.user.id, action="customer.created",
          resource_type="organization", resource_id=str(org.id), metadata={"name": org.name, "slug": slug}, request=request)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="platform.customer_created",
          resource_type="organization", resource_id=str(org.id), metadata={"name": org.name}, request=request)
    db.commit()
    out = _org_dict(org, db)
    if invite_token:
        out["owner_invite_token"] = invite_token
    return out


@router.get("/platform/customers/{org_id}")
def platform_customer_detail(org_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    _require(actor, "orgs.manage", "platform.support", "platform.audit.view", "tickets.manage")
    org = db.get(Organization, org_id)
    if not org or org.type != "customer":
        raise HTTPException(404, "Customer not found")
    out = _org_dict(org, db)
    members = db.scalars(select(Membership).where(Membership.org_id == org.id, Membership.status == "active")).all()
    out["member_count"] = len(members)
    out["open_alerts"] = db.scalar(select(func.count(Alert.id)).where(Alert.org_id == org.id, Alert.status != "resolved")) or 0
    out["device_count"] = db.scalar(select(func.count(Device.id)).where(Device.org_id == org.id)) or 0
    out["active_grants"] = db.scalar(select(func.count(ServiceGrant.id)).where(
        ServiceGrant.org_id == org.id, ServiceGrant.status == "active")) or 0
    return out


@router.get("/platform/staff")
def platform_staff_directory(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    """Minimal platform staff directory for work order, ticket and grant assignment."""
    _require_platform_actor(actor)
    _require(actor, "orgs.manage", "tickets.manage", "workorders.manage", "platform.support")
    rows = db.scalars(select(Membership).where(
        Membership.org_id == actor.org_id, Membership.status == "active",
        Membership.role.in_(tuple(PLATFORM_ROLES))).order_by(Membership.id)).all()
    out = []
    for m in rows:
        u = db.get(User, m.user_id)
        if u and u.status == "active":
            out.append({"user_id": u.id, "email": u.email, "name": u.name, "role": m.role,
                        "role_label": ROLE_LABELS.get(m.role, m.role)})
    return out


@router.get("/platform/customers/{org_id}/farms")
def platform_customer_farm_directory(org_id: int, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    """Farm metadata only (no telemetry) for work order scheduling, grants and onboarding."""
    _require_platform_actor(actor)
    _require(actor, "orgs.manage", "workorders.manage", "platform.support")
    org = db.get(Organization, org_id)
    if not org or org.type != "customer":
        raise HTTPException(404, "Customer not found")
    farms = db.scalars(select(Farm).where(Farm.org_id == org.id, Farm.status != "archived").order_by(Farm.name)).all()
    out = []
    for f in farms:
        count = db.scalar(select(func.count(Zone.id)).where(Zone.farm_id == f.id, Zone.status != "archived")) or 0
        out.append({"id": f.id, "name": f.name, "location": f.location, "status": f.status, "zone_count": count})
    return out


class CustomerStatusIn(BaseModel):
    status: str
    reason: Optional[str] = Field(default=None, max_length=500)


@router.post("/platform/customers/{org_id}/status")
def platform_customer_status(org_id: int, body: CustomerStatusIn, request: Request,
                             actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    _require(actor, "orgs.manage")
    if body.status not in ("active", "suspended", "closing", "closed", "onboarding"):
        raise HTTPException(400, "Invalid organisation status")
    org = db.get(Organization, org_id)
    if not org or org.type != "customer":
        raise HTTPException(404, "Customer not found")
    previous = org.status
    org.status = body.status
    if body.status in ("suspended", "closing", "closed"):
        members = db.scalars(select(Membership).where(Membership.org_id == org.id)).all()
        for m in members:
            revoke_all_sessions(db, m.user_id, bump_token_version=True)
        # Time-bound platform service grants cannot outlive org suspension/closure.
        now = datetime.now(timezone.utc)
        for g in db.scalars(select(ServiceGrant).where(
                ServiceGrant.org_id == org.id, ServiceGrant.status == "active")).all():
            g.status = "revoked"
            g.revoked_at = now
            g.revoked_by = actor.user.id
        # Suspension/closure also stops push delivery to member devices immediately.
        push.revoke_push_access(db, org_id=org.id, reason=f"organization_{body.status}")
        settings_json = dict(org.settings or {})
        settings_json["status_reason"] = body.reason
        settings_json["status_changed_at"] = datetime.now(timezone.utc).isoformat()
        if body.status == "suspended":
            settings_json["ingestion_grace_until"] = (datetime.now(timezone.utc) + timedelta(days=14)).isoformat()
        org.settings = settings_json
    if body.status == "active":
        settings_clean = dict(org.settings or {})
        settings_clean.pop("status_reason", None)
        for key in ("closure_requested_at", "closure_effective_at", "closure_reason",
                    "closure_requested_by"):
            settings_clean.pop(key, None)
        org.settings = settings_clean
    audit(db, org_id=org.id, actor_user_id=actor.user.id, action="customer.status_changed",
          resource_type="organization", resource_id=str(org.id),
          metadata={"from": previous, "to": body.status, "reason": body.reason}, request=request)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="platform.customer_status_changed",
          resource_type="organization", resource_id=str(org.id), metadata={"from": previous, "to": body.status}, request=request)
    db.commit()
    return _org_dict(org, db)


class PlanIn(BaseModel):
    plan_code: str = Field(min_length=1, max_length=60)
    status: str = "active"
    payment_status: str = "not_invoiced"
    entitlements: Optional[dict] = None
    ends_at: Optional[datetime] = None


@router.post("/platform/customers/{org_id}/plan")
def platform_assign_plan(org_id: int, body: PlanIn, request: Request,
                         actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    _require(actor, "subscriptions.manage", "orgs.manage")
    org = db.get(Organization, org_id)
    if not org or org.type != "customer":
        raise HTTPException(404, "Customer not found")
    if body.status not in ("trial", "active", "past_due", "suspended", "cancelled"):
        raise HTTPException(400, "Invalid subscription status")
    sub = _subscription(db, org_id)
    ent = dict(DEFAULT_ENTITLEMENTS)
    if body.entitlements:
        for k in DEFAULT_ENTITLEMENTS:
            if k in body.entitlements:
                ent[k] = body.entitlements[k]
        ent["assistant_enabled"] = bool(ent.get("assistant_enabled", org.assistant_enabled))
        if not ent["assistant_enabled"]:
            org.assistant_enabled = False
    else:
        ent["assistant_enabled"] = org.assistant_enabled
    if sub:
        sub.plan_code = body.plan_code
        sub.status = body.status
        sub.payment_status = body.payment_status
        sub.entitlements = ent
        sub.ends_at = body.ends_at
    else:
        sub = Subscription(org_id=org_id, plan_code=body.plan_code, status=body.status,
                           payment_status=body.payment_status, entitlements=ent, ends_at=body.ends_at)
        db.add(sub)
    audit(db, org_id=org.id, actor_user_id=actor.user.id, action="subscription.updated",
          resource_type="subscription", resource_id=str(sub.id), metadata={"plan_code": body.plan_code, "status": body.status},
          request=request)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="platform.plan_assigned",
          resource_type="organization", resource_id=str(org.id), metadata={"plan_code": body.plan_code}, request=request)
    db.commit()
    return _org_dict(org, db)


class AssistantToggleIn(BaseModel):
    enabled: bool
    reason: str = Field(min_length=3, max_length=500)


@router.post("/platform/customers/{org_id}/assistant")
def platform_toggle_assistant(org_id: int, body: AssistantToggleIn, request: Request,
                              actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    """Owner-approved enablement gate (D4/D29). Default remains disabled for new tenants."""
    _require_platform_actor(actor)
    _require(actor, "assistant.enable", "orgs.manage")
    org = db.get(Organization, org_id)
    if not org or org.type != "customer":
        raise HTTPException(404, "Customer not found")
    org.assistant_enabled = body.enabled
    sub = _subscription(db, org_id)
    if sub:
        ent = dict(sub.entitlements or {})
        ent["assistant_enabled"] = body.enabled
        sub.entitlements = ent
    settings_json = dict(org.settings or {})
    settings_json["assistant_gate"] = {
        "enabled": body.enabled, "reason": body.reason, "by": actor.user.id,
        "at": datetime.now(timezone.utc).isoformat(),
    }
    org.settings = settings_json
    audit(db, org_id=org.id, actor_user_id=actor.user.id, action="assistant.entitlement_changed",
          resource_type="organization", resource_id=str(org.id), metadata={"enabled": body.enabled, "reason": body.reason}, request=request)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="platform.assistant_gate_changed",
          resource_type="organization", resource_id=str(org.id), metadata={"enabled": body.enabled}, request=request)
    db.commit()
    return _org_dict(org, db)


@router.get("/platform/fleet-health")
def platform_fleet_health(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    _require(actor, "platform.audit.view", "orgs.manage", "platform.support", "tickets.manage", "workorders.manage")
    now = datetime.now(timezone.utc)
    since = now - timedelta(hours=24)
    orgs = db.scalars(select(Organization).where(Organization.type == "customer")).all()
    devices = db.scalars(select(Device).where(Device.org_id.is_not(None))).all()
    active_devices = sum(1 for d in devices if d.status == "active")
    seen_24h = sum(1 for d in devices if d.last_seen_at and d.last_seen_at >= since)
    # Device health metadata only: no per-tenant telemetry values are returned by this endpoint.
    return {
        "generated_at": now.isoformat(),
        "customers_total": len(orgs),
        "customers_active": sum(1 for o in orgs if o.status == "active"),
        "customers_suspended": sum(1 for o in orgs if o.status == "suspended"),
        "devices_total": len(devices),
        "devices_active": active_devices,
        "devices_seen_24h": seen_24h,
        "devices_offline_est": max(0, active_devices - seen_24h),
        "open_alerts_total": db.scalar(select(func.count(Alert.id)).where(Alert.status != "resolved")) or 0,
        "open_work_orders": db.scalar(select(func.count(WorkOrder.id)).where(WorkOrder.status.in_(("open", "scheduled", "in_progress")))) or 0,
        "open_tickets": db.scalar(select(func.count(SupportTicket.id)).where(SupportTicket.status.in_(("open", "in_progress", "waiting_customer")))) or 0,
        "customers": [{"id": o.id, "name": o.name, "slug": o.slug, "status": o.status,
                       "assistant_enabled": o.assistant_enabled} for o in orgs],
        "note": "Fleet metadata only. Customer telemetry requires an audited service grant.",
    }


@router.get("/platform/dead-letters")
def platform_dead_letters(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    _require(actor, "platform.devices", "platform.audit.view", "orgs.manage")
    from .models import TelemetryDeadLetter
    rows = db.scalars(select(TelemetryDeadLetter).order_by(desc(TelemetryDeadLetter.id)).limit(100)).all()
    return [{"id": r.id, "org_id": r.org_id, "device_uid": r.device_uid, "topic": r.topic,
             "error": r.error, "payload_excerpt": str(r.payload)[:300] if r.payload else None,
             "received_at": _iso(r.received_at), "replayed_at": _iso(r.replayed_at)} for r in rows]


class DeadLetterReplayIn(BaseModel):
    reason: str = Field(min_length=5, max_length=500)


@router.post("/platform/dead-letters/{dead_letter_id}/replay")
def platform_replay_dead_letter(dead_letter_id: int, body: DeadLetterReplayIn, request: Request,
                                actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    """Controlled operator replay: tenant-owned entries only, re-validated end to end, audited.

    Tenant-less (unknown device/topic/malformed) entries cannot be replayed automatically.
    """
    _require_platform_actor(actor)
    _require(actor, "platform.devices", "orgs.manage")
    from .models import TelemetryDeadLetter
    from .telemetry import ingest_payload
    dl = db.get(TelemetryDeadLetter, dead_letter_id)
    if not dl:
        raise HTTPException(404, "Dead letter not found")
    if dl.replayed_at:
        raise HTTPException(409, "Dead letter has already been replayed")
    if dl.org_id is None:
        raise HTTPException(409, "Unknown-device or tenant-less dead letters cannot be replayed automatically")
    if not isinstance(dl.payload, dict):
        raise HTTPException(409, "Dead letter payload is not a JSON object")
    result = ingest_payload(dl.topic, dl.payload)
    accepted = bool(result.get("ok"))
    if accepted:
        dl.replayed_at = datetime.now(timezone.utc)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="dead_letter.replayed",
          resource_type="telemetry_dead_letter", resource_id=str(dl.id),
          metadata={"reason": body.reason, "device_uid": dl.device_uid, "topic": dl.topic,
                    "original_error": (dl.error or "")[:160], "accepted": accepted,
                    "outcome": str(result.get("error") or result.get("reading_id") or "ok")[:120]},
          request=request)
    db.commit()
    if not accepted:
        raise HTTPException(422, f"Replay was re-validated and rejected: {result.get('error', 'invalid telemetry')}")
    return {"ok": True, "replayed": True, "dead_letter_id": dl.id, "result": result}


# ---------------------------------------------------------------------------
# Service grants (audited, time-bound cross-tenant access)
# ---------------------------------------------------------------------------
class GrantIn(BaseModel):
    org_id: int
    user_id: Optional[int] = None
    farm_id: Optional[int] = None
    scope: str = "read"
    reason: str = Field(min_length=5, max_length=500)
    hours: int = Field(default=2, ge=1, le=168)


@router.get("/service-grants")
def list_grants(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    q = select(ServiceGrant).order_by(desc(ServiceGrant.id)).limit(100)
    if not _is_platform_actor(actor):
        _require(actor, "grants.manage", "org.manage")
        q = q.where(ServiceGrant.org_id == actor.org_id)
    else:
        _require(actor, "platform.support", "workorders.manage", "orgs.manage")
    rows = db.scalars(q).all()
    out = []
    for g in rows:
        u = db.get(User, g.user_id)
        out.append({"id": g.id, "org_id": g.org_id, "user_id": g.user_id, "user_email": u.email if u else None,
                    "farm_id": g.farm_id, "scope": g.scope, "reason": g.reason, "status": g.status,
                    "starts_at": _iso(g.starts_at), "ends_at": _iso(g.ends_at), "revoked_at": _iso(g.revoked_at),
                    "approved_by": g.approved_by, "created_by": g.created_by, "work_order_id": g.work_order_id,
                    "active": g.status == "active" and g.ends_at >= datetime.now(timezone.utc) and g.revoked_at is None})
    return out


@router.post("/service-grants", status_code=201)
def create_grant(body: GrantIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    # Only platform owners/admins may issue cross-tenant service grants.
    _require(actor, "orgs.manage")
    if actor.role not in ("platform_owner", "platform_admin"):
        raise HTTPException(403, "Only platform owners/admins can issue service grants")
    if body.scope not in ("read", "write", "support", "work_order"):
        raise HTTPException(400, "Invalid grant scope")
    org = db.get(Organization, body.org_id)
    if not org or org.type != "customer":
        raise HTTPException(404, "Customer organisation not found")
    user_id = body.user_id or actor.user.id
    target_user = db.get(User, user_id)
    if not target_user or target_user.status != "active":
        raise HTTPException(400, "Grantee user not found or inactive")
    if user_id != actor.user.id:
        # Grantee must be a platform staff member
        tm = db.scalar(select(Membership).where(Membership.user_id == user_id, Membership.org_id == actor.org_id,
                                                Membership.status == "active"))
        if not tm or tm.role not in PLATFORM_ROLES:
            raise HTTPException(400, "Grantee must be active platform staff")
    if body.farm_id is not None:
        farm = db.get(Farm, body.farm_id)
        if not farm or farm.org_id != org.id:
            raise HTTPException(400, "Farm does not belong to the target organisation")
    now = datetime.now(timezone.utc)
    grant = ServiceGrant(org_id=org.id, user_id=user_id, farm_id=body.farm_id, scope=body.scope, reason=body.reason,
                         starts_at=now, ends_at=now + timedelta(hours=body.hours),
                         approved_by=actor.user.id, created_by=actor.user.id, status="active")
    db.add(grant)
    db.flush()
    audit(db, org_id=org.id, actor_user_id=actor.user.id, action="service_grant.created",
          resource_type="service_grant", resource_id=str(grant.id),
          metadata={"user_id": user_id, "scope": body.scope, "farm_id": body.farm_id, "reason": body.reason, "hours": body.hours},
          request=request)
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="platform.service_grant_created",
          resource_type="service_grant", resource_id=str(grant.id), metadata={"customer_org_id": org.id}, request=request)
    db.commit()
    return {"id": grant.id, "org_id": grant.org_id, "user_id": grant.user_id, "farm_id": grant.farm_id,
            "scope": grant.scope, "status": grant.status, "starts_at": _iso(grant.starts_at), "ends_at": _iso(grant.ends_at)}


@router.post("/service-grants/{grant_id}/revoke")
def revoke_grant(grant_id: int, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    _require(actor, "orgs.manage")
    if actor.role not in ("platform_owner", "platform_admin"):
        raise HTTPException(403, "Only platform owners/admins can revoke service grants")
    g = db.get(ServiceGrant, grant_id)
    if not g:
        raise HTTPException(404, "Grant not found")
    g.status = "revoked"
    g.revoked_at = datetime.now(timezone.utc)
    g.revoked_by = actor.user.id
    audit(db, org_id=g.org_id, actor_user_id=actor.user.id, action="service_grant.revoked",
          resource_type="service_grant", resource_id=str(g.id), request=request)
    db.commit()
    return {"ok": True, "status": "revoked", "revoked_at": _iso(g.revoked_at)}


# ---------------------------------------------------------------------------
# Audit, reports and exports
# ---------------------------------------------------------------------------
@router.get("/audit-events")
def list_audit(action: Optional[str] = None, limit: int = Query(default=50, ge=1, le=200),
               cursor: Optional[int] = None, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if _is_platform_actor(actor):
        _require(actor, "platform.audit.view", "audit.view", "orgs.manage")
    else:
        _require(actor, "audit.view", "org.manage")
    q = select(AuditLog).order_by(desc(AuditLog.id)).limit(limit)
    if not _is_platform_actor(actor):
        q = q.where(AuditLog.org_id == actor.org_id)
    if action:
        q = q.where(AuditLog.action == action)
    if cursor:
        q = q.where(AuditLog.id < cursor)
    rows = db.scalars(q).all()
    return {"items": [_serialize_audit(a) for a in rows], "next_cursor": rows[-1].id if len(rows) == limit else None}


@router.get("/reports/overview")
def report_overview(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "reports.view", "farm.view")
    if actor.org.type != "customer":
        raise HTTPException(403, "Customer organisation required")
    since = datetime.now(timezone.utc) - timedelta(hours=24)
    farms = [f for f in db.scalars(select(Farm).where(Farm.org_id == actor.org_id, Farm.status != "archived")).all()
             if can_access_farm(actor, f.id)]
    farm_ids = [f.id for f in farms]
    zones = list(db.scalars(select(Zone).where(Zone.org_id == actor.org_id, Zone.farm_id.in_(farm_ids or [-1]),
                                             Zone.status != "archived")))
    zone_ids = [z.id for z in zones]
    if not zone_ids:
        return {"generated_at": datetime.now(timezone.utc).isoformat(), "farms": len(farms), "zones": 0,
                "devices": 0, "open_alerts": 0, "unresolved_critical": 0, "readings_24h": 0,
                "trust_distribution": {"Green": 0, "Amber": 0, "Red": 0}, "energy_modes": {},
                "zone_summaries": [], "tasks_open": 0, "note": "No farms or zones yet."}
    latest_trust = db.execute(
        select(TrustResult.zone_id, TrustResult.level, func.max(TrustResult.ts))
        .where(TrustResult.zone_id.in_(zone_ids)).group_by(TrustResult.zone_id, TrustResult.level)
    ).all()
    # Latest trust per zone (order by ts, not insertion id).
    trust_dist = {"Green": 0, "Amber": 0, "Red": 0}
    zone_summaries = []
    for z in zones:
        latest_r = db.scalar(select(Reading).where(Reading.zone_id == z.id).order_by(desc(Reading.ts), desc(Reading.id)).limit(1))
        latest_t = db.scalar(select(TrustResult).where(TrustResult.zone_id == z.id).order_by(desc(TrustResult.ts), desc(TrustResult.id)).limit(1))
        latest_rec = db.scalar(select(Recommendation).where(Recommendation.zone_id == z.id).order_by(desc(Recommendation.ts), desc(Recommendation.id)).limit(1))
        if latest_t:
            trust_dist[latest_t.level] = trust_dist.get(latest_t.level, 0) + 1
        zone_summaries.append({
            "zone_id": z.id, "zone_name": z.name, "farm_id": z.farm_id,
            "farm_name": next((f.name for f in farms if f.id == z.farm_id), None),
            "last_reading_at": _iso(latest_r.ts) if latest_r else None,
            "soil1": latest_r.soil1 if latest_r else None, "soil2": latest_r.soil2 if latest_r else None,
            "batt_soc": latest_r.batt_soc if latest_r else None,
            "trust_level": latest_t.level if latest_t else None, "trust_score": latest_t.score if latest_t else None,
            "advice": latest_rec.advice if latest_rec else None,
        })
    energy_modes = dict(db.execute(
        select(EnergyRecord.mode, func.count(EnergyRecord.id)).where(EnergyRecord.zone_id.in_(zone_ids), EnergyRecord.ts >= since)
        .group_by(EnergyRecord.mode)).all())
    devices = db.scalar(select(func.count(Device.id)).join(DeviceAssignment, DeviceAssignment.device_id == Device.id).where(
        DeviceAssignment.zone_id.in_(zone_ids), DeviceAssignment.removed_at.is_(None))) or 0
    open_alerts = db.scalar(select(func.count(Alert.id)).where(
        Alert.org_id == actor.org_id, Alert.zone_id.in_(zone_ids), Alert.status != "resolved")) or 0
    critical = db.scalar(select(func.count(Alert.id)).where(
        Alert.org_id == actor.org_id, Alert.zone_id.in_(zone_ids), Alert.status != "resolved", Alert.severity == "critical")) or 0
    readings_24h = db.scalar(select(func.count(Reading.id)).where(Reading.zone_id.in_(zone_ids), Reading.ts >= since)) or 0
    tasks_open = db.scalar(select(func.count(Task.id)).where(
        Task.org_id == actor.org_id, Task.farm_id.in_(farm_ids), Task.status.in_(("open", "in_progress")))) or 0
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "farms": len(farms), "zones": len(zones), "devices": devices,
        "open_alerts": open_alerts, "unresolved_critical": critical, "readings_24h": readings_24h,
        "trust_distribution": trust_dist, "energy_modes": energy_modes,
        "zone_summaries": zone_summaries, "tasks_open": tasks_open,
    }


class ExportIn(BaseModel):
    type: str = "telemetry"
    format: str = "csv"
    farm_ids: Optional[list[int]] = None
    zone_ids: Optional[list[int]] = None
    hours: int = Field(default=168, ge=1, le=24 * 366)
    include_audit: bool = False


MAX_EXPORT_ROWS = 50000


@router.post("/exports", status_code=201)
def create_export(body: ExportIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "exports.create", "org.manage")
    if actor.org.type != "customer":
        raise HTTPException(403, "Customer organisation required")
    if body.type not in ("telemetry", "alerts", "tasks", "full"):
        raise HTTPException(400, "Unsupported export type")
    if body.format not in ("csv", "json"):
        raise HTTPException(400, "Unsupported export format")
    if body.type == "full" and not actor.has("org.manage", "audit.view"):
        raise HTTPException(403, "Full workspace export requires owner/admin or audit permission")
    # Resolve and authorise scope.
    farms = [f for f in db.scalars(select(Farm).where(Farm.org_id == actor.org_id)).all() if can_access_farm(actor, f.id)]
    if body.farm_ids is not None:
        allowed = {f.id for f in farms}
        if any(fid not in allowed for fid in body.farm_ids):
            raise HTTPException(404, "Farm not found")
        farms = [f for f in farms if f.id in set(body.farm_ids)]
    farm_ids = {f.id for f in farms}
    zones = [z for z in db.scalars(select(Zone).where(Zone.org_id == actor.org_id, Zone.farm_id.in_(farm_ids or [-1]),
                                               Zone.status != "archived")).all()]
    if body.zone_ids is not None:
        allowed_z = {z.id for z in zones}
        if any(zid not in allowed_z for zid in body.zone_ids):
            raise HTTPException(404, "Zone not found")
        zones = [z for z in zones if z.id in set(body.zone_ids)]
    zone_ids = [z.id for z in zones]
    since = datetime.now(timezone.utc) - timedelta(hours=body.hours)

    rows: list[dict[str, Any]] = []
    filename = "export"
    content = ""
    if body.type in ("telemetry", "full"):
        if body.format == "csv" and body.type == "telemetry":
            rows = []
            data = db.scalars(select(Reading).where(Reading.zone_id.in_(zone_ids or [-1]), Reading.ts >= since)
                              .order_by(Reading.ts).limit(MAX_EXPORT_ROWS)).all()
            fields = ["id", "zone_id", "device_id", "ts", "soil1", "soil2", "temp", "hum", "rain", "flow", "batt_v", "batt_soc", "gen_w", "load_w"]
            for r in data:
                rows.append({k: (_iso(getattr(r, k)) if k == "ts" else getattr(r, k)) for k in fields})
            filename = "telemetry"
        else:
            data = db.scalars(select(Reading).where(Reading.zone_id.in_(zone_ids or [-1]), Reading.ts >= since)
                              .order_by(Reading.ts).limit(MAX_EXPORT_ROWS)).all()
            rows = [{"id": r.id, "zone_id": r.zone_id, "device_id": r.device_id, "ts": _iso(r.ts),
                     "soil1": r.soil1, "soil2": r.soil2, "temp": r.temp, "hum": r.hum, "rain": r.rain,
                     "flow": r.flow, "batt_soc": r.batt_soc, "gen_w": r.gen_w, "load_w": r.load_w} for r in data]
            filename = "trustfarm-export"
    elif body.type == "alerts":
        data = db.scalars(select(Alert).where(Alert.org_id == actor.org_id, Alert.zone_id.in_(zone_ids or [-1]),
                                               Alert.ts >= since).order_by(Alert.ts).limit(MAX_EXPORT_ROWS)).all()
        rows = [{"id": a.id, "zone_id": a.zone_id, "ts": _iso(a.ts), "severity": a.severity, "code": a.code,
                 "message": a.message, "status": a.status, "acknowledged_at": _iso(a.acknowledged_at),
                 "resolved_at": _iso(a.resolved_at)} for a in data]
        filename = "alerts"
    elif body.type == "tasks":
        data = db.scalars(select(Task).where(Task.org_id == actor.org_id, Task.farm_id.in_(farm_ids or [-1])).order_by(Task.id).limit(MAX_EXPORT_ROWS)).all()
        rows = [{"id": t.id, "farm_id": t.farm_id, "zone_id": t.zone_id, "title": t.title, "description": t.description,
                 "status": t.status, "priority": t.priority, "due_at": _iso(t.due_at), "completed_at": _iso(t.completed_at)} for t in data]
        filename = "tasks"

    if body.type == "full":
        payload = {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "organisation": _org_dict(actor.org),
            "farms": [_farm_dict(f) for f in farms],
            "zones": [_zone_dict(z) for z in zones],
            "devices": [{"id": d.id, "serial_uid": d.serial_uid, "model": d.model, "status": d.status,
                         "last_seen_at": _iso(d.last_seen_at)} for d in db.scalars(select(Device).where(Device.org_id == actor.org_id)).all()],
            "telemetry": rows,
            "alerts": [{"id": a.id, "zone_id": a.zone_id, "ts": _iso(a.ts), "severity": a.severity, "code": a.code,
                        "message": a.message, "status": a.status}
                       for a in db.scalars(select(Alert).where(Alert.org_id == actor.org_id, Alert.zone_id.in_(zone_ids or [-1]))
                                           .limit(MAX_EXPORT_ROWS)).all()],
            "members": [{"id": m.id, "role": m.role, "status": m.status, "email": (db.get(User, m.user_id).email if db.get(User, m.user_id) else None)}
                        for m in db.scalars(select(Membership).where(Membership.org_id == actor.org_id).limit(10000)).all()],
        }
        if body.include_audit:
            payload["audit_excerpt"] = [_serialize_audit(a) for a in db.scalars(
                select(AuditLog).where(AuditLog.org_id == actor.org_id).order_by(desc(AuditLog.id)).limit(500)).all()]
        content = json.dumps(payload, indent=2, default=str)
        filename = "trustfarm-full-export"
    elif body.format == "json":
        content = json.dumps(rows, indent=2, default=str)
        filename = f"{filename}.json"
    else:
        buf = io.StringIO()
        fieldnames = list(rows[0].keys()) if rows else (["id", "zone_id", "ts", "soil1", "soil2", "temp", "hum", "batt_soc"]
                                                        if body.type == "telemetry" else ["id"])
        writer = csv.DictWriter(buf, fieldnames=fieldnames)
        writer.writeheader()
        for r in rows:
            writer.writerow(r)
        content = buf.getvalue()
        filename = f"{filename}.csv"

    checksum = hashlib.sha256(content.encode()).hexdigest()
    job = ExportJob(org_id=actor.org_id, requested_by=actor.user.id, scope=body.model_dump(), format=body.format,
                    status="ready", object_key=f"exports/org-{actor.org_id}/job", content=content,
                    checksum=checksum, row_count=len(rows), expires_at=datetime.now(timezone.utc) + timedelta(hours=24))
    db.add(job)
    db.flush()
    job.object_key = f"exports/org-{actor.org_id}/job-{job.id}-{filename}"
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="export.created",
          resource_type="export_job", resource_id=str(job.id),
          metadata={"type": body.type, "format": body.format, "rows": len(rows), "farm_ids": sorted(farm_ids), "zone_ids": zone_ids},
          request=request)
    db.commit()
    return {"id": job.id, "status": job.status, "format": job.format, "row_count": job.row_count,
            "checksum": job.checksum, "expires_at": _iso(job.expires_at), "download_url": f"/api/v1/exports/{job.id}/download"}


@router.get("/exports")
def list_exports(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "exports.create", "org.manage", "reports.view")
    rows = db.scalars(select(ExportJob).where(ExportJob.org_id == actor.org_id).order_by(desc(ExportJob.id)).limit(50)).all()
    return [{"id": j.id, "status": j.status, "format": j.format, "row_count": j.row_count,
             "checksum": j.checksum, "expires_at": _iso(j.expires_at), "created_at": _iso(j.created_at),
             "requested_by": j.requested_by, "scope": j.scope} for j in rows]


@router.get("/exports/{job_id}/download")
def download_export(job_id: int, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "exports.create", "org.manage")
    job = db.get(ExportJob, job_id)
    if not job or job.org_id != actor.org_id:
        raise HTTPException(404, "Export not found")
    if job.expires_at and job.expires_at < datetime.now(timezone.utc):
        raise HTTPException(410, "Export has expired")
    if not job.content:
        raise HTTPException(404, "Export content unavailable")
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="export.downloaded",
          resource_type="export_job", resource_id=str(job.id), request=request)
    db.commit()
    media = "application/json" if job.format == "json" else "text/csv"
    filename = (job.object_key or "export").split("/")[-1]
    return Response(content=job.content, media_type=media,
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})


# ---------------------------------------------------------------------------
# Organisation closure workflow (reversible until effective; no silent deletion)
# ---------------------------------------------------------------------------
class ClosureIn(BaseModel):
    confirmation: str
    reason: str = Field(min_length=5, max_length=500)


@router.post("/orgs/current/closure/request")
def request_closure(body: ClosureIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if actor.role != "owner" or actor.org.type != "customer":
        raise HTTPException(403, "Only a customer owner can request closure")
    if body.confirmation.strip() != actor.org.name:
        raise HTTPException(400, "Type the organisation name exactly to confirm")
    settings_json = dict(actor.org.settings or {})
    if settings_json.get("closure_requested_at"):
        raise HTTPException(409, "Closure already requested")
    now = datetime.now(timezone.utc)
    settings_json["closure_requested_at"] = now.isoformat()
    settings_json["closure_effective_at"] = (now + timedelta(days=7)).isoformat()
    settings_json["closure_reason"] = body.reason
    settings_json["closure_requested_by"] = actor.user.id
    actor.org.settings = settings_json
    actor.org.status = "closing"
    # Non-owner access is blocked while closing; stop their push delivery immediately.
    now_utc = datetime.now(timezone.utc)
    for m in db.scalars(select(Membership).where(
            Membership.org_id == actor.org_id,
            Membership.status == "active",
            Membership.role != "owner")).all():
        push.revoke_push_access(db, org_id=actor.org_id, user_id=m.user_id,
                                reason="organization_closing", now=now_utc)
    for g in db.scalars(select(ServiceGrant).where(
            ServiceGrant.org_id == actor.org_id, ServiceGrant.status == "active")).all():
        g.status = "revoked"
        g.revoked_at = now_utc
        g.revoked_by = actor.user.id
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="org.closure_requested",
          resource_type="organization", resource_id=str(actor.org_id),
          metadata={"effective_at": settings_json["closure_effective_at"], "reason": body.reason}, request=request)
    db.commit()
    return {"status": actor.org.status, "closure_effective_at": settings_json["closure_effective_at"],
            "note": "Request recorded. Export your data before the effective time. Closure can be cancelled before then."}


@router.post("/orgs/current/closure/cancel")
def cancel_closure(request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if actor.role != "owner" or actor.org.type != "customer":
        raise HTTPException(403, "Only a customer owner can cancel closure")
    settings_json = dict(actor.org.settings or {})
    if not settings_json.get("closure_requested_at") or actor.org.status != "closing":
        raise HTTPException(409, "No pending closure request")
    for k in ("closure_requested_at", "closure_effective_at", "closure_reason", "closure_requested_by"):
        settings_json.pop(k, None)
    actor.org.settings = settings_json
    actor.org.status = "active"
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="org.closure_cancelled",
          resource_type="organization", resource_id=str(actor.org_id), request=request)
    db.commit()
    return {"status": actor.org.status}


@router.post("/platform/customers/{org_id}/closure/complete")
def complete_closure(org_id: int, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require_platform_actor(actor)
    _require(actor, "orgs.manage")
    org = db.get(Organization, org_id)
    if not org or org.type != "customer":
        raise HTTPException(404, "Customer not found")
    settings_json = dict(org.settings or {})
    eff = settings_json.get("closure_effective_at")
    if not eff or datetime.fromisoformat(eff) > datetime.now(timezone.utc):
        raise HTTPException(409, "Closure cooling-off period has not elapsed")
    org.status = "closed"
    org.archived_at = datetime.now(timezone.utc)
    org.assistant_enabled = False
    for m in db.scalars(select(Membership).where(Membership.org_id == org.id)).all():
        revoke_all_sessions(db, m.user_id, bump_token_version=True)
    # Retain operational/audit history; revoke device credentials so no new telemetry is accepted.
    for d in db.scalars(select(Device).where(Device.org_id == org.id)).all():
        d.status = "retired"
        for c in db.scalars(select(DeviceCredential).where(DeviceCredential.device_id == d.id, DeviceCredential.status == "active")).all():
            c.status = "revoked"
    # Revoke outstanding platform support grants and all remaining push devices/deliveries.
    now_utc = datetime.now(timezone.utc)
    for g in db.scalars(select(ServiceGrant).where(
            ServiceGrant.org_id == org.id, ServiceGrant.status == "active")).all():
        g.status = "revoked"
        g.revoked_at = now_utc
        g.revoked_by = actor.user.id
    push.revoke_push_access(db, org_id=org.id, reason="organization_closed", now=now_utc)
    audit(db, org_id=org.id, actor_user_id=actor.user.id, action="org.closed",
          resource_type="organization", resource_id=str(org.id), metadata={"retention": "operational and audit history retained"}, request=request)
    db.commit()
    return {"status": "closed", "data_policy": "Operational and audit history retained; credentials revoked; PII anonymisation awaits owner retention decision."}


# ---------------------------------------------------------------------------
# Support tickets and service desk
# ---------------------------------------------------------------------------
SLA = {
    "P1": (timedelta(minutes=15), timedelta(hours=4)),
    "P2": (timedelta(hours=1), timedelta(hours=8)),
    "P3": (timedelta(hours=4), timedelta(hours=24)),
    "P4": (timedelta(hours=8), timedelta(hours=72)),
}


def _ticket_dict(t: SupportTicket) -> dict:
    return {
        "id": t.id, "org_id": t.org_id, "created_by": t.created_by, "subject": t.subject,
        "description": t.description, "category": t.category, "priority": t.priority, "status": t.status,
        "assigned_to": t.assigned_to, "first_response_due_at": _iso(t.first_response_due_at),
        "resolution_due_at": _iso(t.resolution_due_at), "first_responded_at": _iso(t.first_responded_at),
        "breached_at": _iso(t.breached_at), "pause_reason": t.pause_reason,
        "complaint_flag": t.complaint_flag, "complaint_outcome": t.complaint_outcome,
        "root_cause_code": t.root_cause_code, "created_at": _iso(t.created_at), "resolved_at": _iso(t.resolved_at),
    }


class TicketIn(BaseModel):
    subject: str = Field(min_length=3, max_length=200)
    description: str = Field(min_length=5, max_length=5000)
    category: str = Field(default="general", max_length=60)
    priority: str = "P3"


@router.post("/support/tickets", status_code=201)
def create_ticket(body: TicketIn, request: Request, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    _require(actor, "tickets.create", "tickets.manage")
    if body.priority not in SLA:
        raise HTTPException(400, "Invalid priority")
    if actor.org.type != "customer":
        raise HTTPException(403, "Customer organisation required")
    now = datetime.now(timezone.utc)
    fr, res = SLA[body.priority]
    t = SupportTicket(org_id=actor.org_id, created_by=actor.user.id, subject=body.subject.strip(),
                      description=body.description.strip(), category=body.category, priority=body.priority,
                      status="open", first_response_due_at=now + fr, resolution_due_at=now + res)
    db.add(t)
    db.flush()
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="ticket.created",
          resource_type="support_ticket", resource_id=str(t.id), metadata={"priority": t.priority}, request=request)
    db.commit()
    return _ticket_dict(t)


@router.get("/support/tickets")
def list_tickets(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if actor.org.type == "platform":
        _require_platform_actor(actor)
        _require(actor, "tickets.manage", "support.metadata", "orgs.manage")
        rows = db.scalars(select(SupportTicket).order_by(desc(SupportTicket.id)).limit(200)).all()
    else:
        _require(actor, "tickets.view", "tickets.manage", "tickets.create")
        rows = db.scalars(select(SupportTicket).where(SupportTicket.org_id == actor.org_id).order_by(desc(SupportTicket.id)).limit(100)).all()
    return [_ticket_dict(t) for t in rows]


class TicketPatch(BaseModel):
    status: Optional[str] = None
    priority: Optional[str] = None
    assigned_to: Optional[int] = None
    complaint_flag: Optional[bool] = None
    complaint_outcome: Optional[str] = None
    root_cause_code: Optional[str] = None
    pause_reason: Optional[str] = None


@router.patch("/support/tickets/{ticket_id}")
def update_ticket(ticket_id: int, body: TicketPatch, request: Request,
                  actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    t = db.get(SupportTicket, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    is_platform = _is_platform_actor(actor)
    if not is_platform:
        if t.org_id != actor.org_id:
            raise HTTPException(404, "Ticket not found")
        if actor.role not in ("owner", "admin"):
            raise HTTPException(403, "Only customer owners/admins can update tickets")
    else:
        _require(actor, "tickets.manage", "support.metadata")
    if not is_platform:
        if body.status is not None:
            if body.status != "closed":
                raise HTTPException(403, "Only support staff can set this ticket status")
            if t.status not in ("resolved", "waiting_customer"):
                raise HTTPException(409, "Ticket must be resolved before closing")
        for field in ("priority", "assigned_to", "complaint_flag", "complaint_outcome", "root_cause_code"):
            if getattr(body, field) is not None:
                raise HTTPException(403, "Only support staff can update this ticket field")
    now = datetime.now(timezone.utc)
    if body.status is not None:
        if body.status not in ("open", "in_progress", "waiting_customer", "resolved", "closed"):
            raise HTTPException(400, "Invalid status")
        if is_platform and t.first_responded_at is None and body.status in ("in_progress", "waiting_customer"):
            t.first_responded_at = now
        t.status = body.status
        if body.status == "resolved":
            t.resolved_at = now
            if t.resolution_due_at and now > t.resolution_due_at:
                t.breached_at = t.breached_at or now
        if body.status == "closed":
            t.resolved_at = t.resolved_at or now
    if body.priority is not None:
        if not is_platform:
            raise HTTPException(403, "Only support staff can change priority")
        if body.priority not in SLA:
            raise HTTPException(400, "Invalid priority")
        t.priority = body.priority
    if body.assigned_to is not None:
        if not is_platform:
            raise HTTPException(403, "Only support staff can assign tickets")
        u = db.get(User, body.assigned_to)
        if not u:
            raise HTTPException(400, "Assignee not found")
        t.assigned_to = body.assigned_to
        t.first_responded_at = t.first_responded_at or now
    if body.complaint_flag is not None:
        if not is_platform:
            raise HTTPException(403, "Only support staff can update complaint fields")
        t.complaint_flag = body.complaint_flag
    if body.complaint_outcome is not None:
        if not is_platform:
            raise HTTPException(403, "Only support staff can update complaint fields")
        t.complaint_outcome = body.complaint_outcome
    if body.root_cause_code is not None:
        if not is_platform:
            raise HTTPException(403, "Only support staff can update complaint fields")
        t.root_cause_code = body.root_cause_code
    if body.pause_reason is not None:
        t.pause_reason = body.pause_reason
    if body.status == "waiting_customer":
        t.pause_reason = t.pause_reason or "waiting on customer"
    audit(db, org_id=t.org_id, actor_user_id=actor.user.id, action="ticket.updated" if is_platform else "ticket.customer_updated",
          resource_type="support_ticket", resource_id=str(t.id),
          metadata={k: v for k, v in body.model_dump().items() if v is not None}, request=request)
    db.commit()
    return _ticket_dict(t)

