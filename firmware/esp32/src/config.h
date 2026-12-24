#pragma once
// ---- EDIT THESE (do not commit real credentials) ----
#define WIFI_SSID      "your-wifi"
#define WIFI_PASS      "your-wifi-password"

// Broker host reachable from the field site. Use TLS (see below) before production.
#define MQTT_HOST      "192.168.1.10"
#define MQTT_PORT      1883
#define TF_MQTT_USE_TLS 0            // set to 1 and provide a root CA before any pilot/production use
#define TF_MQTT_ROOT_CA ""           // PEM root CA; required when TF_MQTT_USE_TLS is 1

// ---- Provisioned device identity (POST /provisioning/claim) ----
// The serial UID must be registered in platform inventory and claimed with a
// single-use provisioning token. The broker pins MQTT_CLIENT_ID to device:<uid>.
#define TF_DEVICE_UID       "SIM-DEMO-001"
#define TF_DEVICE_USERNAME  "tf-dev-SIM-DEMO-001"
#define TF_DEVICE_PASSWORD  "device-password"
#define TF_DEVICE_CLIENT_ID "device:SIM-DEMO-001"
#define TF_FIRMWARE_VERSION "1.1.0"

// ---- Pins ----
#define PIN_SOIL1      34
#define PIN_SOIL2      35
#define PIN_RAIN       32
#define PIN_FLOW       27
#define PIN_DHT        4

// ---- Calibration (measure RAW in air = dry, RAW in water = wet) ----
#define SOIL_RAW_DRY   3200
#define SOIL_RAW_WET   1300
#define RAIN_RAW_DRY   4095
#define RAIN_RAW_WET   1500
#define FLOW_PULSES_PER_L 450.0f   // YF-S201 approx; calibrate

// ---- Battery (12 V lead-acid, rough open-circuit estimate) ----
#define BATT_V_EMPTY   11.8f
#define BATT_V_FULL    12.8f

#define PUBLISH_MS     60000UL
// Bounded persistent ring buffer in ESP32 NVS. Each entry costs roughly the
// JSON payload size (~250-350 bytes). Larger rings need a dedicated flash log.
#define BUFFER_SIZE    16
#if BUFFER_SIZE < 1 || BUFFER_SIZE > 64
#error "BUFFER_SIZE must be between 1 and 64 for the NVS ring buffer"
#endif
