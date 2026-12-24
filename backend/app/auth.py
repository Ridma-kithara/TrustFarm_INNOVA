"""Authentication, sessions, actor context, RBAC and audit helpers."""
from __future__ import annotations

import hashlib
import hmac
import os
import secrets
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt
from fastapi import Depends, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from .config import settings
from .db import get_context, get_db, restore_context, set_context
from .models import (
    AuditLog, Farm, FarmAssignment, Membership, Organization, ServiceGrant, SessionRecord, User,
)

try:
    from argon2 import PasswordHasher
    from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

    _ph = PasswordHasher(time_cost=2, memory_cost=65536, parallelism=2)
except Exception:  # pragma: no cover - argon2 is installed in runtime image
    _ph = None

bearer = HTTPBearer(auto_error=False)

ROLE_PERMISSIONS: dict[str, set[str]] = {
    "platform_owner": {
        "platform.manage", "orgs.manage", "platform.audit.view", "platform.support",
        "platform.devices", "workorders.manage", "tickets.manage", "subscriptions.manage",
        "assistant.models", "assistant.enable", "assistant.use", "audit.view",
    },
    "platform_admin": {
        "orgs.manage", "platform.audit.view", "platform.devices", "workorders.manage",
        "tickets.manage", "subscriptions.manage", "assistant.enable",
    },
    "support_agent": {"tickets.manage", "platform.support", "support.metadata"},
    "technician": {"workorders.manage", "devices.manage", "tickets.manage"},
    "owner": {
        "org.manage", "org.billing", "org.closure", "members.manage", "farms.manage",
        "zones.manage", "farm.view", "telemetry.view", "alerts.view", "alerts.manage",
        "tasks.view", "tasks.manage", "chat.use", "assistant.use", "reports.view",
        "exports.create", "devices.view", "devices.manage", "audit.view", "crops.manage",
        "tickets.create", "tickets.view", "notifications.view", "equipment.manage",
        "grants.manage", "workorders.request",
    },
    "admin": {
        "org.manage", "members.manage", "farms.manage", "zones.manage", "farm.view",
        "telemetry.view", "alerts.view", "alerts.manage", "tasks.view", "tasks.manage",
        "chat.use", "assistant.use", "reports.view", "exports.create", "devices.view",
        "devices.manage", "audit.view", "crops.manage", "tickets.create", "tickets.view",
        "notifications.view", "equipment.manage", "grants.manage", "workorders.request",
    },
    "farm_manager": {
        "farm.view", "zones.manage", "telemetry.view", "alerts.view", "alerts.manage",
        "tasks.view", "tasks.manage", "chat.use", "assistant.use", "reports.view",
        "exports.create", "devices.view", "crops.manage", "tickets.create", "tickets.view",
        "notifications.view", "equipment.manage", "workorders.request",
    },
    "field_employee": {
        "farm.view", "telemetry.view", "alerts.view", "alerts.manage", "tasks.view",
        "tasks.complete", "chat.use", "assistant.use_limited", "notifications.view",
        "tickets.create", "tickets.view", "crops.view",
    },
    "viewer": {
        "farm.view", "telemetry.view", "alerts.view", "tasks.view", "reports.view",
        "chat.use_readonly", "notifications.view", "crops.view",
    },
    "guest_consultant": {
        "farm.view", "telemetry.view", "alerts.view", "reports.view", "assistant.use_limited",
        "notifications.view", "chat.use_readonly",
    },
}

PLATFORM_ROLES = {"platform_owner", "platform_admin", "support_agent", "technician"}
CUSTOMER_ROLES = {"owner", "admin", "farm_manager", "field_employee", "viewer", "guest_consultant"}


def hash_password(pw: str) -> str:
    if _ph is not None:
        return _ph.hash(pw)
    salt = os.urandom(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, 200_000)
    return salt.hex() + "$" + h.hex()


def verify_password(pw: str, stored: str) -> bool:
    if not stored:
        return False
    if stored.startswith("$argon2"):
        if _ph is None:
            return False
        try:
            return _ph.verify(stored, pw)
        except (VerifyMismatchError, VerificationError, InvalidHashError):
            return False
    # Legacy PBKDF2 format salt$hash
    try:
        salt, h = stored.split("$", 1)
        c = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), 200_000)
        return hmac.compare_digest(c.hex(), h)
    except Exception:
        return False


def password_needs_rehash(stored: str) -> bool:
    if _ph is None:
        return False
    try:
        return stored.startswith("$argon2") and _ph.check_needs_rehash(stored)
    except Exception:
        return False


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def make_token(user: User, session: Optional[SessionRecord] = None, org_id: Optional[int] = None) -> str:
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=settings.access_token_minutes)
    payload = {
        "sub": str(user.id),
        "role": user.role,
        "org_id": org_id,
        "sid": session.id if session else None,
        "tv": user.token_version,
        "type": "access",
        "iat": now,
        "exp": exp,
        "jti": secrets.token_hex(12),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def make_refresh_token(db: Session, user: User, device_label: Optional[str] = None,
                       ip_hash: Optional[str] = None, mfa_level: str = "password",
                       org_id: Optional[int] = None) -> tuple[str, SessionRecord]:
    raw = secrets.token_urlsafe(48)
    sess = SessionRecord(
        user_id=user.id,
        refresh_token_hash=hash_token(raw),
        device_label=(device_label or "")[:120] or None,
        ip_hash=ip_hash,
        expires_at=datetime.now(timezone.utc) + timedelta(days=settings.refresh_token_days),
        mfa_level=mfa_level,
        org_id=org_id,
    )
    db.add(sess)
    db.flush()
    return raw, sess


def rotate_refresh_token(db: Session, raw: str, device_label: Optional[str] = None) -> tuple[User, SessionRecord, str]:
    # Refresh tokens are resolved by hash before the user identity is known; use a
    # narrow elevated lookup, then drop back to the owning user's RLS context.
    set_context(db, platform=True)
    sess = db.scalar(
        select(SessionRecord)
        .where(SessionRecord.refresh_token_hash == hash_token(raw))
        .with_for_update()
    )
    now = datetime.now(timezone.utc)
    if not sess:
        raise HTTPException(401, "Invalid or expired refresh token")
    if sess.revoked_at is not None:
        # Reuse of a consumed/revoked refresh token indicates theft or replay: revoke
        # the whole token family for this user and invalidate all access tokens.
        user = db.get(User, sess.user_id)
        set_context(db, org_id=sess.org_id, user_id=sess.user_id)
        revoke_all_sessions(db, sess.user_id, bump_token_version=True)
        audit(db, org_id=sess.org_id, actor_user_id=sess.user_id,
              action="auth.refresh_reuse_detected", resource_type="session",
              resource_id=str(sess.id), metadata={"revoked_family": True})
        db.commit()
        raise HTTPException(401, "Refresh token reuse detected; all sessions have been revoked")
    if sess.expires_at < now:
        raise HTTPException(401, "Invalid or expired refresh token")
    user = db.get(User, sess.user_id)
    if not user or user.status != "active":
        raise HTTPException(401, "Invalid session")
    set_context(db, org_id=sess.org_id, user_id=user.id)
    # Rotate: revoke old and issue new. A concurrent or later use hits the branch above.
    sess.revoked_at = now
    sess.last_used_at = now
    new_raw, new_sess = make_refresh_token(db, user, device_label or sess.device_label, sess.ip_hash,
                                           sess.mfa_level, sess.org_id)
    return user, new_sess, new_raw


def revoke_session(db: Session, raw: Optional[str] = None, session_id: Optional[int] = None) -> None:
    now = datetime.now(timezone.utc)
    prior = get_context(db)
    elevated = False
    if raw:
        # Refresh tokens are looked up by hash before the owning user is known.
        if prior.get("app.is_platform") != "on":
            set_context(db, platform=True)
            elevated = True
        sess = db.scalar(select(SessionRecord).where(SessionRecord.refresh_token_hash == hash_token(raw)))
        if sess:
            sess.revoked_at = now
            db.flush()
    try:
        if session_id:
            sess = db.get(SessionRecord, session_id)
            if sess:
                sess.revoked_at = now
                db.flush()
    finally:
        if elevated:
            restore_context(db, prior)


def revoke_all_sessions(db: Session, user_id: int, bump_token_version: bool = True) -> None:
    """Revoke every session for a user, including sessions in other workspaces.

    Suspending a member, resetting a password or changing MFA must invalidate all
    credentials globally, so this helper temporarily elevates to platform RLS
    context for the update and restores the caller's context afterwards.
    """
    prior = get_context(db)
    elevated = False
    if prior.get("app.is_platform") != "on":
        set_context(db, platform=True)
        elevated = True
    try:
        now = datetime.now(timezone.utc)
        for sess in db.scalars(select(SessionRecord).where(SessionRecord.user_id == user_id, SessionRecord.revoked_at.is_(None))):
            sess.revoked_at = now
        if bump_token_version:
            user = db.get(User, user_id)
            if user:
                user.token_version += 1
        # Flush while elevated so sessions outside the caller's active workspace are updated.
        db.flush()
    finally:
        if elevated:
            restore_context(db, prior)


def decode_token(token: str) -> dict:
    try:
        data = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Invalid or expired token")
    if data.get("type") != "access":
        raise HTTPException(401, "Invalid token type")
    return data


def token_from_request(request: Request, cred: Optional[HTTPAuthorizationCredentials]) -> str:
    if cred and cred.credentials:
        return cred.credentials
    raise HTTPException(401, "Not authenticated")


def _load_user(db: Session, token: str) -> tuple[User, dict]:
    data = decode_token(token)
    try:
        uid = int(data["sub"])
    except Exception:
        raise HTTPException(401, "Invalid token subject")
    set_context(db, user_id=uid)
    user = db.get(User, uid)
    if not user or user.status != "active":
        raise HTTPException(401, "Unknown or inactive user")
    if int(data.get("tv", 0)) != int(user.token_version):
        raise HTTPException(401, "Session has been revoked")
    sid = data.get("sid")
    if sid:
        sess = db.get(SessionRecord, int(sid))
        if not sess or sess.user_id != user.id or sess.revoked_at:
            raise HTTPException(401, "Session has been revoked")
    return user, data


def current_user(
    request: Request,
    cred: Optional[HTTPAuthorizationCredentials] = Depends(bearer),
    db: Session = Depends(get_db),
) -> User:
    """Backward compatible dependency returning the global user row."""
    token = token_from_request(request, cred)
    user, _ = _load_user(db, token)
    return user


@dataclass
class Actor:
    user: User
    org: Organization
    membership: Optional[Membership]
    role: str
    permissions: set[str] = field(default_factory=set)
    farm_ids: Optional[set[int]] = None  # None means all farms in org
    platform_staff: bool = False
    grant: Optional[ServiceGrant] = None
    data_access: bool = True
    session_id: Optional[int] = None

    @property
    def org_id(self) -> int:
        return self.org.id

    def has(self, *caps: str) -> bool:
        return any(c in self.permissions for c in caps)


def _platform_grant(db: Session, user_id: int, org_id: int) -> Optional[ServiceGrant]:
    now = datetime.now(timezone.utc)
    return db.scalar(
        select(ServiceGrant).where(
            ServiceGrant.user_id == user_id,
            ServiceGrant.org_id == org_id,
            ServiceGrant.status == "active",
            ServiceGrant.revoked_at.is_(None),
            ServiceGrant.starts_at <= now,
            ServiceGrant.ends_at >= now,
        ).order_by(desc(ServiceGrant.id))
    )


def resolve_actor(
    request: Request,
    cred: Optional[HTTPAuthorizationCredentials] = Depends(bearer),
    db: Session = Depends(get_db),
) -> Actor:
    token = token_from_request(request, cred)
    user, data = _load_user(db, token)
    return actor_for_token(db, user, data, request.headers.get("x-org-id"))


def actor_for_token(db: Session, user: User, data: dict, header_org: Optional[str] = None) -> Actor:
    """Resolve an Actor for an already-validated access token.

    Shared by HTTP dependencies and the authenticated WebSocket gateway so both
    surfaces enforce identical membership, grant, status and farm-scope rules.
    """
    # Memberships are visible to the user via RLS policy once user context is set.
    memberships = list(db.scalars(
        select(Membership).where(Membership.user_id == user.id, Membership.status == "active")
    ))
    if not memberships:
        raise HTTPException(403, "No active organisation membership")
    # Prefer header org when valid; otherwise token org; otherwise first membership.
    requested_org: Optional[int] = None
    for raw in (header_org, data.get("org_id")):
        if raw:
            try:
                requested_org = int(raw)
                break
            except (TypeError, ValueError):
                pass
    by_org = {m.org_id: m for m in memberships}
    chosen = by_org.get(requested_org) if requested_org else None
    if requested_org and chosen is None:
        # Explicitly requested organisation that the user is not a member of. Platform staff
        # may enter a customer workspace only through an active, audited service grant.
        platform_m = next((m for m in memberships if m.role in PLATFORM_ROLES), None)
        if platform_m:
            grant = _platform_grant(db, user.id, requested_org)
            if grant:
                set_context(db, org_id=requested_org, user_id=user.id, platform=False)
                org = db.get(Organization, requested_org)
                if not org or org.type != "customer":
                    raise HTTPException(404, "Organisation not found")
                if org.status in ("suspended", "closed", "closing"):
                    raise HTTPException(403, f"Organisation is {org.status}")
                # A service grant is intentionally least-privilege: it never inherits the
                # platform role's administrative permissions, only scoped data access.
                perms = {"farm.view", "telemetry.view", "alerts.view", "reports.view"}
                if grant.scope in ("write", "work_order"):
                    perms |= {"alerts.manage", "tasks.manage", "devices.manage"}
                if grant.scope == "work_order":
                    perms |= {"workorders.manage"}
                if grant.scope == "support":
                    perms |= {"platform.support"}
                farm_ids = {grant.farm_id} if grant.farm_id else None
                return Actor(user=user, org=org, membership=platform_m, role=platform_m.role,
                             permissions=perms, farm_ids=farm_ids, platform_staff=True,
                             grant=grant, data_access=True, session_id=data.get("sid"))
            raise HTTPException(403, "No active service grant for the requested organisation")
        raise HTTPException(403, "Not a member of the requested organisation")
    if chosen is None:
        token_org = data.get("org_id")
        try:
            token_org_id = int(token_org) if token_org else None
        except (TypeError, ValueError):
            token_org_id = None
        chosen = by_org.get(token_org_id) if token_org_id in by_org else memberships[0]
    # Need org row; with only user_id set, org policy permits orgs where user has membership.
    org = db.get(Organization, chosen.org_id)
    if not org:
        raise HTTPException(403, "Organisation unavailable")
    if org.status in ("suspended", "closed"):
        raise HTTPException(403, f"Organisation is {org.status}")
    if org.status == "closing" and chosen.role not in PLATFORM_ROLES and chosen.role != "owner":
        raise HTTPException(403, "Organisation is closing")
    platform_staff = chosen.role in PLATFORM_ROLES
    # Platform-context staff may query tenant metadata (organisation directory,
    # fleet health, tickets); every data route still enforces actor scope and
    # customer telemetry requires an explicit service grant.
    set_context(db, org_id=org.id, user_id=user.id, platform=platform_staff and org.type == "platform")
    perms = set(ROLE_PERMISSIONS.get(chosen.role, set()))
    farm_ids: Optional[set[int]] = None
    if org.type == "customer" and chosen.role not in ("owner", "admin") and not platform_staff:
        now = datetime.now(timezone.utc)
        rows = db.scalars(
            select(FarmAssignment).where(
                FarmAssignment.membership_id == chosen.id,
                FarmAssignment.starts_at <= now,
                (FarmAssignment.ends_at.is_(None)) | (FarmAssignment.ends_at >= now),
            )
        ).all()
        farm_ids = {r.farm_id for r in rows}
    return Actor(user=user, org=org, membership=chosen, role=chosen.role, permissions=perms,
                 farm_ids=farm_ids, platform_staff=platform_staff,
                 data_access=not platform_staff or org.type == "platform",
                 session_id=data.get("sid"))


def require_perm(*caps: str, any_of: bool = True):
    """Route dependency: require all (any_of=False) or any of the named capabilities."""
    def dep(actor: Actor = Depends(resolve_actor)) -> Actor:
        ok = any(c in actor.permissions for c in caps) if any_of else all(c in actor.permissions for c in caps)
        if not ok:
            raise HTTPException(403, "Insufficient permission")
        return actor
    return dep


def require_platform(caps: Optional[str] = None):
    def dep(actor: Actor = Depends(resolve_actor)) -> Actor:
        if not actor.platform_staff or actor.org.type != "platform":
            raise HTTPException(403, "Platform access required")
        if caps and caps not in actor.permissions:
            raise HTTPException(403, "Insufficient platform permission")
        return actor
    return dep


def require_roles(*roles):
    """Legacy dependency mapping legacy user.role; retained for compatibility."""
    def dep(user: User = Depends(current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(403, "Insufficient role")
        return user
    return dep


def legacy_role_for_membership(role: str) -> str:
    if role in ("platform_owner", "platform_admin"):
        return "admin"
    if role in ("farm_manager", "owner", "admin", "technician", "support_agent"):
        return "officer"
    return "farmer"


def can_access_farm(actor: Actor, farm_id: int) -> bool:
    if actor.org.type == "customer" and actor.role in ("owner", "admin"):
        return True
    if actor.platform_staff and actor.org.type != "platform" and actor.grant:
        return actor.grant.farm_id in (None, farm_id)
    if actor.farm_ids is None:
        return actor.org.type == "platform" or actor.role in ("owner", "admin")
    return farm_id in actor.farm_ids


def ensure_farm_access(actor: Actor, farm_id: int) -> None:
    if not can_access_farm(actor, farm_id):
        # 404 avoids confirming existence of another tenant's resource.
        raise HTTPException(404, "Farm not found")


def audit(
    db: Session,
    *,
    org_id: Optional[int],
    actor_user_id: Optional[int],
    action: str,
    resource_type: Optional[str] = None,
    resource_id: Optional[str] = None,
    metadata: Optional[dict] = None,
    actor_type: str = "user",
    request: Optional[Request] = None,
) -> None:
    ip_hash = None
    ua = None
    if request is not None:
        client = request.client.host if request.client else ""
        ip_hash = hashlib.sha256((client or "").encode()).hexdigest()[:32] if client else None
        ua = (request.headers.get("user-agent") or "")[:300] or None
    db.add(AuditLog(
        org_id=org_id,
        actor_user_id=actor_user_id,
        actor_type=actor_type,
        action=action,
        resource_type=resource_type,
        resource_id=str(resource_id) if resource_id is not None else None,
        ip_hash=ip_hash,
        user_agent=ua,
        metadata_json=metadata or {},
    ))


def serialize_user(user: User, actor: Optional[Actor] = None, memberships: Optional[list] = None) -> dict:
    out = {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "role": user.role,
        "farm_id": user.farm_id,
        "status": user.status,
        "locale": user.locale,
        "mfa_enabled": user.mfa_enabled,
    }
    if actor is not None:
        out.update({
            "active_org": {"id": actor.org.id, "name": actor.org.name, "slug": actor.org.slug, "type": actor.org.type},
            "membership_role": actor.role,
            "permissions": sorted(actor.permissions),
            "farm_ids": sorted(actor.farm_ids) if actor.farm_ids is not None else None,
            "data_access": actor.data_access,
            "assistant_enabled": bool(actor.org.assistant_enabled),
        })
    if memberships is not None:
        out["memberships"] = memberships
    return out
