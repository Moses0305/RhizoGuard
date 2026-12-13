#include <Arduino.h>
#include <ArduinoJson.h>
#include <ArduinoMqttClient.h>
#include <DallasTemperature.h>
#include <OneWire.h>
#include <WiFi.h>
#include <time.h>
#if __has_include("station_config.h")
#include "station_config.h"
#else
#include "station_config.example.h"
#endif

WiFiClient network;
MqttClient mqtt(network);
OneWire wire;
DallasTemperature thermometer(&wire);
String topic;
String pending;
uint32_t nextSample = 0;
uint32_t nextConnection = 0;
bool configured = false;

bool hasConfiguration() {
  const bool fixedStation = strcmp(STATION_ID, "RHIZO-STN-01") == 0 || strcmp(STATION_ID, "RHIZO-STN-02") == 0;
  return fixedStation && WIFI_SSID[0] && MQTT_HOST[0] && PH_ADC_PIN >= 0 && EC_ADC_PIN >= 0 &&
         DS18B20_PIN >= 0 && LEVEL_TRIGGER_PIN >= 0 && LEVEL_ECHO_PIN >= 0 &&
         PH_SLOPE_PER_VOLT != 0 && EC_MS_CM_PER_VOLT > 0 && SALINITY_PPT_PER_MS_CM > 0 &&
         HEIGHT_ABOVE_DATUM_CM > 0 && ECHO_MIN_CM > 0 && ECHO_MAX_CM > ECHO_MIN_CM;
}

float averageVolts(int pin) {
  uint32_t millivolts = 0;
  for (int sample = 0; sample < 16; ++sample) {
    millivolts += analogReadMilliVolts(pin);
    delay(5);
  }
  return millivolts / 16000.0f;
}

String samplePacket() {
  struct tm clockTime;
  if (!getLocalTime(&clockTime, 20)) return "";
  char timestamp[25];
  strftime(timestamp, sizeof(timestamp), "%Y-%m-%dT%H:%M:%SZ", &clockTime);

  thermometer.requestTemperatures();
  const float temperature = thermometer.getTempCByIndex(0);
  digitalWrite(LEVEL_TRIGGER_PIN, LOW);
  delayMicroseconds(3);
  digitalWrite(LEVEL_TRIGGER_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(LEVEL_TRIGGER_PIN, LOW);
  const auto duration = pulseIn(LEVEL_ECHO_PIN, HIGH, 45000);
  const float distance = duration * 0.0343f / 2;
  if (temperature == DEVICE_DISCONNECTED_C || !duration || distance < ECHO_MIN_CM || distance > ECHO_MAX_CM) {
    Serial.println("Probe sample unavailable or echo outside configured envelope.");
    return "";
  }

  const float ph = averageVolts(PH_ADC_PIN) * PH_SLOPE_PER_VOLT + PH_OFFSET;
  const float conductivity = averageVolts(EC_ADC_PIN) * EC_MS_CM_PER_VOLT + EC_OFFSET;
  const float salinity = conductivity * SALINITY_PPT_PER_MS_CM + SALINITY_OFFSET_PPT;
  JsonDocument packet;
  packet["id"] = String(STATION_ID) + "-esp32-" + timestamp;
  packet["station_id"] = STATION_ID;
  packet["timestamp"] = timestamp;
  JsonObject sensors = packet["esp32_sensors"].to<JsonObject>();
  sensors["ph"] = ph;
  sensors["ec_ms_cm"] = conductivity;
  sensors["salinity_ppt"] = salinity;
  sensors["water_temp_c"] = temperature;
  sensors["water_level_cm"] = HEIGHT_ABOVE_DATUM_CM - distance;
  String payload;
  serializeJson(packet, payload);
  return payload;
}

void setup() {
  Serial.begin(115200);
  configured = hasConfiguration();
  if (!configured) {
    Serial.println("Station configuration and measured calibration are required. See station_config.example.h.");
    return;
  }
  wire.begin(DS18B20_PIN);
  thermometer.begin();
  pinMode(LEVEL_TRIGGER_PIN, OUTPUT);
  pinMode(LEVEL_ECHO_PIN, INPUT);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(0, 0, "pool.ntp.org");
  const String clientId = String(STATION_ID) + "-esp32";
  mqtt.setId(clientId.c_str());
  mqtt.setConnectionTimeout(2000);
  if (MQTT_USER[0]) mqtt.setUsernamePassword(MQTT_USER, MQTT_PASSWORD);
  topic = String("rhizoguard/") + STATION_ID + "/readings";
}

void loop() {
  if (!configured) {
    delay(1000);
    return;
  }
  const uint32_t now = millis();
  if (pending.isEmpty() && (int32_t)(now - nextSample) >= 0) {
    pending = samplePacket();
    nextSample = now + SAMPLE_INTERVAL_MS;
  }
  if (WiFi.status() == WL_CONNECTED) {
    if (!mqtt.connected() && (int32_t)(now - nextConnection) >= 0) {
      mqtt.connect(MQTT_HOST, MQTT_PORT);
      nextConnection = now + 5000;
    }
    if (mqtt.connected()) {
      mqtt.poll();
      if (!pending.isEmpty() && mqtt.beginMessage(topic.c_str(), (unsigned long)pending.length(), false, 1)) {
        mqtt.print(pending);
        if (mqtt.endMessage()) pending = "";
      }
    }
  }
  delay(20);
}
