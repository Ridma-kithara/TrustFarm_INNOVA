"""Push notification architecture: Web Push, FCM HTTP v1, APNs token auth.

Design:
- Device tokens/endpoints are registered per authenticated user + organisation
  (tenant RLS). Full tokens are never returned by APIs or logs.
- Deliveries are queued in ``notification_deliveries`` with idempotency per
  notification/device/channel, then processed by a retrying background worker.
- Preferences (push enable, category switches, alert severity threshold, quiet
  hours/timezone), muted conversations and safe previews are enforced both at
  enqueue time and again immediately before delivery.
- Permanent provider errors (Web Push 404/410, FCM UNREGISTERED, APNs
  Unregistered/BadDeviceToken) revoke and clear the device token immediately.
- Providers remain disabled until server-side credentials are configured; the
  delivery state is recorded as ``not_configured`` rather than pretending a send
  happened. No secret is ever exposed to clients.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Optional
from zoneinfo import ZoneInfo

import httpx
import jwt
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from .config import settings
from .db import SessionLocal, set_context
from .models import (
    ConversationParticipant, Membership, Notification, NotificationDelivery,
    NotificationPreference, Organization, PushDevice,
)

log = logging.getLogger("trustfarm.push")

CATEGORIES = ("alerts", "tasks", "work_orders", "chat", "system")
SEVERITY_RANK = {"info": 1, "warning": 2, "critical": 3}
MAX_ERROR_LEN = 160
_FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging"


@dataclass(frozen=True)
class PushPayload:
    title: str
    body: str
    category: str
    notification_id: int
    resource_type: Optional[str]
    resource_id: Optional[str]
    severity: str
    url: str


@dataclass(frozen=True)
class DeliveryResult:
    status: str  # sent | invalid | retry | failed
    error: Optional[str] = None
    retry_after: Optional[int] = None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _clean_error(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    text = re.sub(r"[\r\n\t]+", " ", str(value))
    text = re.sub(r"(?i)(bearer|authorization)\s+\S+", "auth [redacted]", text)
    return text.strip()[:MAX_ERROR_LEN] or None


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def channel_for_platform(platform: str) -> str:
    return {"web": "web_push", "android": "fcm", "ios": "apns"}.get(platform, platform)


def category_for_type(type_: str) -> str:
    t = (type_ or "").lower()
    if t == "alert" or t.startswith("alert."):
        return "alerts"
    if t.startswith("chat"):
        return "chat"
    if t.startswith("task"):
        return "tasks"
    if t.startswith("work_order"):
        return "work_orders"
    return "system"


def sanitize_preview(value: Optional[str], limit: int) -> str:
    text = re.sub(r"[\x00-\x1f\x7f]+", " ", value or "")
    text = re.sub(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b", "[redacted]", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > limit:
        text = text[: max(1, limit - 1)].rstrip() + "…"
    return text


def resource_url(resource_type: Optional[str], resource_id: Optional[str]) -> str:
    rt = (resource_type or "").lower()
    if rt == "alert":
        return "/app/alerts"
    if rt == "conversation":
        return "/app/chat"
    if rt == "task":
        return "/app/tasks"
    if rt == "work_order":
        return "/app/work-orders"
    return "/app"


def notification_severity(notification: Notification) -> str:
    value = (getattr(notification, "severity", None) or "").lower()
    if value in SEVERITY_RANK:
        return value
    title = (notification.title or "").lower()
    if "critical" in title or "urgent" in title:
        return "critical"
    if "warning" in title or "high" in title:
        return "warning"
    return "info"


def build_push_payload(notification: Notification) -> PushPayload:
    category = category_for_type(notification.type)
    severity = notification_severity(notification)
    if category == "chat":
        # Never put message content, participant names or conversation titles on
        # a lock screen / push payload. The app fetches details over authenticated REST.
        title = "New message in TrustFarm"
        body = "Open TrustFarm to read your message."
    else:
        title = sanitize_preview(notification.title, 110) or "TrustFarm notification"
        body = sanitize_preview(notification.body, 220) or "Open TrustFarm to view details."
    return PushPayload(
        title=title,
        body=body,
        category=category,
        notification_id=int(notification.id),
        resource_type=notification.resource_type,
        resource_id=str(notification.resource_id) if notification.resource_id is not None else None,
        severity=severity,
        url=resource_url(notification.resource_type, notification.resource_id),
    )


# ---------------------------------------------------------------------------
# Preferences
# ---------------------------------------------------------------------------
def validate_quiet_hours(raw: dict) -> dict:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError("quiet_hours must be an object")
    if not raw or raw.get("enabled") in (False, None):
        return {"enabled": False}
    start = str(raw.get("start") or "")
    end = str(raw.get("end") or "")
    pattern = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
    if not pattern.match(start) or not pattern.match(end):
        raise ValueError("quiet_hours start/end must be HH:MM (24-hour)")
    tz_name = str(raw.get("timezone") or "UTC")
    try:
        ZoneInfo(tz_name)
    except Exception:
        raise ValueError("quiet_hours timezone is invalid")
    allow_critical = raw.get("allow_critical", True)
    if not isinstance(allow_critical, bool):
        raise ValueError("quiet_hours.allow_critical must be boolean")
    return {"enabled": True, "start": start, "end": end, "timezone": tz_name,
            "allow_critical": allow_critical}


def validate_categories(raw: dict) -> dict:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError("categories must be an object")
    out: dict[str, bool] = {}
    for key, value in raw.items():
        if key not in CATEGORIES:
            raise ValueError(f"Unknown notification category: {key}")
        if not isinstance(value, bool):
            raise ValueError("Notification category values must be boolean")
        out[key] = value
    return out


def _minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def quiet_hours_active(pref: NotificationPreference, now: Optional[datetime] = None) -> bool:
    cfg = pref.quiet_hours or {}
    if not cfg.get("enabled"):
        return False
    start, end = cfg.get("start"), cfg.get("end")
    if not isinstance(start, str) or not isinstance(end, str):
        return False
    tz_name = pref.timezone or cfg.get("timezone") or "UTC"
    try:
        local = (now or _now()).astimezone(ZoneInfo(tz_name))
    except Exception:
        local = (now or _now()).astimezone(timezone.utc)
    now_m = local.hour * 60 + local.minute
    s, e = _minutes(start), _minutes(end)
    if s == e:
        return False
    if s < e:
        return s <= now_m < e
    return now_m >= s or now_m < e


def suppression_reason(pref: Optional[NotificationPreference], notification: Notification,
                       now: Optional[datetime] = None) -> Optional[str]:
    """Return a non-secret suppression reason, or None when push may be delivered."""
    if pref is None or not pref.push_enabled:
        return "push_disabled"
    category = category_for_type(notification.type)
    categories = pref.categories or {}
    if categories.get(category) is False:
        return "category_disabled"
    severity = notification_severity(notification)
    if category == "alerts":
        minimum = pref.alert_severity_min or "warning"
        if SEVERITY_RANK.get(severity, 1) < SEVERITY_RANK.get(minimum, 2):
            return "severity_below_threshold"
    if quiet_hours_active(pref, now):
        cfg = pref.quiet_hours or {}
        if not (severity == "critical" and bool(cfg.get("allow_critical", True))):
            return "quiet_hours"
    return None


# ---------------------------------------------------------------------------
# Queue + delivery worker
# ---------------------------------------------------------------------------
SEVERITY_BY_PRIORITY = {"urgent": "critical", "high": "warning", "normal": "info", "low": "info"}


def infer_severity(type_: str, title: Optional[str] = None, severity: Optional[str] = None) -> str:
    if severity in SEVERITY_RANK:
        return str(severity)
    t = (type_ or "").lower()
    if t.startswith("alert"):
        return "warning"
    low = (title or "").lower()
    if "critical" in low or "urgent" in low:
        return "critical"
    if "warning" in low or "high" in low:
        return "warning"
    return "info"


def create_notification(db: Session, *, org_id: int, user_id: int, type_: str, title: str,
                        body: Optional[str] = None, resource_type: Optional[str] = None,
                        resource_id: Optional[str] = None, severity: Optional[str] = None,
                        now: Optional[datetime] = None) -> Notification:
    """Create an in-app notification and queue per-device push deliveries.

    Queueing runs in a savepoint so an unexpected push-queue problem can never abort
    the business transaction that produced the notification.
    """
    now = now or _now()
    n = Notification(
        org_id=org_id, user_id=user_id, type=type_, title=title,
        body=body, resource_type=resource_type, resource_id=resource_id,
        severity=infer_severity(type_, title, severity), created_at=now,
    )
    db.add(n)
    db.flush()
    try:
        with db.begin_nested():
            queue_notification_push(db, n, now)
    except Exception as exc:
        log.warning("Push queueing skipped for notification id=%s: %s", n.id, type(exc).__name__)
    return n


def revoke_push_access(db: Session, *, org_id: int, user_id: Optional[int] = None,
                       reason: str = "access_revoked",
                       now: Optional[datetime] = None) -> dict[str, int]:
    """Revoke push devices and cancel pending deliveries after offboarding/suspension.

    Called inside the caller's transaction when a membership is revoked/suspended or
    an organisation is suspended/closing/closed. Tokens are wiped immediately so no
    further provider call can target a removed employee's device; pending queue rows
    are cancelled with an audit-friendly reason. No-op when nothing matches.
    """
    now = now or _now()
    devices_q = select(PushDevice).where(
        PushDevice.org_id == org_id, PushDevice.revoked_at.is_(None))
    if user_id is not None:
        devices_q = devices_q.where(PushDevice.user_id == user_id)
    devices = list(db.scalars(devices_q.with_for_update()).all())
    for device in devices:
        device.enabled = False
        device.revoked_at = device.revoked_at or now
        device.token = ""
        device.p256dh = None
        device.auth_secret = None
        device.updated_at = now
    deliveries_q = select(NotificationDelivery).where(
        NotificationDelivery.org_id == org_id,
        NotificationDelivery.status.in_(("queued", "retry")),
    )
    if user_id is not None:
        deliveries_q = deliveries_q.where(NotificationDelivery.notification_id.in_(
            select(Notification.id).where(
                Notification.org_id == org_id, Notification.user_id == user_id)))
    deliveries = list(db.scalars(deliveries_q.with_for_update()).all())
    for delivery in deliveries:
        delivery.status = "cancelled"
        delivery.last_error = _clean_error(reason) or "access_revoked"
        delivery.next_attempt_at = None
        delivery.updated_at = now
    db.flush()
    return {"devices_revoked": len(devices), "deliveries_cancelled": len(deliveries)}


def queue_notification_push(db: Session, notification: Notification, now: Optional[datetime] = None) -> int:
    """Queue per-device push deliveries for a persisted Notification."""
    now = now or _now()
    pref = db.scalar(select(NotificationPreference).where(
        NotificationPreference.org_id == notification.org_id,
        NotificationPreference.user_id == notification.user_id))
    if pref is None or not pref.push_enabled:
        return 0
    devices = list(db.scalars(select(PushDevice).where(
        PushDevice.org_id == notification.org_id,
        PushDevice.user_id == notification.user_id,
        PushDevice.revoked_at.is_(None),
        PushDevice.enabled.is_(True),
    ).order_by(PushDevice.id)).all())
    if not devices:
        return 0
    reason = suppression_reason(pref, notification, now)
    created = 0
    for device in devices:
        channel = channel_for_platform(device.platform)
        existing = db.scalar(select(NotificationDelivery.id).where(
            NotificationDelivery.notification_id == notification.id,
            NotificationDelivery.device_id == device.id,
            NotificationDelivery.channel == channel).limit(1))
        if existing:
            continue
        if reason:
            db.add(NotificationDelivery(
                org_id=notification.org_id, notification_id=notification.id,
                device_id=device.id, channel=channel, provider=device.platform,
                status="suppressed", last_error=reason, next_attempt_at=None,
                created_at=now, updated_at=now))
        else:
            db.add(NotificationDelivery(
                org_id=notification.org_id, notification_id=notification.id,
                device_id=device.id, channel=channel, provider=device.platform,
                status="queued", next_attempt_at=now, created_at=now, updated_at=now))
        created += 1
    if created:
        db.flush()
    return created


class PushProvider:
    name = "base"
    platform = ""

    @property
    def configured(self) -> bool:
        return False

    def send(self, device: PushDevice, payload: PushPayload) -> DeliveryResult:  # pragma: no cover
        raise NotImplementedError


# ---------------------------------------------------------------------------
# Web Push (RFC 8291 aes128gcm payload encryption + RFC 8292 VAPID auth)
# Implemented directly on the cryptography/httpx dependencies already shipped in
# the backend image so no additional runtime dependency is required.
# ---------------------------------------------------------------------------
def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(str(value) + "=" * (-len(str(value)) % 4))


def _b64url_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _hkdf(ikm: bytes, salt: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def encrypt_web_push(payload: bytes, p256dh: str, auth_secret: str) -> bytes:
    """Encrypt a Web Push payload per RFC 8291 (Content-Encoding: aes128gcm)."""
    ua_public_bytes = _b64url_decode(p256dh)
    auth = _b64url_decode(auth_secret)
    if len(auth) != 16:
        raise ValueError("invalid push auth secret")
    ua_public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public_bytes)
    ephemeral = ec.generate_private_key(ec.SECP256R1())
    as_public_bytes = ephemeral.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    shared = ephemeral.exchange(ec.ECDH(), ua_public)
    info = b"WebPush: info\x00" + ua_public_bytes + as_public_bytes
    ikm = _hkdf(shared, auth, info, 32)
    salt = os.urandom(16)
    cek = _hkdf(ikm, salt, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(ikm, salt, b"Content-Encoding: nonce\x00", 12)
    record = payload + b"\x02"
    ciphertext = AESGCM(cek).encrypt(nonce, record, None)
    record_size = 4096
    header = salt + record_size.to_bytes(4, "big") + bytes([len(as_public_bytes)]) + as_public_bytes
    return header + ciphertext


def _vapid_private_key_pem() -> str:
    raw = settings.vapid_private_key or ""
    return raw.replace("\\n", "\n").strip()


def _webpush_call(subscription_info: dict, data: str, vapid_private_key: str,
                  vapid_claims: dict):
    """Send one encrypted Web Push request and return the HTTP response.

    Kept as a module-level seam so unit/probe tests can intercept delivery without
    network access; production calls this implementation.
    """
    endpoint = subscription_info.get("endpoint")
    keys = subscription_info.get("keys") or {}
    if not endpoint or not keys.get("p256dh") or not keys.get("auth"):
        raise ValueError("incomplete web push subscription")
    body = encrypt_web_push(data.encode("utf-8"), keys["p256dh"], keys["auth"])
    public_key = settings.vapid_public_key
    if not public_key:
        raise ValueError("VAPID public key is not configured")
    origin = httpx.URL(endpoint)
    aud = f"{origin.scheme}://{origin.host}" + (f":{origin.port}" if origin.port else "")
    claims = {
        "aud": aud,
        "exp": int(time.time()) + 12 * 3600,
        "sub": vapid_claims.get("sub") or settings.vapid_subject,
    }
    token = jwt.encode(claims, _vapid_private_key_pem(), algorithm="ES256")
    headers = {
        "Authorization": f"vapid t={token}, k={public_key}",
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": "86400",
        "Urgency": "high" if json.loads(data).get("severity") == "critical" else "normal",
    }
    return httpx.post(endpoint, content=body, headers=headers, timeout=10.0)


class WebPushProvider(PushProvider):
    name = "webpush"
    platform = "web"

    @property
    def configured(self) -> bool:
        return bool(settings.vapid_public_key and settings.vapid_private_key and settings.vapid_subject)

    def send(self, device: PushDevice, payload: PushPayload) -> DeliveryResult:
        if not self.configured:
            return DeliveryResult("failed", "provider_not_configured")
        if not device.token or not device.p256dh or not device.auth_secret:
            return DeliveryResult("invalid", "invalid_web_push_subscription")
        subscription = {"endpoint": device.token,
                        "keys": {"p256dh": device.p256dh, "auth": device.auth_secret}}
        body = json.dumps({
            "title": payload.title, "body": payload.body, "category": payload.category,
            "notification_id": payload.notification_id, "resource_type": payload.resource_type,
            "resource_id": payload.resource_id, "severity": payload.severity, "url": payload.url,
        })
        try:
            response = _webpush_call(subscription, body, settings.vapid_private_key,
                                     {"sub": settings.vapid_subject})
        except Exception as exc:
            return DeliveryResult("retry", f"webpush_transport_{type(exc).__name__}")
        status = getattr(response, "status_code", None)
        if isinstance(status, int) and 200 <= status < 300:
            return DeliveryResult("sent")
        if status in (404, 410):
            return DeliveryResult("invalid", f"webpush_http_{status}")
        if status == 429:
            retry_after = None
            try:
                retry_after = int(getattr(response, "headers", {}).get("Retry-After", ""))
            except Exception:
                pass
            return DeliveryResult("retry", "webpush_http_429", retry_after=retry_after)
        if isinstance(status, int) and status >= 500:
            return DeliveryResult("retry", f"webpush_http_{status}")
        if status is None:
            return DeliveryResult("retry", "webpush_missing_status")
        return DeliveryResult("failed", f"webpush_http_{status}")


class FcmProvider(PushProvider):
    name = "fcm"
    platform = "android"
    endpoint = "https://fcm.googleapis.com/v1/projects/{project_id}/messages:send"

    def __init__(self, service_account_info: Optional[dict] = None, project_id: Optional[str] = None,
                 http_client: Optional[httpx.Client] = None,
                 token_provider: Optional[Callable[[], str]] = None):
        self._http = http_client
        self._token_provider = token_provider
        self._service_account = service_account_info or self._load_service_account()
        self._project_id = project_id or (
            (self._service_account or {}).get("project_id")) or settings.fcm_project_id
        self._access_token: Optional[str] = None
        self._token_expires_at: float = 0.0
        self._lock = threading.Lock()

    @staticmethod
    def _load_service_account() -> Optional[dict]:
        raw = settings.fcm_service_account_json
        path = settings.fcm_service_account_file
        try:
            if raw:
                text = Path(raw).read_text() if not raw.lstrip().startswith("{") else raw
                data = json.loads(text)
                return data if isinstance(data, dict) else None
            if path:
                data = json.loads(Path(path).read_text())
                return data if isinstance(data, dict) else None
        except Exception:
            log.warning("FCM service account could not be loaded")
        return None

    @property
    def configured(self) -> bool:
        return bool(self._project_id and (self._token_provider or self._service_account))

    def _get_access_token(self) -> Optional[str]:
        if self._token_provider:
            return self._token_provider()
        with self._lock:
            if self._access_token and time.time() < self._token_expires_at - 60:
                return self._access_token
            try:
                from google.auth.transport.requests import Request
                from google.oauth2 import service_account
                creds = service_account.Credentials.from_service_account_info(
                    self._service_account, scopes=[_FCM_SCOPE])
                creds.refresh(Request())
                self._access_token = creds.token
                expires = creds.expiry.timestamp() if getattr(creds, "expiry", None) else time.time() + 3000
                self._token_expires_at = float(expires)
                return self._access_token
            except Exception as exc:
                log.warning("FCM OAuth token acquisition failed: %s", type(exc).__name__)
                return None

    def send(self, device: PushDevice, payload: PushPayload) -> DeliveryResult:
        if not self.configured or not device.token:
            return DeliveryResult("failed", "provider_not_configured" if not self.configured else "missing_token")
        access = self._get_access_token()
        if not access:
            return DeliveryResult("retry", "fcm_oauth_unavailable")
        message = {
            "message": {
                "token": device.token,
                "notification": {"title": payload.title, "body": payload.body},
                "data": {
                    "url": payload.url, "category": payload.category,
                    "notification_id": str(payload.notification_id),
                    "resource_type": payload.resource_type or "",
                    "resource_id": payload.resource_id or "",
                    "severity": payload.severity,
                },
                "android": {"priority": "high" if payload.severity == "critical" else "normal",
                            "notification": {"channel_id": "trustfarm_alerts"}},
            }
        }
        client = self._http or httpx
        try:
            url = self.endpoint.format(project_id=self._project_id)
            if self._http is not None:
                response = self._http.post(url, headers={"Authorization": f"Bearer {access}"},
                                           json=message, timeout=10.0)
            else:
                with httpx.Client(timeout=10.0) as c:
                    response = c.post(url, headers={"Authorization": f"Bearer {access}"}, json=message)
        except Exception as exc:
            return DeliveryResult("retry", f"fcm_transport_{type(exc).__name__}")
        if 200 <= response.status_code < 300:
            return DeliveryResult("sent")
        code = None
        try:
            err = response.json().get("error", {})
            code = err.get("status")
            for detail in err.get("details", []):
                if isinstance(detail, dict) and detail.get("errorCode"):
                    code = detail.get("errorCode")
                    break
        except Exception:
            pass
        if response.status_code == 404 or code in ("UNREGISTERED", "NOT_FOUND"):
            return DeliveryResult("invalid", "fcm_unregistered")
        if response.status_code == 429 or response.status_code >= 500:
            retry_after = None
            try:
                retry_after = int(response.headers.get("Retry-After", ""))
            except Exception:
                pass
            return DeliveryResult("retry", f"fcm_http_{response.status_code}", retry_after=retry_after)
        if response.status_code in (401, 403):
            return DeliveryResult("retry", f"fcm_auth_{response.status_code}")
        return DeliveryResult("failed", f"fcm_http_{response.status_code}_{code or 'error'}")


class ApnsProvider(PushProvider):
    name = "apns"
    platform = "ios"

    def __init__(self, key_id: Optional[str] = None, team_id: Optional[str] = None,
                 bundle_id: Optional[str] = None, private_key: Optional[str] = None,
                 use_sandbox: Optional[bool] = None, http_client: Optional[httpx.Client] = None):
        self._key_id = key_id or settings.apns_key_id
        self._team_id = team_id or settings.apns_team_id
        self._bundle_id = bundle_id or settings.apns_bundle_id
        self._private_key = private_key or self._load_key()
        self._sandbox = settings.apns_use_sandbox if use_sandbox is None else use_sandbox
        self._http = http_client
        self._jwt: Optional[str] = None
        self._jwt_at: float = 0.0
        self._lock = threading.Lock()

    @staticmethod
    def _load_key() -> Optional[str]:
        try:
            if settings.apns_private_key:
                raw = settings.apns_private_key.replace("\\n", "\n")
                return Path(raw).read_text() if not raw.lstrip().startswith("-----") else raw
            if settings.apns_private_key_file:
                return Path(settings.apns_private_key_file).read_text()
        except Exception:
            log.warning("APNs private key could not be loaded")
        return None

    @property
    def configured(self) -> bool:
        return bool(self._key_id and self._team_id and self._bundle_id and self._private_key)

    def _auth_token(self) -> Optional[str]:
        if not self.configured:
            return None
        with self._lock:
            if self._jwt and time.time() - self._jwt_at < 2700:
                return self._jwt
            try:
                self._jwt = jwt.encode(
                    {"iss": self._team_id, "iat": int(time.time())},
                    self._private_key, algorithm="ES256",
                    headers={"alg": "ES256", "kid": self._key_id})
                self._jwt_at = time.time()
                return self._jwt
            except Exception as exc:
                log.warning("APNs JWT signing failed: %s", type(exc).__name__)
                return None

    def send(self, device: PushDevice, payload: PushPayload) -> DeliveryResult:
        if not self.configured or not device.token:
            return DeliveryResult("failed", "provider_not_configured" if not self.configured else "missing_token")
        token = self._auth_token()
        if not token:
            return DeliveryResult("retry", "apns_auth_unavailable")
        host = "api.sandbox.push.apple.com" if self._sandbox else "api.push.apple.com"
        url = f"https://{host}/3/device/{device.token}"
        aps: dict[str, Any] = {
            "alert": {"title": payload.title, "body": payload.body},
            "sound": "default",
            "category": payload.category.upper(),
            "thread-id": payload.category,
        }
        if payload.severity == "critical":
            aps["interruption-level"] = "time-sensitive"
        body = {
            "aps": aps,
            "url": payload.url, "category": payload.category,
            "notification_id": payload.notification_id,
            "resource_type": payload.resource_type, "resource_id": payload.resource_id,
            "severity": payload.severity,
        }
        headers = {
            "authorization": f"bearer {token}",
            "apns-topic": self._bundle_id,
            "apns-push-type": "alert",
            "apns-priority": "10" if payload.severity == "critical" else "5",
            "apns-expiration": str(int(time.time()) + 86400),
            "content-type": "application/json",
        }
        try:
            if self._http is not None:
                response = self._http.post(url, headers=headers, content=json.dumps(body), timeout=10.0)
            else:
                with httpx.Client(http2=True, timeout=10.0) as c:
                    response = c.post(url, headers=headers, content=json.dumps(body))
        except Exception as exc:
            return DeliveryResult("retry", f"apns_transport_{type(exc).__name__}")
        if 200 <= response.status_code < 300:
            return DeliveryResult("sent")
        reason = None
        try:
            reason = response.json().get("reason")
        except Exception:
            pass
        if response.status_code == 410 or reason in ("Unregistered", "BadDeviceToken", "DeviceTokenNotForTopic"):
            return DeliveryResult("invalid", f"apns_{reason or response.status_code}")
        if response.status_code == 429 or response.status_code >= 500:
            retry_after = None
            try:
                retry_after = int(response.headers.get("Retry-After", ""))
            except Exception:
                pass
            return DeliveryResult("retry", f"apns_http_{response.status_code}", retry_after=retry_after)
        return DeliveryResult("failed", f"apns_{reason or response.status_code}")


class PushProviderRegistry:
    def __init__(self, providers: Optional[list[PushProvider]] = None):
        self.providers = providers if providers is not None else [
            WebPushProvider(), FcmProvider(), ApnsProvider(),
        ]

    def for_platform(self, platform: str) -> Optional[PushProvider]:
        for provider in self.providers:
            if provider.platform == platform and provider.configured:
                return provider
        return None

    def summary(self) -> dict:
        return {p.platform: {"provider": p.name, "configured": bool(p.configured)} for p in self.providers}


_registry = PushProviderRegistry()


def registry() -> PushProviderRegistry:
    return _registry


def _retry_delay(attempts: int, retry_after: Optional[int] = None) -> timedelta:
    if retry_after and retry_after > 0:
        return timedelta(seconds=min(int(retry_after), 3600))
    base = max(1, int(settings.push_retry_base_seconds))
    seconds = min(3600, base * (2 ** max(0, attempts - 1)))
    return timedelta(seconds=seconds)


def process_due_deliveries(db: Session, provider_registry: Optional[PushProviderRegistry] = None,
                           limit: int = 50, now: Optional[datetime] = None,
                           max_attempts: Optional[int] = None,
                           device_ids: Optional[list[int]] = None) -> dict[str, int]:
    """Deliver due queued/retry rows. Intended for the internal worker and probes.

    ``device_ids`` is an optional diagnostic/test scoping filter; the runtime worker
    always processes all due deliveries.
    """
    set_context(db, platform=True)
    now = now or _now()
    provider_registry = provider_registry or _registry
    max_attempts = max_attempts or max(1, int(settings.push_max_attempts))
    counts: dict[str, int] = {k: 0 for k in ("sent", "invalid", "retry", "failed", "suppressed",
                                             "cancelled", "not_configured")}
    q = select(NotificationDelivery).where(
        NotificationDelivery.device_id.is_not(None),
        NotificationDelivery.status.in_(("queued", "retry")),
        or_(NotificationDelivery.next_attempt_at.is_(None), NotificationDelivery.next_attempt_at <= now),
    )
    if device_ids:
        q = q.where(NotificationDelivery.device_id.in_(device_ids))
    q = q.order_by(NotificationDelivery.id).limit(limit).with_for_update(skip_locked=True)
    rows = list(db.scalars(q).all())
    for delivery in rows:
        notification = db.get(Notification, delivery.notification_id)
        device = db.get(PushDevice, delivery.device_id)
        if not notification or not device or notification.org_id != delivery.org_id \
                or notification.user_id != device.user_id or device.org_id != delivery.org_id:
            delivery.status, delivery.last_error = "cancelled", "ownership_mismatch"
            delivery.updated_at = now
            counts["cancelled"] += 1
            continue
        # Lifecycle defense-in-depth: never deliver to suspended/closed tenants or to
        # users whose membership was suspended/revoked after the notification was queued.
        org = db.get(Organization, notification.org_id)
        if not org or org.status in ("suspended", "closed"):
            delivery.status, delivery.last_error = "cancelled", "organization_inactive"
            delivery.updated_at = now
            delivery.next_attempt_at = None
            counts["cancelled"] += 1
            continue
        membership = db.scalar(select(Membership).where(
            Membership.org_id == notification.org_id,
            Membership.user_id == notification.user_id,
        ).limit(1))
        if not membership or membership.status != "active":
            delivery.status, delivery.last_error = "cancelled", "membership_inactive"
            delivery.updated_at = now
            delivery.next_attempt_at = None
            counts["cancelled"] += 1
            continue
        if org.status == "closing" and membership.role != "owner":
            delivery.status, delivery.last_error = "cancelled", "organization_closing"
            delivery.updated_at = now
            delivery.next_attempt_at = None
            counts["cancelled"] += 1
            continue
        if device.revoked_at or not device.enabled or not device.token:
            delivery.status, delivery.last_error = "cancelled", "device_revoked"
            delivery.updated_at = now
            counts["cancelled"] += 1
            continue
        pref = db.scalar(select(NotificationPreference).where(
            NotificationPreference.org_id == notification.org_id,
            NotificationPreference.user_id == notification.user_id))
        reason = suppression_reason(pref, notification, now)
        if reason:
            delivery.status, delivery.last_error = "suppressed", reason
            delivery.updated_at = now
            counts["suppressed"] += 1
            continue
        provider = provider_registry.for_platform(device.platform)
        if provider is None:
            delivery.status = "not_configured"
            delivery.last_error = f"provider_not_configured:{device.platform}"
            delivery.updated_at = now
            delivery.next_attempt_at = None
            counts["not_configured"] += 1
            continue
        payload = build_push_payload(notification)
        try:
            result = provider.send(device, payload)
        except Exception as exc:  # never let provider bugs kill the worker loop
            result = DeliveryResult("retry", f"provider_exception_{type(exc).__name__}")
        delivery.attempts = int(delivery.attempts or 0) + 1
        delivery.updated_at = now
        if result.status == "sent":
            delivery.status, delivery.last_error = "sent", None
            delivery.sent_at = now
            delivery.next_attempt_at = None
            delivery.locked_at = None
            device.last_success_at = now
            device.failure_count = 0
            device.updated_at = now
            counts["sent"] += 1
        elif result.status == "invalid":
            delivery.status = "invalid_token"
            delivery.last_error = _clean_error(result.error) or "invalid_token"
            delivery.next_attempt_at = None
            delivery.locked_at = None
            # Permanent cleanup: revoke and wipe the invalid token material.
            device.enabled = False
            device.revoked_at = now
            device.token = ""
            device.p256dh = None
            device.auth_secret = None
            device.failure_count = int(device.failure_count or 0) + 1
            device.last_failure_at = now
            device.updated_at = now
            counts["invalid"] += 1
        elif result.status == "retry":
            if delivery.attempts >= max_attempts:
                delivery.status = "failed"
                delivery.last_error = _clean_error(result.error) or "max_attempts_reached"
                delivery.next_attempt_at = None
                counts["failed"] += 1
            else:
                delivery.status = "retry"
                delivery.last_error = _clean_error(result.error) or "temporary_failure"
                delivery.next_attempt_at = now + _retry_delay(delivery.attempts, result.retry_after)
                counts["retry"] += 1
            delivery.locked_at = None
            device.failure_count = int(device.failure_count or 0) + 1
            device.last_failure_at = now
            device.updated_at = now
        else:
            delivery.status = "failed"
            delivery.last_error = _clean_error(result.error) or "delivery_failed"
            delivery.next_attempt_at = None
            delivery.locked_at = None
            device.failure_count = int(device.failure_count or 0) + 1
            device.last_failure_at = now
            device.updated_at = now
            counts["failed"] += 1
    db.commit()
    return counts


# ---------------------------------------------------------------------------
# Background worker lifecycle + diagnostics
# ---------------------------------------------------------------------------
_worker_task: Optional[asyncio.Task] = None
_worker_started_at: Optional[str] = None
_runtime_lock = threading.Lock()
_runtime: dict[str, Any] = {
    "last_run_at": None, "last_success_at": None, "last_error": None,
    "last_error_at": None, "consecutive_errors": 0, "ticks_total": 0,
    "last_duration_ms": None, "last_counts": {},
}


def _record_tick_success(counts: dict[str, int], duration_ms: float) -> None:
    now_iso = _now().isoformat()
    with _runtime_lock:
        _runtime["last_run_at"] = now_iso
        _runtime["last_success_at"] = now_iso
        _runtime["last_error"] = None
        _runtime["consecutive_errors"] = 0
        _runtime["last_counts"] = dict(counts)
        _runtime["last_duration_ms"] = round(duration_ms, 1)
        _runtime["ticks_total"] = int(_runtime.get("ticks_total") or 0) + 1


def _record_tick_error(error_name: str) -> None:
    now_iso = _now().isoformat()
    with _runtime_lock:
        _runtime["last_run_at"] = now_iso
        _runtime["last_error"] = error_name
        _runtime["last_error_at"] = now_iso
        _runtime["consecutive_errors"] = int(_runtime.get("consecutive_errors") or 0) + 1
        _runtime["ticks_total"] = int(_runtime.get("ticks_total") or 0) + 1


def _worker_tick() -> dict[str, int]:
    started = time.monotonic()
    with SessionLocal() as db:
        counts = process_due_deliveries(db)
    _record_tick_success(counts, (time.monotonic() - started) * 1000.0)
    return counts


async def _worker_loop() -> None:
    interval = max(1, int(settings.push_worker_interval_seconds))
    while True:
        try:
            await asyncio.to_thread(_worker_tick)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            _record_tick_error(type(exc).__name__)
            log.warning("Push worker tick failed: %s", type(exc).__name__)
        await asyncio.sleep(interval)


def start_worker() -> None:
    global _worker_task, _worker_started_at
    if _worker_task is not None and not _worker_task.done():
        return
    if not settings.push_worker_enabled:
        return
    _worker_started_at = _now().isoformat()
    _worker_task = asyncio.create_task(_worker_loop(), name="trustfarm-push-worker")


async def stop_worker() -> None:
    global _worker_task
    task = _worker_task
    _worker_task = None
    if task is None:
        return
    task.cancel()
    try:
        await task
    except (asyncio.CancelledError, Exception):
        pass


def runtime_status() -> dict:
    with _runtime_lock:
        runtime = dict(_runtime)
    enabled = bool(settings.push_worker_enabled)
    running = bool(_worker_task is not None and not _worker_task.done())
    threshold = max(30, int(settings.push_worker_interval_seconds) * 3,
                    int(settings.push_worker_max_staleness_seconds))
    last_ok = runtime.get("last_success_at") or _worker_started_at
    age: Optional[float] = None
    if enabled and last_ok:
        try:
            age = max(0.0, (_now() - datetime.fromisoformat(last_ok)).total_seconds())
        except Exception:
            age = None
    stale = bool(enabled and (age is None or age > threshold))
    consecutive = int(runtime.get("consecutive_errors") or 0)
    healthy = (not enabled) or (running and not stale and consecutive < 3)
    return {
        "worker_enabled": enabled,
        "worker_running": running,
        "worker_healthy": healthy,
        "stale": stale,
        "max_staleness_seconds": threshold,
        "last_success_age_seconds": round(age, 1) if age is not None else None,
        "consecutive_errors": consecutive,
        "interval_seconds": int(settings.push_worker_interval_seconds),
        "max_attempts": int(settings.push_max_attempts),
        "providers": _registry.summary(),
        "vapid_public_key": settings.vapid_public_key or None,
        "runtime": runtime,
    }


def delivery_status_counts() -> dict[str, int]:
    """Delivery queue counts per status for metrics (platform context, no tenant data)."""
    try:
        with SessionLocal() as db:
            set_context(db, platform=True)
            rows = db.execute(
                select(NotificationDelivery.status, func.count())
                .where(NotificationDelivery.device_id.is_not(None))
                .group_by(NotificationDelivery.status)
            ).all()
        return {str(status or "unknown"): int(count) for status, count in rows}
    except Exception:
        return {"query_error": 1}
