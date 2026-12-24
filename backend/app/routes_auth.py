"""Authentication, sessions, MFA, password reset and invitation acceptance."""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import struct
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .auth import (
    Actor, PLATFORM_ROLES, audit, current_user, hash_password, hash_token, legacy_role_for_membership,
    make_refresh_token, make_token, password_needs_rehash, resolve_actor, revoke_all_sessions,
    revoke_session, rotate_refresh_token, serialize_user, verify_password,
)
from .config import settings
from .db import get_db, set_context
from .models import Farm, FarmAssignment, Invitation, Membership, Organization, PasswordResetToken, SessionRecord, User

router = APIRouter(tags=["auth"])


class LoginIn(BaseModel):
    email: EmailStr
    password: str
    mfa_code: Optional[str] = None
    org_id: Optional[int] = None
    device_label: Optional[str] = None


class RefreshIn(BaseModel):
    refresh_token: Optional[str] = None


class LogoutIn(BaseModel):
    refresh_token: Optional[str] = None
    all_sessions: bool = False


class ProfileIn(BaseModel):
    name: Optional[str] = Field(default=None, max_length=120)
    phone: Optional[str] = Field(default=None, max_length=40)
    locale: Optional[str] = Field(default=None, max_length=12)


def _totp(secret_b32: str, for_time: Optional[int] = None, digits: int = 6, step: int = 30) -> str:
    key = base64.b32decode(secret_b32 + "=" * ((8 - len(secret_b32) % 8) % 8), casefold=True)
    counter = int((for_time if for_time is not None else time.time()) // step)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    off = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[off:off + 4])[0] & 0x7FFFFFFF) % (10 ** digits)
    return str(code).zfill(digits)


def _verify_totp(secret_b32: str, code: str) -> bool:
    code = (code or "").strip().replace(" ", "")
    if not code.isdigit() or len(code) != 6 or not secret_b32:
        return False
    now = int(time.time())
    return any(hmac.compare_digest(_totp(secret_b32, now + delta), code) for delta in (-30, 0, 30))


def _membership_summaries(db: Session, user_id: int) -> list[dict]:
    memberships = list(db.scalars(select(Membership).where(Membership.user_id == user_id, Membership.status == "active")))
    out = []
    for m in memberships:
        org = db.get(Organization, m.org_id)
        if org:
            out.append({"org_id": org.id, "org_name": org.name, "org_slug": org.slug,
                        "org_type": org.type, "org_status": org.status, "role": m.role,
                        "membership_id": m.id})
    return out


def _set_refresh_cookie(response: Response, raw: str) -> None:
    response.set_cookie(
        "tf_refresh", raw, httponly=True, secure=settings.is_production,
        samesite="lax", max_age=settings.refresh_token_days * 86400, path="/",
    )


@router.post("/auth/login")
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    now = datetime.now(timezone.utc)
    user = db.scalar(select(User).where(User.email == body.email.lower().strip()))
    client_ip = request.client.host if request.client else ""
    ip_hash = hashlib.sha256(client_ip.encode()).hexdigest()[:32] if client_ip else None
    if user and user.locked_until and user.locked_until > now:
        raise HTTPException(429, "Too many sign-in attempts. Try again later.")
    if not user or not verify_password(body.password, user.password_hash):
        if user:
            set_context(db, user_id=user.id)
            user.failed_logins = (user.failed_logins or 0) + 1
            if user.failed_logins >= 5:
                user.locked_until = now + timedelta(minutes=10)
                user.failed_logins = 0
            audit(db, org_id=None, actor_user_id=user.id, action="auth.login_failed",
                  metadata={"reason": "bad_credentials"}, request=request, actor_type="user")
            db.commit()
        else:
            audit(db, org_id=None, actor_user_id=None, action="auth.login_failed",
                  metadata={"reason": "unknown_account"}, request=request, actor_type="anonymous")
            db.commit()
        raise HTTPException(401, "Wrong email or password")
    if user.status != "active":
        raise HTTPException(403, "Account is not active")
    if user.mfa_enabled:
        code = (body.mfa_code or "").strip()
        ok = _verify_totp(user.mfa_secret or "", code)
        if not ok and code:
            # recovery code path
            h = hash_token(code.lower())
            if h in (user.mfa_recovery_hashes or []):
                user.mfa_recovery_hashes = [x for x in user.mfa_recovery_hashes if x != h]
                ok = True
        if not ok:
            raise HTTPException(401, "MFA code required or invalid")
    set_context(db, user_id=user.id)
    memberships = _membership_summaries(db, user.id)
    candidates = [m for m in memberships if m["org_status"] in ("active", "onboarding", "closing")]
    chosen = next((m for m in candidates if body.org_id and m["org_id"] == body.org_id), None)
    if chosen is None and candidates:
        # When a user legitimately belongs to both the platform and a customer org
        # (the seeded demo owner), default to the customer workspace; an explicit
        # org_id or X-Org-Id selects the platform workspace.
        customer = [m for m in candidates if m["org_type"] == "customer"]
        chosen = customer[0] if customer else candidates[0]
    if not chosen:
        raise HTTPException(403, "No active organisation membership")
    set_context(db, org_id=chosen["org_id"], user_id=user.id)
    raw_refresh, sess = make_refresh_token(db, user, body.device_label, ip_hash,
                                           "mfa" if user.mfa_enabled else "password",
                                           org_id=chosen["org_id"])
    if password_needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    user.last_login_at = now
    user.failed_logins = 0
    user.locked_until = None
    audit(db, org_id=chosen["org_id"], actor_user_id=user.id, action="auth.login_success",
          resource_type="session", resource_id=str(sess.id), metadata={"org_id": chosen["org_id"]}, request=request)
    db.commit()
    token = make_token(user, sess, chosen["org_id"])
    _set_refresh_cookie(response, raw_refresh)
    return {
        "token": token,
        "access_token": token,
        "token_type": "bearer",
        "expires_in": settings.access_token_minutes * 60,
        "refresh_token": raw_refresh,
        "user": serialize_user(user, memberships=memberships),
        "active_org_id": chosen["org_id"],
    }


@router.post("/auth/refresh")
def refresh(body: RefreshIn, request: Request, response: Response, db: Session = Depends(get_db)):
    raw = body.refresh_token or request.cookies.get("tf_refresh")
    if not raw:
        raise HTTPException(401, "Refresh token required")
    user, new_sess, new_raw = rotate_refresh_token(db, raw)
    set_context(db, user_id=user.id)
    memberships = _membership_summaries(db, user.id)
    candidates = [m for m in memberships if m["org_status"] in ("active", "onboarding", "closing")]
    if not candidates:
        raise HTTPException(403, "No active organisation membership")
    chosen = next((m for m in candidates if new_sess.org_id and m["org_id"] == new_sess.org_id), None)
    if chosen is None:
        customer = [m for m in candidates if m["org_type"] == "customer"]
        chosen = customer[0] if customer else candidates[0]
    set_context(db, org_id=chosen["org_id"], user_id=user.id)
    audit(db, org_id=chosen["org_id"], actor_user_id=user.id, action="auth.token_refresh",
          resource_type="session", resource_id=str(new_sess.id), request=request)
    db.commit()
    token = make_token(user, new_sess, chosen["org_id"])
    _set_refresh_cookie(response, new_raw)
    return {"token": token, "access_token": token, "token_type": "bearer",
            "expires_in": settings.access_token_minutes * 60,
            "refresh_token": new_raw, "user": serialize_user(user, memberships=memberships),
            "active_org_id": chosen["org_id"]}


@router.post("/auth/logout")
def logout(request: Request, response: Response, body: Optional[LogoutIn] = None,
           db: Session = Depends(get_db)):
    # Resolve session from Bearer token if possible, but never require it to clear cookies.
    body = body or LogoutIn()
    auth_header = request.headers.get("authorization", "")
    session_id = None
    user_id = None
    if auth_header.lower().startswith("bearer "):
        try:
            from .auth import decode_token
            data = decode_token(auth_header.split(" ", 1)[1])
            session_id = int(data["sid"]) if data.get("sid") else None
            user_id = int(data["sub"])
        except Exception:
            pass
    if user_id:
        set_context(db, user_id=user_id)
    if body.refresh_token:
        revoke_session(db, raw=body.refresh_token)
    if body.all_sessions and user_id:
        revoke_all_sessions(db, user_id)
    elif session_id:
        revoke_session(db, session_id=session_id)
    audit(db, org_id=None, actor_user_id=user_id, action="auth.logout", request=request)
    db.commit()
    response.delete_cookie("tf_refresh", path="/")
    return {"ok": True}


@router.get("/me")
def me(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    from .models import Notification
    memberships = _membership_summaries(db, actor.user.id)
    out = serialize_user(actor.user, actor=actor, memberships=memberships)
    out["unread_notifications"] = db.query(Notification).filter_by(
        org_id=actor.org_id, user_id=actor.user.id, read_at=None).count()
    return out


@router.patch("/me")
def update_me(body: ProfileIn, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if body.name is not None:
        actor.user.name = body.name.strip()[:120]
    if body.phone is not None:
        actor.user.phone = body.phone.strip()[:40] or None
    if body.locale is not None and body.locale in ("en", "si", "ta"):
        actor.user.locale = body.locale
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="profile.updated",
          resource_type="user", resource_id=str(actor.user.id),
          metadata={"fields": [k for k, v in body.model_dump().items() if v is not None]})
    db.commit()
    return serialize_user(actor.user, actor=actor, memberships=_membership_summaries(db, actor.user.id))


@router.post("/auth/mfa/enroll")
def mfa_enroll(actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if actor.user.mfa_enabled:
        raise HTTPException(409, "MFA is already enabled")
    secret = base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")
    actor.user.mfa_secret = secret
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="auth.mfa_enroll_started")
    db.commit()
    uri = f"otpauth://totp/TrustFarm:{actor.user.email}?secret={secret}&issuer=TrustFarm"
    return {"secret": secret, "otpauth_uri": uri, "next": "Verify a code to enable MFA"}


@router.post("/auth/mfa/verify")
def mfa_verify(body: dict, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    code = str(body.get("code", ""))
    if not actor.user.mfa_secret or not _verify_totp(actor.user.mfa_secret, code):
        raise HTTPException(400, "Invalid MFA code")
    actor.user.mfa_enabled = True
    recovery = [secrets.token_hex(4) for _ in range(8)]
    actor.user.mfa_recovery_hashes = [hash_token(x) for x in recovery]
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="auth.mfa_enabled")
    db.commit()
    return {"enabled": True, "recovery_codes": recovery, "note": "Store these single-use codes securely"}


@router.post("/auth/mfa/disable")
def mfa_disable(body: dict, actor: Actor = Depends(resolve_actor), db: Session = Depends(get_db)):
    if not verify_password(str(body.get("password", "")), actor.user.password_hash):
        raise HTTPException(401, "Password required")
    code = str(body.get("code", ""))
    if not _verify_totp(actor.user.mfa_secret or "", code):
        raise HTTPException(400, "Valid MFA code required")
    actor.user.mfa_enabled = False
    actor.user.mfa_secret = None
    actor.user.mfa_recovery_hashes = []
    audit(db, org_id=actor.org_id, actor_user_id=actor.user.id, action="auth.mfa_disabled")
    db.commit()
    return {"enabled": False}


@router.post("/auth/password-reset/request")
def password_reset_request(body: dict, request: Request, db: Session = Depends(get_db)):
    email = str(body.get("email", "")).lower().strip()
    user = db.scalar(select(User).where(User.email == email)) if email else None
    if user and user.status == "active":
        raw = secrets.token_urlsafe(32)
        db.add(PasswordResetToken(user_id=user.id, token_hash=hash_token(raw),
                                  expires_at=datetime.now(timezone.utc) + timedelta(minutes=30)))
        audit(db, org_id=None, actor_user_id=user.id, action="auth.password_reset_requested", request=request)
        db.commit()
        # Email delivery is an external dependency; the token is stored hashed and never returned in production.
    return {"ok": True, "message": "If the account exists, reset instructions have been prepared."}


@router.post("/auth/password-reset/confirm")
def password_reset_confirm(body: dict, request: Request, db: Session = Depends(get_db)):
    token = str(body.get("token", ""))
    new_password = str(body.get("new_password", ""))
    if len(new_password) < 10:
        raise HTTPException(400, "Password must be at least 10 characters")
    rec = db.scalar(select(PasswordResetToken).where(PasswordResetToken.token_hash == hash_token(token)))
    now = datetime.now(timezone.utc)
    if not rec or rec.used_at or rec.expires_at < now:
        raise HTTPException(400, "Invalid or expired reset token")
    user = db.get(User, rec.user_id)
    if not user:
        raise HTTPException(400, "Invalid reset token")
    set_context(db, user_id=user.id)
    user.password_hash = hash_password(new_password)
    rec.used_at = now
    revoke_all_sessions(db, user.id)
    audit(db, org_id=None, actor_user_id=user.id, action="auth.password_reset_completed", request=request)
    db.commit()
    return {"ok": True}


@router.post("/auth/invitations/accept")
def accept_invitation(body: dict, request: Request, db: Session = Depends(get_db)):
    raw = str(body.get("token", ""))
    password = str(body.get("password", ""))
    if len(password) < 10:
        raise HTTPException(400, "Password must be at least 10 characters")
    # Bootstrap lookup by single-use hashed token; then tenant context is set from the invitation, not input.
    set_context(db, platform=True)
    inv = db.scalar(select(Invitation).where(Invitation.token_hash == hash_token(raw)))
    if not inv:
        raise HTTPException(404, "Invitation not found")
    if inv.accepted_at or inv.expires_at < datetime.now(timezone.utc):
        raise HTTPException(400, "Invitation expired or already used")
    org = db.get(Organization, inv.org_id)
    if not org or org.status in ("suspended", "closed"):
        raise HTTPException(403, "Organisation is not active")
    set_context(db, org_id=inv.org_id, platform=False)
    email = inv.email.lower().strip()
    user = db.scalar(select(User).where(User.email == email))
    if not user:
        name = str(body.get("name") or email.split("@")[0]).strip()[:120]
        user = User(email=email, name=name, password_hash=hash_password(password),
                    role=legacy_role_for_membership(inv.role), status="active")
        db.add(user)
        db.flush()
    set_context(db, org_id=inv.org_id, user_id=user.id, platform=False)
    existing = db.scalar(select(Membership).where(Membership.org_id == inv.org_id, Membership.user_id == user.id))
    if existing:
        existing.role = inv.role
        existing.status = "active"
        existing.joined_at = datetime.now(timezone.utc)
        membership = existing
    else:
        membership = Membership(org_id=inv.org_id, user_id=user.id, role=inv.role, status="active",
                                invited_by=inv.created_by, joined_at=datetime.now(timezone.utc))
        db.add(membership)
        db.flush()
    for fid in (inv.farm_ids or []):
        farm = db.get(Farm, int(fid))
        if farm and farm.org_id == inv.org_id and not db.scalar(select(FarmAssignment).where(
                FarmAssignment.membership_id == membership.id, FarmAssignment.farm_id == farm.id)):
            db.add(FarmAssignment(org_id=inv.org_id, membership_id=membership.id, farm_id=farm.id))
    inv.accepted_at = datetime.now(timezone.utc)
    audit(db, org_id=inv.org_id, actor_user_id=user.id, action="invitation.accepted",
          resource_type="invitation", resource_id=str(inv.id), request=request)
    db.commit()
    return {"ok": True, "email": email, "org": {"id": org.id, "name": org.name, "slug": org.slug}, "role": inv.role}
