"""Publishes realistic fake telemetry over MQTT for local demos without hardware.

New device mode:
  python simulator.py --host localhost --uid SIM-DEMO-001 --username tf-dev-SIM-DEMO-001 --password <secret>

Legacy dev bridge (demo profile only):
  python simulator.py --host localhost --user backend --password <pw> --zone 1

Type a fault mode while it runs interactively: n=normal, s=stuck, j=spike, d=drift, b=low battery, q=quit
"""
import argparse
import json
import math
import random
import threading
import time

import paho.mqtt.client as mqtt

mode = {"v": "n"}


def reader():
    try:
        while True:
            k = input().strip().lower()
            if k:
                mode["v"] = k[0]
    except (EOFError, OSError):
        # Non-interactive containers stay in normal mode.
        return


ap = argparse.ArgumentParser()
ap.add_argument("--host", default="localhost")
ap.add_argument("--port", type=int, default=1883)
ap.add_argument("--user", default="backend", help="Legacy shared broker username")
ap.add_argument("--password", default="")
ap.add_argument("--zone", type=int, default=1, help="Legacy bridge zone")
ap.add_argument("--uid", default="", help="Device serial UID (new tf/v1 device topic mode)")
ap.add_argument("--username", default="", help="Per-device MQTT username")
ap.add_argument("--client-id", default="", help="MQTT client id (defaults to device:<uid>)")
ap.add_argument("--interval", type=float, default=5.0, help="seconds between messages")
a = ap.parse_args()
if a.uid and not a.username:
    a.username = f"tf-dev-{a.uid}"

c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=a.client_id or (f"device:{a.uid}" if a.uid else ""))
c.username_pw_set(a.username if a.uid else a.user, a.password)
c.connect(a.host, a.port)
c.loop_start()
threading.Thread(target=reader, daemon=True).start()

soil, soc, t0, stuck_val, drift, seq = 38.0, 70.0, time.time(), None, 0.0, 0
while mode["v"] != "q":
    soil = max(8, soil - 0.004 + (0.020 * random.random() if soil < 24 else 0))
    s1 = soil + random.gauss(0, .3)
    s2 = soil + 1 + random.gauss(0, .3)
    m = mode["v"]
    if m == "s":
        stuck_val = stuck_val or s2
        s2 = stuck_val
    elif m == "j":
        s2 += 35
    elif m == "d":
        drift += 1.5
        s2 += drift
    else:
        stuck_val, drift = None, 0.0
    gen = max(0, 80 * math.sin((time.time() - t0) / 60)) if m != "b" else 0
    load = 12 + random.random() * 2
    soc = 12 if m == "b" else min(100, max(5, soc + (gen - load) * 0.002))
    measurements = {
        "soil1": round(s1, 2), "soil2": round(s2, 2),
        "temp": round(28 + random.gauss(0, .5), 1), "hum": round(68 + random.gauss(0, 2), 1),
        "rain": 0.0, "flow": 0.0, "batt_v": round(11.5 + soc / 100 * 1.5, 2),
        "batt_soc": round(soc, 1), "gen_w": round(gen, 1), "load_w": round(load, 1),
    }
    seq += 1
    if a.uid:
        topic = f"tf/v1/devices/{a.uid}/telemetry"
        msg = {"schema_version": 1, "ts_device": int(time.time()), "sequence": seq,
               "firmware": "sim-2.0.0", "measurements": measurements,
               "diagnostics": {"rssi": -68, "simulated": True}}
        if m != "n":
            msg["measurements"]["fault_mode"] = m
    else:
        topic = f"trustfarm/zone/{a.zone}/telemetry"
        msg = {"ts": time.time(), **measurements}
    c.publish(topic, json.dumps(msg), qos=1)
    print(m, topic, msg, flush=True)
    time.sleep(a.interval)
