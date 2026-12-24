# ESP32 field node firmware (`tf/v1` device protocol)

The firmware reads two soil-moisture probes, DHT22 temperature/humidity, a
wet/dry rain indicator, a flow pulse counter and two INA219 power monitors.
It is **advisory-only**: it has no relay, pump or valve control code and must
never be extended with actuation without a separate hardware-certified safety
programme (D10).

## Provisioning flow

1. Platform staff register the device serial in platform inventory
   (`POST /platform/devices`, serial UID `TF_DEVICE_UID`).
2. A customer owner/manager creates a single-use provisioning token for a farm
   and zone (`POST /provisioning/tokens`).
3. The technician claims the device (`POST /provisioning/claim`) and receives
   the per-device MQTT username `tf-dev-<UID>`, password, client ID
   `device:<UID>` and topic `tf/v1/devices/<UID>/telemetry`.
4. Flash `src/config.h` with Wi-Fi, broker host and those device credentials,
   then build/flash with PlatformIO (`pio run -t upload`).

Never commit real credentials. The broker pins the client ID to `device:<UID>`,
allows the device to publish only on its own `telemetry`/`status` topics, and
denies all subscriptions.

## Payload (`schema_version: 1`)

```json
{
  "schema_version": 1,
  "sequence": 42,
  "ts_device": 1798065768,
  "firmware": "1.1.0",
  "measurements": {
    "soil1": 38.1, "soil2": 39.4, "temp": 27.7, "hum": 67.9,
    "rain": 0.0, "flow": 0.0, "gen_w": 41.2, "batt_v": 12.6,
    "batt_soc": 80.0, "load_w": 12.1
  },
  "diagnostics": { "rssi": -68, "buffered": 0, "dropped": 0, "uptime_s": 120 }
}
```

- `sequence` is monotonic and persisted in NVS so duplicates/replays are
  rejected across reboots.
- `ts_device` is Unix seconds from NTP; the server uses receive time as
  authoritative and flags clock skew or future timestamps.
- Offline buffering uses a bounded NVS ring (`BUFFER_SIZE`, default 16 entries)
  and exposes `buffered`/`dropped` diagnostics. Overflow overwrites the oldest
  entry and increments `dropped`.
- An LWT retained message publishes `{"online":false}` on
  `tf/v1/devices/<UID>/status`; the backend currently records telemetry only.

## TLS / production constraints (not yet satisfied in this repo)

- `TF_MQTT_USE_TLS` defaults to `0` for local LAN demo only. Before any pilot,
  enable broker TLS (`mosquitto` listener + certificates), set
  `TF_MQTT_USE_TLS=1` and paste the root CA into `TF_MQTT_ROOT_CA`. The firmware
  refuses to connect if TLS is enabled without a CA; it never uses insecure
  `setInsecure()`.
- NVS ring capacity/wear is suitable only for short outages; a dedicated flash
  log partition and sync protocol should replace it before long field outages
  (see W12 / F21).
- Rain is a binary wet/dry indicator, not millimetres; battery SoC is a linear
  open-circuit voltage estimate; no signed OTA or secure boot is implemented.

## Verification status

Source updated for the `tf/v1` device protocol, per-device credentials,
sequence numbers, NVS buffering and optional TLS. **Compiled successfully for
`esp32dev` with PlatformIO Core 6.2.0** (`pio run`, framework-arduinoespressif32
4.0.0): RAM 16.0% (52,564 / 327,680 bytes), Flash 77.8% (1,020,219 / 1,310,720
bytes), output `.pio/build/esp32dev/firmware.bin` (1,032,320 bytes, SHA-256
`5e048e9a7c6a6a764780c35bb1ed71257bc1f80a708674680eade5ac8393c3d4`; `.pio/` is
git-ignored). See `docs/evidence/firmware_compile.txt`.

**Not flashed and not hardware-tested:** no ESP32 board, sensors, power
hardware or HIL bench was attached; no over-the-air broker TLS test, field soak,
electrical/biogas certification, secure boot/signed OTA or calibration ran.
Treat as a compiled code foundation pending bench/HIL and pilot validation; keep
`MQTT_ALLOW_LEGACY=false` and configure broker TLS before any field use.
