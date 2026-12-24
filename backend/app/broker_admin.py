"""Manage per-device MQTT identities and topic ACLs via Mosquitto dynamic security.

Uses only the official $CONTROL/dynamic-security/v1 MQTT API. The broker admin
password comes from deployment secrets and is never logged or returned.
"""
from __future__ import annotations

import json
import logging
import ssl
import threading
import uuid
from typing import Any, Optional

import paho.mqtt.client as mqtt

from .config import settings

log = logging.getLogger("trustfarm.broker_admin")

BACKEND_ROLE = "tf-backend"
DEVICE_TOPICS = ("telemetry", "status", "events")


class BrokerAdminError(RuntimeError):
    pass


def _client_kwargs() -> dict[str, Any]:
    return {}


def _admin_connect(timeout: float = 5.0) -> mqtt.Client:
    if not settings.mqtt_enabled:
        raise BrokerAdminError("MQTT integration is disabled")
    events = {"connected": threading.Event(), "response": None, "error": None}
    response_event = threading.Event()
    cid = f"tf-control-{uuid.uuid4().hex[:10]}"

    def on_connect(client, userdata, flags, reason_code, properties=None):
        if getattr(reason_code, "value", reason_code) == 0:
            client.subscribe("$CONTROL/dynamic-security/v1/response", qos=1)
            events["connected"].set()
        else:
            events["error"] = f"connect failed ({reason_code})"
            events["connected"].set()

    def on_message(client, userdata, msg):
        try:
            events["response"] = json.loads(msg.payload.decode())
        except Exception as exc:  # pragma: no cover - defensive
            events["error"] = f"invalid broker response: {type(exc).__name__}"
        response_event.set()

    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=cid)
    c.username_pw_set(settings.mqtt_admin_user, settings.mqtt_admin_password)
    if settings.mqtt_tls:
        c.tls_set(ca_certs=settings.mqtt_tls_ca, tls_version=ssl.PROTOCOL_TLS_CLIENT)
    c.on_connect = on_connect
    c.on_message = on_message
    try:
        c.connect(settings.mqtt_host, settings.mqtt_port, keepalive=20)
    except Exception as exc:
        raise BrokerAdminError(f"Broker control connection failed: {type(exc).__name__}") from exc
    c.loop_start()
    if not events["connected"].wait(timeout):
        c.loop_stop()
        c.disconnect()
        raise BrokerAdminError("Broker control connection timed out")
    if events["error"]:
        c.loop_stop()
        c.disconnect()
        raise BrokerAdminError(events["error"])
    c._tf_events = events  # type: ignore[attr-defined]
    c._tf_response_event = response_event  # type: ignore[attr-defined]
    return c


def run_commands(commands: list[dict], *, allow_errors: tuple[str, ...] = ()) -> list[dict]:
    c = _admin_connect()
    ev = c._tf_events  # type: ignore[attr-defined]
    resp_ev = c._tf_response_event  # type: ignore[attr-defined]
    try:
        resp_ev.clear()
        info = c.publish("$CONTROL/dynamic-security/v1", json.dumps({"commands": commands}), qos=1)
        info.wait_for_publish(timeout=5)
        if not resp_ev.wait(5):
            raise BrokerAdminError("Broker control command timed out")
        responses = (ev.get("response") or {}).get("responses", [])
        for item in responses:
            err = item.get("error")
            if err and not any(allowed.lower() in err.lower() for allowed in allow_errors):
                raise BrokerAdminError(f"Broker command {item.get('command')} failed: {err[:160]}")
        return responses
    finally:
        c.loop_stop()
        c.disconnect()


def ensure_backend_identity() -> bool:
    """Idempotently create the ingestion client role/ACL and shared backend account."""
    if not settings.mqtt_enabled:
        return False
    commands: list[dict] = [
        {"command": "createRole", "rolename": BACKEND_ROLE},
        {"command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": "publishClientSend",
         "topic": "tf/v1/devices/+/telemetry", "allow": True, "priority": 0},
        {"command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": "publishClientSend",
         "topic": "tf/v1/devices/+/status", "allow": True, "priority": 0},
        {"command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": "publishClientSend",
         "topic": "tf/v1/devices/+/events", "allow": True, "priority": 0},
        {"command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": "subscribePattern",
         "topic": "tf/v1/devices/+/telemetry", "allow": True, "priority": 0},
        {"command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": "subscribePattern",
         "topic": "tf/v1/devices/+/status", "allow": True, "priority": 0},
        {"command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": "subscribePattern",
         "topic": "tf/v1/devices/+/events", "allow": True, "priority": 0},
        {"command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": "publishClientReceive",
         "topic": "tf/v1/devices/+/telemetry", "allow": True, "priority": 0},
        {"command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": "publishClientReceive",
         "topic": "tf/v1/devices/+/status", "allow": True, "priority": 0},
        {"command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": "publishClientReceive",
         "topic": "tf/v1/devices/+/events", "allow": True, "priority": 0},
    ]
    if settings.mqtt_allow_legacy:
        for acltype in ("publishClientSend", "subscribePattern", "publishClientReceive"):
            commands.append({
                "command": "addRoleACL", "rolename": BACKEND_ROLE, "acltype": acltype,
                "topic": "trustfarm/zone/+/telemetry", "allow": True, "priority": 0,
            })
    allow = ("already exists", "already has", "duplicate", "does not exist", "not found")
    # Role and ACLs are idempotent (duplicate ACL errors are tolerated).
    run_commands(commands, allow_errors=allow)
    # Client creation is handled separately because duplicate addClientRole returns a
    # generic broker error; inspect existing roles before adding.
    existing = None
    try:
        resp = run_commands([{"command": "getClient", "username": settings.mqtt_user}])
        existing = (resp[0].get("data") or {}).get("client") if resp else None
    except BrokerAdminError:
        existing = None
    client_cmds: list[dict] = []
    if existing is None:
        client_cmds.append({"command": "createClient", "username": settings.mqtt_user,
                            "password": settings.mqtt_password})
    else:
        # Shared server-side ingestion account intentionally does not pin a client id:
        # operational diagnostics/legacy compatibility tools connect with ephemeral ids.
        client_cmds.append({"command": "modifyClient", "username": settings.mqtt_user, "clientid": ""})
    role_names = {r.get("rolename") for r in (existing or {}).get("roles", []) if isinstance(r, dict)}
    if BACKEND_ROLE not in role_names:
        client_cmds.append({"command": "addClientRole", "username": settings.mqtt_user,
                            "rolename": BACKEND_ROLE, "priority": 0})
    client_cmds += [
        {"command": "enableClient", "username": settings.mqtt_user},
        {"command": "setClientPassword", "username": settings.mqtt_user, "password": settings.mqtt_password},
    ]
    run_commands(client_cmds, allow_errors=allow)
    return True


def provision_device_client(*, username: str, password: str, client_id: str, role: str,
                            serial_uid: str) -> None:
    if not settings.mqtt_enabled:
        return
    topics = [f"tf/v1/devices/{serial_uid}/{kind}" for kind in DEVICE_TOPICS]
    allow = ("already exists", "already has", "duplicate", "does not exist", "not found")
    # Remove any prior client/role so rotation and re-provisioning are deterministic and
    # stale ACLs cannot survive. Deleting the client also disconnects the old credential.
    run_commands([
        {"command": "deleteClient", "username": username},
        {"command": "deleteRole", "rolename": role},
    ], allow_errors=allow)
    commands: list[dict] = [
        {"command": "createRole", "rolename": role},
        *[{"command": "addRoleACL", "rolename": role, "acltype": acltype, "topic": topic,
           "allow": True, "priority": 0}
          for topic in topics
          for acltype in ("publishClientSend", "publishClientReceive", "subscribePattern")],
        # Devices must never subscribe to telemetry/other devices; explicit denies enforce isolation.
        {"command": "addRoleACL", "rolename": role, "acltype": "subscribePattern",
         "topic": "tf/v1/devices/+/#", "allow": False, "priority": 10},
        {"command": "createClient", "username": username, "password": password, "clientid": client_id},
        {"command": "addClientRole", "username": username, "rolename": role, "priority": 0},
        {"command": "enableClient", "username": username},
        {"command": "setClientPassword", "username": username, "password": password},
    ]
    run_commands(commands, allow_errors=allow)


def revoke_device_client(username: str) -> None:
    if not settings.mqtt_enabled:
        return
    run_commands([
        {"command": "disableClient", "username": username},
        {"command": "deleteClient", "username": username},
    ], allow_errors=("does not exist", "not found", "not enabled"))


def broker_health() -> dict:
    if not settings.mqtt_enabled:
        return {"enabled": False, "ok": False, "detail": "disabled by configuration"}
    try:
        run_commands([{"command": "listRoles"}])
        return {"enabled": True, "ok": True, "dynamic_security": True}
    except Exception as exc:
        return {"enabled": True, "ok": False, "detail": type(exc).__name__}
