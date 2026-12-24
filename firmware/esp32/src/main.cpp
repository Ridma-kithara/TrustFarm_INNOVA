#include <Arduino.h>
#include <WiFi.h>
#if TF_MQTT_USE_TLS
#include <WiFiClientSecure.h>
#endif
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <Adafruit_INA219.h>
#include <Preferences.h>
#include <time.h>
#include "config.h"

#if TF_MQTT_USE_TLS
WiFiClientSecure net;
#else
WiFiClient net;
#endif

DHT dht(PIN_DHT, DHT22);
Adafruit_INA219 inaGen(0x40);   // generator/charger side
Adafruit_INA219 inaLoad(0x41);  // farm load side
bool inaGenOk = false, inaLoadOk = false;
bool sensorWarned = false;

PubSubClient mqtt(net);
Preferences prefs;

String telemetryTopic = String("tf/v1/devices/") + TF_DEVICE_UID + "/telemetry";
String statusTopic = String("tf/v1/devices/") + TF_DEVICE_UID + "/status";

volatile uint32_t flowPulses = 0;
void IRAM_ATTR onFlow() { flowPulses++; }

// ---- Persistent bounded NVS ring buffer (store-and-forward) ----
uint32_t sequence = 0;
uint8_t bufHead = 0, bufCount = 0;
uint32_t droppedCount = 0;

String bufKey(uint8_t idx) { return String("b") + String(idx); }

void persistMeta() {
  prefs.putUInt("seq", sequence);
  prefs.putUChar("head", bufHead);
  prefs.putUChar("count", bufCount);
  prefs.putUInt("dropped", droppedCount);
}

void loadBufferState() {
  prefs.begin("tfbuf", false);
  sequence = prefs.getUInt("seq", 0);
  bufHead = prefs.getUChar("head", 0) % BUFFER_SIZE;
  bufCount = prefs.getUChar("count", 0);
  if (bufCount > BUFFER_SIZE) bufCount = BUFFER_SIZE;
  droppedCount = prefs.getUInt("dropped", 0);
  Serial.printf("[buffer] restored count=%u head=%u seq=%lu dropped=%lu\n",
                bufCount, bufHead, (unsigned long)sequence, (unsigned long)droppedCount);
}

bool bufPush(const String &payload) {
  if (payload.length() == 0) return false;
  if (bufCount >= BUFFER_SIZE) {
    // Overwrite the oldest entry when full; the diagnostic counter makes loss visible.
    prefs.remove(bufKey(bufHead).c_str());
    bufHead = (bufHead + 1) % BUFFER_SIZE;
    bufCount--;
    droppedCount++;
  }
  uint8_t idx = (bufHead + bufCount) % BUFFER_SIZE;
  size_t written = prefs.putString(bufKey(idx).c_str(), payload);
  if (written == 0) {
    Serial.println("[buffer] NVS write failed");
    persistMeta();
    return false;
  }
  bufCount++;
  persistMeta();
  return true;
}

String bufPeekHead() {
  if (bufCount == 0) return String();
  return prefs.getString(bufKey(bufHead).c_str(), "");
}

void bufPopHead() {
  if (bufCount == 0) return;
  prefs.remove(bufKey(bufHead).c_str());
  bufHead = (bufHead + 1) % BUFFER_SIZE;
  bufCount--;
  persistMeta();
}

void flushBuffer() {
  uint8_t guard = 0;
  while (bufCount > 0 && mqtt.connected() && guard++ < BUFFER_SIZE) {
    String payload = bufPeekHead();
    if (payload.length() == 0) {
      bufPopHead();  // missing/corrupt entry: skip so the queue cannot wedge
      continue;
    }
    if (!mqtt.publish(telemetryTopic.c_str(), payload.c_str())) break;
    bufPopHead();
    mqtt.loop();
    delay(30);
  }
}

// ---- Sensors ----
float soilPercent(int raw) {
  float p = 100.0f * (SOIL_RAW_DRY - raw) / (float)(SOIL_RAW_DRY - SOIL_RAW_WET);
  return constrain(p, 0.0f, 100.0f);
}

int readAvg(int pin, int n = 16) {
  long s = 0;
  for (int i = 0; i < n; i++) { s += analogRead(pin); delay(2); }
  return s / n;
}

float battSoc(float v) {
  return constrain(100.0f * (v - BATT_V_EMPTY) / (BATT_V_FULL - BATT_V_EMPTY), 0.0f, 100.0f);
}

float round1(float v) { return roundf(v * 10.0f) / 10.0f; }

// ---- Network ----
void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  uint32_t t = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t < 10000) delay(250);
}

bool timeSynced() {
  return time(nullptr) > 1700000000;
}

bool connectMqtt() {
  if (mqtt.connected()) return true;
  if (WiFi.status() != WL_CONNECTED) return false;
  // Client ID is pinned by the broker dynamic-security client record.
  bool ok = mqtt.connect(TF_DEVICE_CLIENT_ID, TF_DEVICE_USERNAME, TF_DEVICE_PASSWORD,
                         statusTopic.c_str(), 0, true, "{\"online\":false}");
  if (ok) {
    mqtt.publish(statusTopic.c_str(), "{\"online\":true}", true);
  } else {
    Serial.printf("[mqtt] connect failed rc=%d\n", mqtt.state());
  }
  return ok;
}

String buildMessage() {
  JsonDocument d;
  sequence++;
  prefs.putUInt("seq", sequence);

  time_t now = time(nullptr);
  // Unix epoch seconds. Caller guarantees NTP sync; backend treats receive time
  // as authoritative and flags skew, duplicates and invalid timestamps.
  d["schema_version"] = 1;
  d["sequence"] = sequence;
  d["ts_device"] = (long long)now;
  d["firmware"] = TF_FIRMWARE_VERSION;

  JsonObject m = d["measurements"].to<JsonObject>();
  m["soil1"] = round1(soilPercent(readAvg(PIN_SOIL1)));
  m["soil2"] = round1(soilPercent(readAvg(PIN_SOIL2)));

  float t = dht.readTemperature(), h = dht.readHumidity();
  if (!isnan(t)) m["temp"] = round1(t);   // omitted if sensor fails -> trust gate sees missing
  if (!isnan(h)) m["hum"] = round1(h);

  int rr = readAvg(PIN_RAIN);
  float rainWet = constrain(100.0f * (RAIN_RAW_DRY - rr) / (float)(RAIN_RAW_DRY - RAIN_RAW_WET), 0.0f, 100.0f);
  m["rain"] = rainWet > 20 ? 1.0f : 0.0f;   // binary wet/dry indicator (not mm)

  noInterrupts(); uint32_t p = flowPulses; flowPulses = 0; interrupts();
  m["flow"] = (float)(p / FLOW_PULSES_PER_L);   // litres since last message

  if (inaGenOk) {
    float genW = inaGen.getPower_mW() / 1000.0f;
    m["gen_w"] = round1(max(0.0f, genW));
    float v = inaGen.getBusVoltage_V();
    m["batt_v"] = round1(v);
    m["batt_soc"] = round1(battSoc(v));
  }
  if (inaLoadOk) m["load_w"] = round1(inaLoad.getPower_mW() / 1000.0f);

  JsonObject diag = d["diagnostics"].to<JsonObject>();
  diag["rssi"] = WiFi.RSSI();
  diag["buffered"] = bufCount;
  diag["dropped"] = droppedCount;
  diag["uptime_s"] = (uint32_t)(millis() / 1000UL);

  String out;
  serializeJson(d, out);
  return out;
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);
  pinMode(PIN_FLOW, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_FLOW), onFlow, FALLING);
  loadBufferState();

  dht.begin();
  inaGenOk = inaGen.begin();
  inaLoadOk = inaLoad.begin();
  if (!inaGenOk || !inaLoadOk) {
    Serial.printf("[sensors] INA219 gen=%d load=%d\n", inaGenOk, inaLoadOk);
  }

  connectWifi();
  configTime(0, 0, "pool.ntp.org", "time.google.com");

#if TF_MQTT_USE_TLS
  // Refuse to run with an unset root CA rather than falling back to insecure TLS.
  if (String(TF_MQTT_ROOT_CA).length() < 32) {
    Serial.println("[tls] TF_MQTT_ROOT_CA is missing; refusing insecure MQTT connection");
    while (true) { delay(1000); }
  }
  net.setCACert(TF_MQTT_ROOT_CA);
#endif

  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(512);
  mqtt.setKeepAlive(30);
}

void loop() {
  static uint32_t lastPublish = 0;
  static uint32_t lastMqttAttempt = 0;
  static uint32_t lastNtpTry = 0;

  connectWifi();
  if (WiFi.status() == WL_CONNECTED) {
    if (!mqtt.connected() && millis() - lastMqttAttempt >= 5000UL) {
      lastMqttAttempt = millis();
      connectMqtt();
    }
    if (mqtt.connected()) {
      mqtt.loop();
      flushBuffer();
    }
  }

  if (!timeSynced()) {
    if (millis() - lastNtpTry >= 30000UL) {
      lastNtpTry = millis();
      configTime(0, 0, "pool.ntp.org", "time.google.com");
      Serial.println("[time] waiting for NTP sync before publishing");
    }
    delay(50);
    return;
  }

  if (millis() - lastPublish >= PUBLISH_MS || lastPublish == 0) {
    lastPublish = millis();
    String msg = buildMessage();
    Serial.println(msg);
    if (!(mqtt.connected() && mqtt.publish(telemetryTopic.c_str(), msg.c_str()))) {
      if (!bufPush(msg)) {
        droppedCount++;
        persistMeta();
      }
      Serial.printf("[buffer] stored=%u dropped=%lu\n", bufCount, (unsigned long)droppedCount);
    }
  }
  delay(20);
}
