"""Container-side push delivery state-machine probe against the live database.

Invoked by communication_test.py with a QA org/user id. Creates synthetic push
devices/notifications in a future-dated window so the live worker never races
the probe, drives push.process_due_deliveries with fake providers, verifies each
delivery state, then removes every synthetic row and restores preferences.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import traceback
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select

from app import push
from app.db import SessionLocal, set_context
from app.models import (
    Membership, Notification, NotificationDelivery, NotificationPreference,
    Organization, PushDevice,
)

cfg = json.loads(sys.argv[1])
ORG = int(cfg["org_id"])
USER = int(cfg["user_id"])
OTHER = int(cfg["other_user_id"])
BASE = datetime(2099, 1, 15, 12, 0, tzinfo=timezone.utc)
LATE = datetime(2099, 1, 15, 23, 30, tzinfo=timezone.utc)


def new_db():
    db = SessionLocal()
    set_context(db, platform=True)
    return db


def b64(n: int) -> str:
    return base64.urlsafe_b64encode(os.urandom(n)).decode().rstrip("=")


created_devices: list[int] = []
created_notifs: list[int] = []


def make_device(platform: str, name: str) -> int:
    db = new_db()
    try:
        token = ("https://push.example.invalid/probe/" + uuid.uuid4().hex) if platform == "web" else ("probe_" + uuid.uuid4().hex)
        now = push._now()
        d = PushDevice(
            org_id=ORG, user_id=USER, platform=platform, token=token,
            token_hash=push.token_hash(token),
            p256dh=b64(65) if platform == "web" else None,
            auth_secret=b64(16) if platform == "web" else None,
            device_name=name, enabled=True, failure_count=0,
            last_seen_at=now, created_at=now, updated_at=now,
        )
        db.add(d)
        db.commit()
        did = int(d.id)
        created_devices.append(did)
        return did
    finally:
        db.close()


def activate_only(device_id: int) -> None:
    """Keep exactly one synthetic device enabled so each scenario targets one row."""
    db = new_db()
    try:
        for d in db.scalars(select(PushDevice).where(PushDevice.id.in_(created_devices))).all():
            if d.revoked_at is None:
                d.enabled = (int(d.id) == int(device_id))
                d.updated_at = push._now()
        db.commit()
    finally:
        db.close()


def get_device(device_id: int) -> PushDevice:
    db = new_db()
    try:
        return db.get(PushDevice, device_id)
    finally:
        db.close()


def set_pref(**fields) -> None:
    db = new_db()
    try:
        p = db.scalar(select(NotificationPreference).where(
            NotificationPreference.org_id == ORG, NotificationPreference.user_id == USER))
        if p is None:
            p = NotificationPreference(org_id=ORG, user_id=USER)
            db.add(p)
        defaults = dict(
            alert_severity_min="info", push_enabled=True, email_enabled=False, sms_enabled=False,
            categories={"alerts": True, "tasks": True, "work_orders": True, "chat": True, "system": True},
            timezone="UTC", quiet_hours={"enabled": False},
        )
        defaults.update(fields)
        for k, v in defaults.items():
            setattr(p, k, v)
        p.updated_at = push._now()
        db.commit()
    finally:
        db.close()


def make_notif(type_: str, title: str, body: str, severity: str, now: datetime,
               resource_type: str | None = None, resource_id: str | None = None) -> int:
    db = new_db()
    try:
        n = push.create_notification(db, org_id=ORG, user_id=USER, type_=type_, title=title,
                                     body=body, severity=severity, now=now,
                                     resource_type=resource_type, resource_id=resource_id)
        nid = int(n.id)
        db.commit()
        created_notifs.append(nid)
        return nid
    finally:
        db.close()


def deliv(notif_id: int, device_id: int) -> list[dict]:
    db = new_db()
    try:
        rows = db.scalars(select(NotificationDelivery).where(
            NotificationDelivery.notification_id == notif_id,
            NotificationDelivery.device_id == device_id)).all()
        return [{"id": int(r.id), "status": r.status, "attempts": int(r.attempts or 0),
                 "last_error": r.last_error, "channel": r.channel, "provider": r.provider,
                 "next_attempt_at": r.next_attempt_at, "sent_at": r.sent_at,
                 "updated_at": r.updated_at} for r in rows]
    finally:
        db.close()


def process(provider, now: datetime, max_attempts: int | None = None) -> dict:
    db = new_db()
    try:
        return push.process_due_deliveries(
            db, push.PushProviderRegistry([provider] if provider is not None else []),
            now=now, max_attempts=max_attempts, device_ids=created_devices)
    finally:
        db.close()


class FakeProvider(push.PushProvider):
    name = "fake_web"
    platform = "web"

    def __init__(self, results=None):
        self.results = list(results or [])
        self.calls = []

    @property
    def configured(self) -> bool:
        return True

    def send(self, device, payload):
        self.calls.append((int(device.id), payload))
        if self.results:
            return self.results.pop(0)
        return push.DeliveryResult("sent")


def main() -> dict:
    out = {}
    db = new_db()
    try:
        snap = db.scalar(select(NotificationPreference).where(
            NotificationPreference.org_id == ORG, NotificationPreference.user_id == USER))
        snap_data = None
        if snap is not None:
            snap_data = {c: getattr(snap, c) for c in (
                "alert_severity_min", "quiet_hours", "email_enabled", "push_enabled",
                "sms_enabled", "categories", "timezone")}
        mem_snap = db.scalar(select(Membership).where(
            Membership.org_id == ORG, Membership.user_id == USER))
        mem_status_snap = mem_snap.status if mem_snap is not None else None
        org_snap = db.get(Organization, ORG)
        org_status_snap = org_snap.status if org_snap is not None else None
    finally:
        db.close()

    try:
        set_pref()
        d_web = make_device("web", "probe web")
        activate_only(d_web)
        # A. Successful delivery with chat safe-preview guarantee + queue idempotency.
        p1 = FakeProvider([push.DeliveryResult("sent")])
        n1 = make_notif("chat.mention", "Alice in direct message",
                        "Ping me at secret@example.com about the pump", "info", BASE,
                        resource_type="conversation", resource_id="1")
        res = process(p1, BASE)
        assert res["sent"] >= 1, res
        row = deliv(n1, d_web)[0]
        assert row["status"] == "sent" and row["sent_at"] and row["channel"] == "web_push", row
        assert row["provider"] == "web"
        assert get_device(d_web).last_success_at is not None
        payload = p1.calls[-1][1]
        assert payload.title == "New message in TrustFarm", payload
        assert payload.body == "Open TrustFarm to read your message.", payload
        assert payload.url == "/app/chat" and payload.category == "chat"
        assert "secret" not in (payload.title + payload.body)
        db = new_db()
        try:
            n_ent = db.get(Notification, n1)
            assert push.queue_notification_push(db, n_ent, BASE) == 0, "queueing must be idempotent"
        finally:
            db.close()
        out["sent_safe_preview"] = True

        # B. Unconfigured native provider records not_configured (never fakes a send).
        d_and = make_device("android", "probe android")
        activate_only(d_and)
        n2 = make_notif("task_assigned", "Task assigned", "Review field", "warning", BASE)
        res = process(FakeProvider(), BASE)
        row = deliv(n2, d_and)[0]
        assert res["not_configured"] >= 1 and row["status"] == "not_configured", (res, row)
        assert row["last_error"] == "provider_not_configured:android", row
        assert get_device(d_and).revoked_at is None, "missing credentials must not revoke a device"
        out["unconfigured_honest_state"] = True

        # C. Category suppression.
        activate_only(d_web)
        set_pref(categories={"alerts": True, "tasks": True, "work_orders": True, "chat": False, "system": True})
        n3 = make_notif("chat.direct", "Bob", "hello", "info", BASE)
        row = deliv(n3, d_web)[0]
        assert row["status"] == "suppressed" and row["last_error"] == "category_disabled", row
        out["category_suppression"] = True

        # D. Quiet hours/timezone with critical breakthrough policy.
        activate_only(d_web)
        set_pref(quiet_hours={"enabled": True, "start": "22:00", "end": "06:00",
                              "timezone": "UTC", "allow_critical": True})
        n4 = make_notif("alert", "Warning farm alert", "soil low", "warning", LATE)
        assert deliv(n4, d_web)[0]["last_error"] == "quiet_hours"
        n5 = make_notif("alert", "Critical farm alert", "pump failure", "critical", LATE)
        assert deliv(n5, d_web)[0]["status"] == "queued"
        p2 = FakeProvider([push.DeliveryResult("sent")])
        res = process(p2, LATE)
        row = deliv(n5, d_web)[0]
        assert res["sent"] >= 1 and row["status"] == "sent", (res, row)
        assert p2.calls[-1][1].severity == "critical" and p2.calls[-1][1].category == "alerts"
        set_pref(quiet_hours={"enabled": True, "start": "22:00", "end": "06:00",
                              "timezone": "UTC", "allow_critical": False})
        n5b = make_notif("alert", "Critical farm alert 2", "pump failure", "critical", LATE)
        assert deliv(n5b, d_web)[0]["last_error"] == "quiet_hours"
        out["quiet_hours_and_critical"] = True

        # E. Retry with Retry-After then success, resetting failure count.
        activate_only(d_web)
        set_pref()
        p3 = FakeProvider([push.DeliveryResult("retry", "temporary_503", retry_after=120),
                           push.DeliveryResult("sent")])
        n6 = make_notif("task_assigned", "Task retry", "body", "warning", BASE)
        res = process(p3, BASE, max_attempts=3)
        row = deliv(n6, d_web)[0]
        assert res["retry"] >= 1 and row["status"] == "retry" and row["attempts"] == 1, (res, row)
        assert row["last_error"] == "temporary_503"
        assert row["next_attempt_at"] >= BASE + timedelta(seconds=119), row
        assert get_device(d_web).failure_count == 1
        # Not due yet: no provider call.
        res = process(p3, BASE + timedelta(seconds=30), max_attempts=3)
        assert len(p3.calls) == 1 and not any(res.values()), (res, p3.calls)
        res = process(p3, BASE + timedelta(seconds=121), max_attempts=3)
        row = deliv(n6, d_web)[0]
        assert row["status"] == "sent" and row["attempts"] == 2 and row["next_attempt_at"] is None, row
        assert get_device(d_web).failure_count == 0
        out["retry_then_success"] = True

        # F. Bounded retries end in failed.
        activate_only(d_web)
        p4 = FakeProvider([push.DeliveryResult("retry", "temporary_503") for _ in range(4)])
        n7 = make_notif("task_assigned", "Task retry exhaustion", "body", "warning", BASE)
        process(p4, BASE, max_attempts=2)
        assert deliv(n7, d_web)[0]["status"] == "retry"
        process(p4, BASE + timedelta(hours=1), max_attempts=2)
        row = deliv(n7, d_web)[0]
        assert row["status"] == "failed" and row["attempts"] == 2 and row["next_attempt_at"] is None, row
        out["max_attempts_failed"] = True

        # G. Permanent invalid-token response revokes and wipes token material.
        d_bad = make_device("web", "invalid web")
        activate_only(d_bad)
        p5 = FakeProvider([push.DeliveryResult("invalid", "webpush_http_410")])
        n8 = make_notif("system", "System notice", "x", "info", BASE)
        res = process(p5, BASE)
        row = deliv(n8, d_bad)[0]
        dev = get_device(d_bad)
        assert res["invalid"] >= 1 and row["status"] == "invalid_token", (res, row)
        assert dev.revoked_at is not None and dev.enabled is False and dev.token == ""
        assert dev.p256dh is None and dev.auth_secret is None and dev.last_failure_at is not None
        out["invalid_token_cleanup"] = True

        # H. Revoked device cancels already-queued delivery.
        d_revoked = make_device("web", "revoked web")
        activate_only(d_revoked)
        n9 = make_notif("task_assigned", "Revoked device", "body", "warning", BASE)
        db = new_db()
        try:
            dv = db.get(PushDevice, d_revoked)
            now = push._now()
            dv.enabled = False
            dv.revoked_at = now
            dv.token = ""
            dv.updated_at = now
            db.commit()
        finally:
            db.close()
        p6 = FakeProvider()
        res = process(p6, BASE)
        row = deliv(n9, d_revoked)[0]
        assert res["cancelled"] >= 1 and row["status"] == "cancelled", (res, row)
        assert row["last_error"] == "device_revoked" and not p6.calls
        out["revoked_device_cancelled"] = True

        # I. Ownership mismatch cancels instead of delivering to a reassigned device.
        d_mismatch = make_device("web", "mismatch web")
        activate_only(d_mismatch)
        n10 = make_notif("task_assigned", "Mismatch device", "body", "warning", BASE)
        db = new_db()
        try:
            dv = db.get(PushDevice, d_mismatch)
            dv.user_id = OTHER
            db.commit()
        finally:
            db.close()
        p7 = FakeProvider()
        res = process(p7, BASE)
        row = deliv(n10, d_mismatch)[0]
        assert res["cancelled"] >= 1 and row["status"] == "cancelled", (res, row)
        assert row["last_error"] == "ownership_mismatch" and not p7.calls
        out["ownership_mismatch_cancelled"] = True

        # J. Suspended membership cancels queued delivery (lifecycle race protection).
        d_mem = make_device("web", "membership suspended web")
        activate_only(d_mem)
        n11 = make_notif("task_assigned", "Suspended member", "body", "warning", BASE)
        db = new_db()
        try:
            m = db.scalar(select(Membership).where(
                Membership.org_id == ORG, Membership.user_id == USER))
            assert m is not None, "probe requires an existing membership"
            m.status = "suspended"
            db.commit()
        finally:
            db.close()
        p8 = FakeProvider()
        res = process(p8, BASE)
        row = deliv(n11, d_mem)[0]
        assert res["cancelled"] >= 1 and row["status"] == "cancelled", (res, row)
        assert row["last_error"] == "membership_inactive" and not p8.calls, (row, p8.calls)
        out["membership_inactive_cancelled"] = True
        db = new_db()
        try:
            m = db.scalar(select(Membership).where(
                Membership.org_id == ORG, Membership.user_id == USER))
            m.status = mem_status_snap
            db.commit()
        finally:
            db.close()

        # K. Suspended/closed org cancels queued delivery for members; closing org
        # cancels delivery to non-owner members (owner retains access during cooling-off).
        for status_name, expected_error in (("suspended", "organization_inactive"),
                                            ("closing", "organization_closing"),
                                            ("closed", "organization_inactive")):
            d_org = make_device("web", f"org {status_name} web")
            activate_only(d_org)
            n_org = make_notif("task_assigned", f"Org {status_name}", "body", "warning", BASE)
            db = new_db()
            try:
                org = db.get(Organization, ORG)
                org.status = status_name
                db.commit()
            finally:
                db.close()
            p_org = FakeProvider()
            res = process(p_org, BASE)
            row = deliv(n_org, d_org)[0]
            assert res["cancelled"] >= 1 and row["status"] == "cancelled", (status_name, res, row)
            assert row["last_error"] == expected_error and not p_org.calls, (status_name, row)
            db = new_db()
            try:
                org = db.get(Organization, ORG)
                org.status = org_status_snap
                db.commit()
            finally:
                db.close()
        out["org_inactive_cancelled"] = True

        # L. Offboarding helper wipes tokens and cancels queued deliveries immediately.
        d_wipe = make_device("web", "offboarded web")
        activate_only(d_wipe)
        n_wipe = make_notif("system", "Offboarded user", "body", "info", BASE)
        db = new_db()
        try:
            revoked = push.revoke_push_access(
                db, org_id=ORG, user_id=USER, reason="membership_revoked")
            db.commit()
        finally:
            db.close()
        assert revoked["devices_revoked"] >= 1 and revoked["deliveries_cancelled"] >= 1, revoked
        dev = get_device(d_wipe)
        assert dev.revoked_at is not None and dev.enabled is False, (dev.revoked_at, dev.enabled)
        assert dev.token == "" and dev.p256dh is None and dev.auth_secret is None
        row = deliv(n_wipe, d_wipe)[0]
        assert row["status"] == "cancelled" and row["last_error"] == "membership_revoked", row
        p_wipe = FakeProvider()
        res = process(p_wipe, BASE)
        assert not p_wipe.calls and not any(res.values()), (res, p_wipe.calls)
        out["offboarding_revokes_push_access"] = True

        out["ok"] = True
        return out
    finally:
        # Restore any temporary membership/org status mutations before cleanup.
        db = new_db()
        try:
            if mem_status_snap is not None:
                m = db.scalar(select(Membership).where(
                    Membership.org_id == ORG, Membership.user_id == USER))
                if m is not None and m.status != mem_status_snap:
                    m.status = mem_status_snap
            if org_status_snap is not None:
                org = db.get(Organization, ORG)
                if org is not None and org.status != org_status_snap:
                    org.status = org_status_snap
            db.commit()
        finally:
            db.close()
        # Remove every synthetic row and restore the real preference snapshot.
        db = new_db()
        try:
            if created_notifs:
                db.execute(delete(NotificationDelivery).where(
                    NotificationDelivery.notification_id.in_(created_notifs)))
                db.execute(delete(Notification).where(Notification.id.in_(created_notifs)))
            if created_devices:
                db.execute(delete(NotificationDelivery).where(
                    NotificationDelivery.device_id.in_(created_devices)))
                db.execute(delete(PushDevice).where(PushDevice.id.in_(created_devices)))
            p = db.scalar(select(NotificationPreference).where(
                NotificationPreference.org_id == ORG, NotificationPreference.user_id == USER))
            if snap_data is None:
                if p is not None:
                    db.delete(p)
            elif p is not None:
                for k, v in snap_data.items():
                    setattr(p, k, v)
                p.updated_at = push._now()
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()


try:
    result = main()
except Exception:
    result = {"ok": False, "error": traceback.format_exc()[-3000:]}
print(json.dumps(result))
