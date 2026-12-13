#pragma once

constexpr char STATION_ID[] = "RHIZO-STN-01";
constexpr char WIFI_SSID[] = "";
constexpr char WIFI_PASSWORD[] = "";
constexpr char MQTT_HOST[] = "";
constexpr uint16_t MQTT_PORT = 1883;
constexpr char MQTT_USER[] = "";
constexpr char MQTT_PASSWORD[] = "";

// Enter the pins and calibration parameters from your assembled station.
constexpr int PH_ADC_PIN = -1;
constexpr int EC_ADC_PIN = -1;
constexpr int DS18B20_PIN = -1;
constexpr int LEVEL_TRIGGER_PIN = -1;
constexpr int LEVEL_ECHO_PIN = -1;
constexpr float PH_SLOPE_PER_VOLT = 0;
constexpr float PH_OFFSET = 0;
constexpr float EC_MS_CM_PER_VOLT = 0;
constexpr float EC_OFFSET = 0;
constexpr float SALINITY_PPT_PER_MS_CM = 0;
constexpr float SALINITY_OFFSET_PPT = 0;
constexpr float HEIGHT_ABOVE_DATUM_CM = 0;
constexpr float ECHO_MIN_CM = 0;
constexpr float ECHO_MAX_CM = 0;
constexpr uint32_t SAMPLE_INTERVAL_MS = 60000;
