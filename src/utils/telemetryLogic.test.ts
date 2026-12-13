import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCalibration,
  calculateTemperatureCompensatedSalinity,
  computeThesisMetrics,
  DEFAULT_CALIBRATION,
  DEFAULT_THRESHOLDS,
  evaluateSensorThresholds,
  evaluateVisionThreat,
  filterVisionCaptures,
  generateTelemetryCsv,
  validateIngestionPayload,
} from './telemetryLogic';
import type { IncidentAlert, SensorReading, VisionCapture } from '../types/telemetry';

test('applyCalibration applies pH and Salinity offsets and clamps pH 0-14', () => {
  const raw = {
    ph: 7.2,
    ec_ms_cm: 38.0,
    salinity_ppt: 24.5,
    water_temp_c: 25.0,
    water_level_cm: 72.4,
  };
  const calibrated = applyCalibration(raw, {
    ph_offset: 0.35,
    salinity_offset_ppt: -1.2,
    ec_offset_ms_cm: 0.0,
  });

  assert.equal(calibrated.ph, 7.55);
  assert.equal(calibrated.salinity_ppt, 23.3);

  const clampedHigh = applyCalibration({ ...raw, ph: 13.8 }, { ...DEFAULT_CALIBRATION, ph_offset: 0.8 });
  assert.equal(clampedHigh.ph, 14);

  const clampedLow = applyCalibration({ ...raw, ph: 0.2 }, { ...DEFAULT_CALIBRATION, ph_offset: -0.9 });
  assert.equal(clampedLow.ph, 0);
});

test('calculateTemperatureCompensatedSalinity adjusts conductivity to 25C reference', () => {
  const at25 = calculateTemperatureCompensatedSalinity(40.0, 25.0);
  assert.equal(at25.compensatedEcMsCm, 40.0);
  assert.equal(at25.salinityPpt, 25.8);

  const at30 = calculateTemperatureCompensatedSalinity(44.0, 30.0);
  // 44 / (1 + 0.02 * 5) = 44 / 1.1 = 40.0
  assert.equal(at30.compensatedEcMsCm, 40.0);
  assert.equal(at30.salinityPpt, 25.8);
});

test('evaluateSensorThresholds detects acidic pH drop and hypersaline spike with correct severity', () => {
  const nominal = evaluateSensorThresholds(
    { ph: 7.4, ec_ms_cm: 38.4, salinity_ppt: 24.5, water_temp_c: 28.2, water_level_cm: 68.0 },
    DEFAULT_THRESHOLDS
  );
  assert.equal(nominal.length, 0);

  const criticalViolations = evaluateSensorThresholds(
    { ph: 5.5, ec_ms_cm: 58.0, salinity_ppt: 41.0, water_temp_c: 28.2, water_level_cm: 68.0 },
    DEFAULT_THRESHOLDS
  );
  assert.equal(criticalViolations.length, 2);
  assert.equal(criticalViolations[0].metric_key, 'ph');
  assert.equal(criticalViolations[0].severity, 'critical');
  assert.equal(criticalViolations[1].metric_key, 'salinity_ppt');
  assert.equal(criticalViolations[1].severity, 'critical');
});

test('evaluateVisionThreat logs human presence as observation and physical damage as critical', () => {
  const human = evaluateVisionThreat({
    mangrove_status: 'HUMAN_PRESENCE',
    confidence: 0.94,
    human_detected: true,
    physical_damage_detected: false,
  });
  assert.equal(human.shouldAlert, true);
  assert.equal(human.severity, 'observation');
  assert.match(human.title, /Observation/);

  const damage = evaluateVisionThreat({
    mangrove_status: 'PHYSICAL_DAMAGE',
    confidence: 0.91,
    human_detected: false,
    physical_damage_detected: true,
  });
  assert.equal(damage.shouldAlert, true);
  assert.equal(damage.severity, 'critical');
  assert.match(damage.title, /Indicator/);

  const healthy = evaluateVisionThreat({
    mangrove_status: 'HEALTHY',
    confidence: 0.96,
    human_detected: false,
    physical_damage_detected: false,
  });
  assert.equal(healthy.shouldAlert, false);
});

test('computeThesisMetrics calculates precision, average latency, and counts accurately', () => {
  const readings: SensorReading[] = Array.from({ length: 48 }, (_, i) => ({
    id: `r-${i}`,
    station_id: 'RHIZO-STN-01',
    timestamp: '2026-12-09T10:00:00Z',
    connection_type: '4G_LTE_SIM7600',
    power: { battery_voltage: 12.6, battery_percent: 88, solar_charging: true },
    raw: { ph: 7.4, ec_ms_cm: 38.4, salinity_ppt: 24.5, water_temp_c: 28.3, water_level_cm: 64.2 },
    calibrated: { ph: 7.4, ec_ms_cm: 38.4, salinity_ppt: 24.5, water_temp_c: 28.3, water_level_cm: 64.2 },
    calibration_applied: { ph_offset: 0, salinity_offset_ppt: 0, ec_offset_ms_cm: 0 },
  }));

  const captures: VisionCapture[] = [
    {
      id: 'c-1',
      station_id: 'RHIZO-STN-01',
      timestamp: '2026-12-09T09:00:00Z',
      event_type: 'THREAT_CHECK',
      mangrove_status: 'HUMAN_PRESENCE',
      confidence: 0.94,
      human_detected: true,
      physical_damage_detected: false,
      detections: [],
      image_url: '/img.jpg',
      verification_status: 'Confirmed Threat',
      sensor_snapshot: readings[0].calibrated,
    },
    {
      id: 'c-2',
      station_id: 'RHIZO-STN-01',
      timestamp: '2026-12-09T09:30:00Z',
      event_type: 'HEALTH_CHECK',
      mangrove_status: 'LEAF_DISCOLORATION',
      confidence: 0.78,
      human_detected: false,
      physical_damage_detected: false,
      detections: [],
      image_url: '/img.jpg',
      verification_status: 'False Positive',
      sensor_snapshot: readings[0].calibrated,
    },
    {
      id: 'c-3',
      station_id: 'RHIZO-STN-01',
      timestamp: '2026-12-09T10:00:00Z',
      event_type: 'THREAT_CHECK',
      mangrove_status: 'PHYSICAL_DAMAGE',
      confidence: 0.91,
      human_detected: false,
      physical_damage_detected: true,
      detections: [],
      image_url: '/img.jpg',
      verification_status: 'Resolved',
      sensor_snapshot: readings[0].calibrated,
    },
  ];

  const alerts: IncidentAlert[] = [
    {
      id: 'a-1',
      station_id: 'RHIZO-STN-01',
      timestamp: '2026-12-09T09:00:00Z',
      source: 'RPI5_VISION',
      severity: 'critical',
      title: 'Human Presence',
      description: 'Test',
      acknowledged: true,
      verification_status: 'Confirmed Threat',
      notifications: [
        {
          id: 'n-1',
          alert_id: 'a-1',
          channel: 'SMS + Email Webhook',
          recipient: 'MENRO',
          dispatched_at: '2026-12-09T09:00:01Z',
          status: 'Delivered',
          latency_ms: 820,
        },
        {
          id: 'n-2',
          alert_id: 'a-1',
          channel: 'SMS + Email Webhook',
          recipient: 'MENRO',
          dispatched_at: '2026-12-09T09:00:02Z',
          status: 'Acknowledged',
          latency_ms: 1180,
        },
      ],
    },
  ];

  const metrics = computeThesisMetrics(readings, captures, alerts);
  assert.equal(metrics.validReadingPercent, 100);
  assert.equal(metrics.avgNotificationLatencyMs, 1000);
  assert.equal(metrics.confirmedThreats, 1);
  assert.equal(metrics.falsePositives, 1);
  assert.equal(metrics.resolvedCount, 1);
  assert.equal(metrics.reviewConfirmationPercent, 50);
  const partial = computeThesisMetrics(readings.slice(0, 1), [], []);
  assert.equal(partial.validReadingPercent, 100);
  assert.equal(partial.avgNotificationLatencyMs, null);
  assert.equal(partial.reviewConfirmationPercent, null);
});

test('filterVisionCaptures filters accurately across all tabs', () => {
  const sample: VisionCapture[] = [
    {
      id: '1',
      station_id: 'RHIZO-STN-01',
      timestamp: '2026-12-09T08:00:00Z',
      event_type: 'HEALTH',
      mangrove_status: 'HEALTHY',
      confidence: 0.95,
      human_detected: false,
      physical_damage_detected: false,
      detections: [],
      image_url: '',
      verification_status: 'Resolved',
      sensor_snapshot: { ph: 7.4, ec_ms_cm: 38, salinity_ppt: 24, water_temp_c: 28, water_level_cm: 60 },
    },
    {
      id: '2',
      station_id: 'RHIZO-STN-01',
      timestamp: '2026-12-09T09:00:00Z',
      event_type: 'INTRUSION',
      mangrove_status: 'HUMAN_PRESENCE',
      confidence: 0.94,
      human_detected: true,
      physical_damage_detected: false,
      detections: [],
      image_url: '',
      verification_status: 'Confirmed Threat',
      sensor_snapshot: { ph: 7.4, ec_ms_cm: 38, salinity_ppt: 24, water_temp_c: 28, water_level_cm: 60 },
    },
    {
      id: '3',
      station_id: 'RHIZO-STN-01',
      timestamp: '2026-12-09T10:00:00Z',
      event_type: 'DAMAGE',
      mangrove_status: 'PHYSICAL_DAMAGE',
      confidence: 0.89,
      human_detected: false,
      physical_damage_detected: true,
      detections: [],
      image_url: '',
      verification_status: 'Unverified',
      sensor_snapshot: { ph: 7.4, ec_ms_cm: 38, salinity_ppt: 24, water_temp_c: 28, water_level_cm: 60 },
    },
  ];

  assert.equal(filterVisionCaptures(sample, 'ALL').length, 3);
  assert.equal(filterVisionCaptures(sample, 'CANOPY_HEALTH').length, 1);
  assert.equal(filterVisionCaptures(sample, 'HUMAN_PRESENCE').length, 1);
  assert.equal(filterVisionCaptures(sample, 'PHYSICAL_DAMAGE').length, 1);
});

test('generateTelemetryCsv outputs valid multi-section CSV and escapes commas/quotes', () => {
  const csv = generateTelemetryCsv([], [], [
    {
      id: 'alert-1',
      station_id: 'RHIZO-STN-01',
      timestamp: '2026-12-09T10:00:00Z',
      source: 'RPI5_VISION',
      severity: 'critical',
      title: 'Alert, "Quoted"',
      description: 'Test, description',
      acknowledged: false,
      verification_status: 'Unverified',
      notifications: [],
    },
  ]);

  assert.match(csv, /SECTION 1: ESP32 COASTAL TELEMETRY LOGS/);
  assert.match(csv, /SECTION 2: RASPBERRY PI 5 AI VISION DETECTIONS/);
  assert.match(csv, /"Alert, ""Quoted"""/);
});

test('validateIngestionPayload enforces ESP32 + RPi5 JSON contract', () => {
  const validResult = validateIngestionPayload({
    station_id: 'RHIZO-STN-01',
    timestamp: '2026-12-10T03:15:00Z',
    connection_type: '4G_LTE_SIM7600',
    power: { battery_voltage: 12.6, battery_percent: 88, solar_charging: true },
    esp32_sensors: {
      ph: 7.42,
      ec_ms_cm: 38.4,
      salinity_ppt: 24.5,
      water_temp_c: 28.3,
      water_level_cm: 64.2,
    },
  });
  assert.equal(validResult.valid, true);

  const invalidResult = validateIngestionPayload({
    station_id: '',
    timestamp: 'not-a-date',
  });
  assert.equal(invalidResult.valid, false);
});

import {
  formatFullTimestamp,
  formatManilaTime,
  getCertaintyLabel,
  getPlainMetricStatus,
  getSanctuaryHealthSummary,
  shouldDebounceAlert,
} from './telemetryLogic';

test('getPlainMetricStatus returns caretaker-friendly labels', () => {
  assert.equal(getPlainMetricStatus('ph', 7.4, DEFAULT_THRESHOLDS).label, 'Balanced Water');
  assert.equal(getPlainMetricStatus('salinity_ppt', 22.0, DEFAULT_THRESHOLDS).label, 'Ideal Brackish Water');
  assert.equal(getPlainMetricStatus('water_temp_c', 28.0, DEFAULT_THRESHOLDS).label, 'Comfortable Temp');
  assert.equal(getPlainMetricStatus('water_level_cm', 70.0, DEFAULT_THRESHOLDS).label, 'Normal Tide Depth');
  assert.equal(getPlainMetricStatus('ph', 5.2, DEFAULT_THRESHOLDS).label, 'Too Acidic');
});

test('getCertaintyLabel formats a model score without implying accuracy', () => {
  assert.equal(getCertaintyLabel(0.95), 'Model score 95%');
  assert.equal(getCertaintyLabel(0.84), 'Model score 84%');
});

test('getSanctuaryHealthSummary summarizes healthy, attention, and offline station states', () => {
  const healthy = getSanctuaryHealthSummary(undefined, undefined, [], DEFAULT_THRESHOLDS);
  assert.equal(healthy.tone, 'attention');
  assert.match(healthy.headline, /Waiting for station readings/);

  const offline = getSanctuaryHealthSummary(undefined, undefined, [], DEFAULT_THRESHOLDS, false);
  assert.equal(offline.tone, 'critical');
  assert.match(offline.headline, /Station Offline/);

  const attention = getSanctuaryHealthSummary(
    undefined,
    undefined,
    [
      {
        id: 'a-warn',
        station_id: 'RHIZO-STN-01',
        timestamp: '2026-12-09T10:00:00Z',
        source: 'RPI5_VISION',
        severity: 'warning',
        title: 'Visible Leaf Discoloration Indicator',
        description: 'Yellowing leaves noticed.',
        capture_id: 'cap-1',
        acknowledged: false,
        verification_status: 'Unverified',
        notifications: [],
      },
    ],
    DEFAULT_THRESHOLDS
  );
  assert.equal(attention.tone, 'attention');
  assert.match(attention.headline, /Mangrove Area Needs Attention/);
});

test('DEFAULT_THRESHOLDS include literature/expert source citations and shouldDebounceAlert suppresses duplicates in 10m window', () => {
  assert.ok(DEFAULT_THRESHOLDS.ph.source.length > 5);
  assert.ok(DEFAULT_THRESHOLDS.salinity_ppt.source.length > 5);
  assert.ok(DEFAULT_THRESHOLDS.water_temp_c.source.length > 5);
  assert.ok(DEFAULT_THRESHOLDS.water_level_cm.source.length > 5);

  const existing: IncidentAlert[] = [
    {
      id: 'alt-1',
      station_id: 'RHIZO-STN-01',
      timestamp: '2026-12-10T03:00:00Z',
      source: 'ESP32_HYDROLOGY',
      severity: 'critical',
      title: 'Acidic Water pH Drop',
      description: 'Low pH',
      metric_key: 'ph',
      acknowledged: false,
      verification_status: 'Unverified',
      notifications: [],
    },
  ];

  assert.equal(
    shouldDebounceAlert(
      existing,
      { metric_key: 'ph', source: 'ESP32_HYDROLOGY', title: 'Acidic Water pH Drop' },
      '2026-12-10T03:05:00Z',
      10
    ),
    true
  );
  assert.equal(
    shouldDebounceAlert(
      existing,
      { metric_key: 'ph', source: 'ESP32_HYDROLOGY', title: 'Acidic Water pH Drop' },
      '2026-12-10T03:15:00Z',
      10
    ),
    false
  );
});

test('formatManilaTime and formatFullTimestamp convert UTC ISO timestamps to Asia/Manila (UTC+8)', () => {
  // 2026-12-10T01:30:00Z -> 09:30 in Asia/Manila
  assert.equal(formatManilaTime('2026-12-10T01:30:00Z'), '09:30');
  assert.match(formatFullTimestamp('2026-12-10T01:30:00Z'), /09:30:00/);
});


