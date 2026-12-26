"""Hardened MQTT subscriber: device topics are validated and processed off the network callback."""
from __future__ import annotations

import logging
import queue
import ssl
import threading
import time
from datetime import datetime, timezone
from typing import Optional

import paho.mqtt.client as mqtt

from . import broker_admin
from .config import settings
from .telemetry import ingest_payload

log = logging.getLogger("trustfarm.mqtt")

TOPICS = [
    "tf/v1/devices/+/telemetry",
    "tf/v1/devices/+/status",
    "tf/v1/devices/+/events",
]
LEGACY_TOPIC = "trustfarm/zone/+/telemetry"

_queue: "queue.Queue[tuple[str, bytes]]" = queue.Queue(maxsize=2000)
_stop = threading.Event()
_worker: Optional[threading.Thread] = None
_client: Optional[mqtt.Client] = None
_state_lock = threading.Lock()
_state: dict = {
    "connected": False,
    "connect_count": 0,
    "disconnect_count": 0,
    "reconnect_count": 0,
    "messages_received": 0,
    "ingested_count": 0,
    "rejected_count": 0,
    "worker_errors": 0,
    "dropped_count": 0,
    "last_connected_at": None,
    "last_disconnected_at": None,
    "last_message_at": None,
    "last_ingest_at": None,
    "last_worker_error": None,
    "last_error": None,
}


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _state_update(**values) -> None:
    with _state_lock:
        _state.update(values)


def _state_incr(key: str) -> None:
    with _state_lock:
        _state[key] = int(_state.get(key) or 0) + 1


def _worker_loop() -> None:
    while not _stop.is_set():
        try:
            topic, payload = _queue.get(timeout=0.5)
        except queue.Empty:
            continue
        try:
            result = ingest_payload(topic, payload)
            if result.get("ok"):
                with _state_lock:
                    _state["ingested_count"] = int(_state.get("ingested_count") or 0) + 1
                    _state["last_ingest_at"] = _iso_now()
            else:
                _state_incr("rejected_count")
                log.warning("Telemetry rejected topic=%s error=%s", topic, result.get("error"))
        except Exception as exc:
            _state_incr("worker_errors")
            _state_update(last_worker_error=type(exc).__name__)
            log.exception("Unhandled telemetry worker error")
        finally:
            _queue.task_done()


def _on_connect(client, userdata, flags, reason_code, properties=None):
    if getattr(reason_code, "value", reason_code) != 0:
        log.error("MQTT connection failed: %s", reason_code)
        _state_update(connected=False, last_error=f"connect_failed:{reason_code}")
        return
    with _state_lock:
        _state["connect_count"] = int(_state.get("connect_count") or 0) + 1
        _state["reconnect_count"] = max(0, int(_state["connect_count"]) - 1)
        _state.update(connected=True, last_connected_at=_iso_now(), last_error=None)
    log.info("MQTT connected; subscribing to telemetry topics")
    topics = list(TOPICS)
    if settings.mqtt_allow_legacy:
        topics.append(LEGACY_TOPIC)
    for topic in topics:
        result, mid = client.subscribe(topic, qos=1)
        if result != mqtt.MQTT_ERR_SUCCESS:
            _state_update(last_error=f"subscribe_failed:{topic}:{result}")
            log.error("MQTT subscribe failed topic=%s code=%s", topic, result)


def _on_disconnect(client, userdata, disconnect_flags, reason_code, properties=None):
    rc = getattr(reason_code, "value", reason_code)
    with _state_lock:
        was_connected = bool(_state.get("connected"))
        _state["connected"] = False
        if was_connected:
            _state["disconnect_count"] = int(_state.get("disconnect_count") or 0) + 1
            _state["last_disconnected_at"] = _iso_now()
            if rc != 0:
                _state["last_error"] = f"disconnected:{reason_code}"
    if rc != 0:
        log.warning("MQTT disconnected unexpectedly: %s", reason_code)


def _on_message(client, userdata, msg):
    _state_incr("messages_received")
    _state_update(last_message_at=_iso_now())
    try:
        _queue.put_nowait((msg.topic, bytes(msg.payload)))
    except queue.Full:
        # Never block the paho network loop; the dead-letter path handles overload.
        _state_incr("dropped_count")
        log.error("Telemetry queue full; dropping with dead letter")
        try:
            from .db import SessionLocal
            from .models import TelemetryDeadLetter
            with SessionLocal() as db:
                db.add(TelemetryDeadLetter(org_id=None, device_uid=None, topic=msg.topic[:300],
                                           payload={"dropped": True}, error="Ingestion queue full"))
                db.commit()
        except Exception:
            log.exception("Could not persist queue overflow dead letter")


def runtime_status() -> dict:
    with _state_lock:
        snapshot = dict(_state)
    now = time.time()
    last_message_age = None
    if snapshot.get("last_message_at"):
        try:
            last_message_age = max(0.0, now - datetime.fromisoformat(snapshot["last_message_at"]).timestamp())
        except Exception:
            last_message_age = None
    snapshot.update({
        "enabled": bool(settings.mqtt_enabled),
        "client_started": _client is not None,
        "queue_depth": _queue.qsize(),
        "queue_capacity": _queue.maxsize,
        "last_message_age_seconds": round(last_message_age, 1) if last_message_age is not None else None,
    })
    return snapshot


def start() -> Optional[mqtt.Client]:
    global _client, _worker
    if not settings.mqtt_enabled:
        log.warning("MQTT disabled by configuration; telemetry ingestion via HTTP remains available")
        return None
    # Reconcile the shared backend client/role in the broker dynamic-security registry.
    try:
        broker_admin.ensure_backend_identity()
    except Exception as exc:
        log.warning("Broker identity reconciliation failed at startup: %s", type(exc).__name__)
    _state_update(connected=False, last_error=None)
    _stop.clear()
    _worker = threading.Thread(target=_worker_loop, name="telemetry-worker", daemon=True)
    _worker.start()
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=settings.mqtt_backend_client_id)
    c.username_pw_set(settings.mqtt_user, settings.mqtt_password)
    if settings.mqtt_tls:
        c.tls_set(ca_certs=settings.mqtt_tls_ca, tls_version=ssl.PROTOCOL_TLS_CLIENT)
    c.reconnect_delay_set(min_delay=1, max_delay=30)
    c.on_connect = _on_connect
    c.on_disconnect = _on_disconnect
    c.on_message = _on_message
    c.connect_async(settings.mqtt_host, settings.mqtt_port, keepalive=60)
    c.loop_start()
    _client = c
    return c


def stop() -> None:
    global _client, _worker
    _stop.set()
    if _client is not None:
        try:
            _client.disconnect()
            _client.loop_stop()
        except Exception:
            pass
        _client = None
    _state_update(connected=False)
    if _worker is not None:
        _worker.join(timeout=5)
        _worker = None
