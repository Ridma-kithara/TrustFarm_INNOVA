"""Container-side MQTT probe used by tests/platform_test.py.

Run inside the backend container with a JSON config argument:
    docker compose exec -T backend python - '<json>' < tests/mqtt_probe.py
"""
import json
import sys
import threading
import time

import paho.mqtt.client as mqtt

cfg = json.loads(sys.argv[1])
HOST = cfg.get("host", "mqtt")
PORT = int(cfg.get("port", 1883))


def _creds(user, password):
    if user == "@backend":
        from app.config import settings
        return settings.mqtt_user, settings.mqtt_password
    return user, password


def _rc_ok(rc):
    return getattr(rc, "value", rc) == 0


def connect(client, username, password, client_id, timeout=20):
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=client_id)
    if username is not None:
        c.username_pw_set(username, password or "")
    state = {"connected": threading.Event(), "rc": None}

    def on_connect(cl, userdata, flags, reason_code, properties=None):
        state["rc"] = getattr(reason_code, "value", reason_code)
        state["connected"].set()

    c.on_connect = on_connect
    c.connect(HOST, PORT, keepalive=timeout)
    c.loop_start()
    if not state["connected"].wait(6):
        c.loop_stop()
        try:
            c.disconnect()
        except Exception:
            pass
        return c, False, "connect_timeout"
    return c, state["rc"] == 0, state["rc"]


action = cfg.get("action", "publish")

if action == "connect":
    u, p = _creds(cfg.get("username"), cfg.get("password"))
    c, ok, rc = connect(None, u, p, cfg.get("client_id", ""))
    time.sleep(0.2)
    c.loop_stop()
    try:
        c.disconnect()
    except Exception:
        pass
    print(json.dumps({"connected": ok, "rc": rc}))

elif action == "publish":
    u, p = _creds(cfg.get("username"), cfg.get("password"))
    c, ok, rc = connect(None, u, p, cfg.get("client_id", ""))
    result = {"connected": ok, "rc": rc, "published": False}
    if ok:
        payload = cfg.get("payload")
        if not isinstance(payload, str):
            payload = json.dumps(payload)
        done = threading.Event()

        def on_publish(cl, userdata, mid, reason_code=None, properties=None):
            done.set()
        c.on_publish = on_publish
        info = c.publish(cfg["topic"], payload, qos=1)
        done.wait(4)
        result["published"] = bool(info.is_published())
        time.sleep(0.25)
    c.loop_stop()
    try:
        c.disconnect()
    except Exception:
        pass
    print(json.dumps(result, default=str))

elif action == "acl":
    # Listener tries to subscribe to a filter; publisher then publishes to a topic.
    received = []
    sub_state = {"done": threading.Event(), "codes": None}
    lu, lp = _creds(cfg.get("listener_user"), cfg.get("listener_password"))
    listener, lok, lrc = connect(None, lu, lp,
                                 cfg.get("listener_client_id", "tf-test-listener"))
    if lok:
        def on_subscribe(cl, userdata, mid, reason_codes, properties=None):
            sub_state["codes"] = [getattr(r, "value", r) for r in reason_codes]
            sub_state["done"].set()

        def on_message(cl, userdata, msg):
            received.append({"topic": msg.topic, "payload": msg.payload.decode(errors="replace")})

        listener.on_subscribe = on_subscribe
        listener.on_message = on_message
        listener.subscribe(cfg["subscribe_topic"], qos=1)
        sub_state["done"].wait(4)
        time.sleep(0.2)
    pub_result = None
    if cfg.get("publisher_user") is not None:
        pu, pp = _creds(cfg.get("publisher_user"), cfg.get("publisher_password"))
        pclient, pok, prc = connect(None, pu, pp,
                                    cfg.get("publisher_client_id", "tf-test-pub"))
        pub_result = {"connected": pok, "rc": prc, "published": False}
        if pok:
            payload = cfg.get("payload", {"hello": "world"})
            if not isinstance(payload, str):
                payload = json.dumps(payload)
            done = threading.Event()
            pclient.on_publish = lambda *args, **kwargs: done.set()
            info = pclient.publish(cfg["publish_topic"], payload, qos=1)
            done.wait(4)
            pub_result["published"] = bool(info.is_published())
            time.sleep(0.2)
        pclient.loop_stop()
        try:
            pclient.disconnect()
        except Exception:
            pass
    time.sleep(1.2)
    if listener is not None:
        listener.loop_stop()
        try:
            listener.disconnect()
        except Exception:
            pass
    print(json.dumps({"listener_connected": lok, "listener_rc": lrc,
                      "subscribe_codes": sub_state["codes"], "received": received,
                      "publisher": pub_result}))

elif action == "publish_many":
    u, p = _creds(cfg.get("username"), cfg.get("password"))
    c, ok, rc = connect(None, u, p, cfg.get("client_id", ""))
    results = []
    if ok:
        for item in cfg.get("items", []):
            payload = item.get("payload")
            if not isinstance(payload, str):
                payload = json.dumps(payload)
            done = threading.Event()
            c.on_publish = lambda *args, **kwargs: done.set()
            info = c.publish(item["topic"], payload, qos=1)
            done.wait(3)
            results.append(bool(info.is_published()))
            time.sleep(0.05)
    time.sleep(0.2)
    c.loop_stop()
    try:
        c.disconnect()
    except Exception:
        pass
    print(json.dumps({"connected": ok, "rc": rc, "results": results}))

else:
    raise SystemExit(f"unknown action {action!r}")
