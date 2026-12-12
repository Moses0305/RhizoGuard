import { STATIONS } from '../utils/stations';
import type {
  AuditLogEntry,
  CloudIntegrationConfig,
  IncidentAlert,
  RawSensorValues,
  SensorReading,
  StationDeviceStatus,
  VisionCapture,
} from '../types/telemetry.ts';
import { applyCalibration, DEFAULT_CALIBRATION, roundTo } from '../utils/telemetryLogic.ts';

export const STATION_ID = STATIONS[0].id;

export const VISION_IMAGE_PATHS = {
  HEALTHY: '/src/assets/images/mangrove_healthy_canopy_1796843616248.jpg',
  LEAF_DISCOLORATION: '/src/assets/images/mangrove_leaf_discoloration_1796843616295.jpg',
  HUMAN_PRESENCE: '/src/assets/images/mangrove_human_intrusion_1796843617460.jpg',
  PHYSICAL_DAMAGE: '/src/assets/images/mangrove_physical_damage_1796843616204.jpg',
  LEAF_LOSS: '/src/assets/images/mangrove_leaf_loss_1796843617040.jpg',
};

export const DEFAULT_CLOUD_CONFIG: CloudIntegrationConfig = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  lguWebhookUrl: '',
  lguRecipientLabel: 'MENRO / Bantay Dagat Coastal Desk',
  mode: 'SIMULATION',
};

export function createSeedSensorReadings(anchorIso = '2026-12-09T11:00:00Z'): SensorReading[] {
  const anchorMs = Date.parse(anchorIso);
  const readings: SensorReading[] = [];

  // 48 readings spanning the last 24 hours (every 30 minutes)
  for (let i = 47; i >= 0; i--) {
    const ts = new Date(anchorMs - i * 30 * 60 * 1000);
    const hourFrac = (47 - i) / 2; // 0 .. 23.5 hours

    // Semi-diurnal estuarine tidal curve (approx 12.4h cycle)
    const tidePhase = (hourFrac / 12.4) * Math.PI * 2;
    const waterLevelCm = roundTo(78 + Math.sin(tidePhase) * 34 + Math.cos(tidePhase * 0.5) * 6, 1);

    // Diurnal coastal water temperature curve (26.4°C dawn -> 30.8°C afternoon)
    const tempPhase = ((hourFrac - 4) / 24) * Math.PI * 2;
    const waterTempC = roundTo(28.4 + Math.sin(tempPhase) * 1.9, 2);

    // Salinity rises gently with incoming high tide (19.5 - 26.8 ppt)
    const salinityPpt = roundTo(23.2 + Math.sin(tidePhase) * 2.9 + ((i % 3) - 1) * 0.15, 2);
    const ecMsCm = roundTo((salinityPpt / 0.645) * (1 + 0.02 * (waterTempC - 25)), 2);

    // Estuarine pH (7.15 - 7.65), slight drop during low-tide freshwater runoff around hour 6
    const runoffDip = Math.abs(hourFrac - 6) < 1.5 ? -0.35 : 0;
    const ph = roundTo(7.42 + Math.sin(tidePhase * 0.8) * 0.16 + runoffDip, 2);

    // Solar charging peaks during daytime hours (6:00 - 17:00)
    const localHour = ts.getUTCHours();
    const isDaylight = localHour >= 6 && localHour <= 17;
    const batteryPercent = Math.min(98, Math.max(71, Math.round(82 + Math.sin(tempPhase) * 11)));
    const batteryVoltage = roundTo(12.1 + (batteryPercent / 100) * 1.15, 2);

    const raw: RawSensorValues = {
      ph,
      ec_ms_cm: ecMsCm,
      salinity_ppt: salinityPpt,
      water_temp_c: waterTempC,
      water_level_cm: waterLevelCm,
    };

    readings.push({
      id: `seed-rd-${48 - i}`,
      station_id: STATION_ID,
      timestamp: ts.toISOString(),
      connection_type: i % 5 === 0 ? 'WIFI' : '4G_LTE_SIM7600',
      power: {
        battery_voltage: batteryVoltage,
        battery_percent: batteryPercent,
        solar_charging: isDaylight,
      },
      raw,
      calibrated: applyCalibration(raw, DEFAULT_CALIBRATION),
      calibration_applied: { ...DEFAULT_CALIBRATION },
    });
  }

  return readings;
}

export function createSeedVisionCaptures(anchorIso = '2026-12-09T11:00:00Z'): VisionCapture[] {
  const anchorMs = Date.parse(anchorIso);
  const minsAgo = (m: number) => new Date(anchorMs - m * 60 * 1000).toISOString();

  return [
    {
      id: 'cap-106',
      station_id: STATION_ID,
      timestamp: minsAgo(14),
      event_type: 'SCHEDULED_HEALTH_CHECK',
      mangrove_status: 'LEAF_DISCOLORATION',
      confidence: 0.91,
      model_version: 'rhizoguard-vis-v1.0-mock',
      discoloration_score: 0.38,
      leaf_count: 142,
      canopy_coverage_pct: 79,
      human_detected: false,
      physical_damage_detected: false,
      detections: [
        { label: 'leaf_discoloration', confidence: 0.91, bbox: [175, 125, 475, 360] },
        { label: 'healthy_foliage', confidence: 0.87, bbox: [410, 40, 625, 215] },
      ],
      image_url: VISION_IMAGE_PATHS.LEAF_DISCOLORATION,
      verification_status: 'Unverified',
      sensor_snapshot: {
        ph: 7.31,
        ec_ms_cm: 41.2,
        salinity_ppt: 25.4,
        water_temp_c: 29.8,
        water_level_cm: 88.5,
      },
    },
    {
      id: 'cap-105',
      station_id: STATION_ID,
      timestamp: minsAgo(95),
      event_type: 'MOTION_TRIGGER_OBSERVATION',
      mangrove_status: 'HUMAN_PRESENCE',
      confidence: 0.95,
      model_version: 'rhizoguard-vis-v1.0-mock',
      discoloration_score: 0.08,
      leaf_count: 118,
      canopy_coverage_pct: 74,
      human_detected: true,
      physical_damage_detected: false,
      detections: [
        { label: 'human_presence', confidence: 0.95, bbox: [190, 140, 300, 315] },
        { label: 'cutting_tool_detected', confidence: 0.86, bbox: [255, 222, 308, 296] },
        { label: 'wooden_vessel', confidence: 0.89, bbox: [185, 108, 385, 188] },
      ],
      image_url: VISION_IMAGE_PATHS.HUMAN_PRESENCE,
      verification_status: 'Confirmed Threat',
      verification_notes: 'Bantay Dagat patrol confirmed unauthorized cutting activity after human review.',
      sensor_snapshot: {
        ph: 7.28,
        ec_ms_cm: 36.5,
        salinity_ppt: 22.1,
        water_temp_c: 28.9,
        water_level_cm: 41.2,
      },
    },
    {
      id: 'cap-104',
      station_id: STATION_ID,
      timestamp: minsAgo(210),
      event_type: 'STRUCTURAL_ANOMALY_SCAN',
      mangrove_status: 'PHYSICAL_DAMAGE',
      confidence: 0.89,
      model_version: 'rhizoguard-vis-v1.0-mock',
      discoloration_score: 0.14,
      leaf_count: 96,
      canopy_coverage_pct: 68,
      human_detected: false,
      physical_damage_detected: true,
      detections: [
        { label: 'broken_branch', confidence: 0.89, bbox: [270, 130, 465, 260] },
        { label: 'damaged_prop_root', confidence: 0.84, bbox: [160, 240, 505, 405] },
      ],
      image_url: VISION_IMAGE_PATHS.PHYSICAL_DAMAGE,
      verification_status: 'Confirmed Threat',
      verification_notes: 'Sapling stilt roots snapped following boat wake intrusion.',
      sensor_snapshot: {
        ph: 7.39,
        ec_ms_cm: 38.1,
        salinity_ppt: 23.4,
        water_temp_c: 27.6,
        water_level_cm: 53.8,
      },
    },
    {
      id: 'cap-103',
      station_id: STATION_ID,
      timestamp: minsAgo(360),
      event_type: 'CANOPY_DENSITY_SURVEY',
      mangrove_status: 'LEAF_LOSS',
      confidence: 0.84,
      model_version: 'rhizoguard-vis-v1.0-mock',
      discoloration_score: 0.22,
      leaf_count: 82,
      canopy_coverage_pct: 61,
      human_detected: false,
      physical_damage_detected: false,
      detections: [
        { label: 'leaf_loss', confidence: 0.84, bbox: [140, 30, 580, 355] },
      ],
      image_url: VISION_IMAGE_PATHS.LEAF_LOSS,
      verification_status: 'False Positive',
      verification_notes: 'Seasonal wind-shed cluster on adjacent deadwood snag outside plot.',
      sensor_snapshot: {
        ph: 7.05,
        ec_ms_cm: 34.8,
        salinity_ppt: 21.3,
        water_temp_c: 26.9,
        water_level_cm: 62.4,
      },
    },
    {
      id: 'cap-102',
      station_id: STATION_ID,
      timestamp: minsAgo(540),
      event_type: 'SCHEDULED_HEALTH_CHECK',
      mangrove_status: 'HEALTHY',
      confidence: 0.97,
      model_version: 'rhizoguard-vis-v1.0-mock',
      discoloration_score: 0.04,
      leaf_count: 164,
      canopy_coverage_pct: 91,
      human_detected: false,
      physical_damage_detected: false,
      detections: [
        { label: 'healthy_canopy', confidence: 0.97, bbox: [200, 10, 630, 265] },
        { label: 'prop_root_network', confidence: 0.93, bbox: [185, 220, 630, 465] },
      ],
      image_url: VISION_IMAGE_PATHS.HEALTHY,
      verification_status: 'Resolved',
      verification_notes: 'Baseline canopy chlorophyll visual indicator nominal.',
      sensor_snapshot: {
        ph: 7.46,
        ec_ms_cm: 39.2,
        salinity_ppt: 24.6,
        water_temp_c: 27.8,
        water_level_cm: 94.1,
      },
    },
  ];
}

export function createSeedAlerts(anchorIso = '2026-12-09T11:00:00Z'): IncidentAlert[] {
  const anchorMs = Date.parse(anchorIso);
  const minsAgo = (m: number) => new Date(anchorMs - m * 60 * 1000).toISOString();

  return [
    {
      id: 'alt-204',
      station_id: STATION_ID,
      timestamp: minsAgo(14),
      source: 'RPI5_VISION',
      severity: 'warning',
      title: 'Visible Leaf Discoloration Indicator',
      description:
        'Visual indicator classifier flagged yellowing foliage on Rhizophora apiculata (91% confidence) for ranger review.',
      capture_id: 'cap-106',
      acknowledged: false,
      verification_status: 'Unverified',
      notifications: [
        {
          id: 'ntf-304',
          alert_id: 'alt-204',
          channel: 'SMS + Email Webhook',
          recipient: 'MENRO / Bantay Dagat Coastal Desk',
          dispatched_at: minsAgo(13.9),
          status: 'Delivered',
          latency_ms: 940,
          http_status: 200,
        },
      ],
    },
    {
      id: 'alt-203',
      station_id: STATION_ID,
      timestamp: minsAgo(95),
      source: 'RPI5_VISION',
      severity: 'observation',
      title: 'Human Presence Observation',
      description:
        'Raspberry Pi 5 visual detector logged human activity near Rhizophora apiculata (95% confidence). Logged as observation; confirmed on review by ranger.',
      capture_id: 'cap-105',
      acknowledged: true,
      verification_status: 'Confirmed Threat',
      notifications: [
        {
          id: 'ntf-303',
          alert_id: 'alt-203',
          channel: 'SMS + Email Webhook',
          recipient: 'MENRO / Bantay Dagat Coastal Desk',
          dispatched_at: minsAgo(94.98),
          status: 'Acknowledged',
          latency_ms: 780,
          http_status: 200,
        },
      ],
    },
    {
      id: 'alt-202',
      station_id: STATION_ID,
      timestamp: minsAgo(210),
      source: 'RPI5_VISION',
      severity: 'critical',
      title: 'Visible Structural Damage Indicator',
      description:
        'Visual indicator of broken branches and severed prop roots flagged by Pi Camera Module 3 (89% confidence).',
      capture_id: 'cap-104',
      acknowledged: true,
      verification_status: 'Confirmed Threat',
      notifications: [
        {
          id: 'ntf-302',
          alert_id: 'alt-202',
          channel: 'SMS + Email Webhook',
          recipient: 'MENRO / Bantay Dagat Coastal Desk',
          dispatched_at: minsAgo(209.98),
          status: 'Acknowledged',
          latency_ms: 1120,
          http_status: 200,
        },
      ],
    },
    {
      id: 'alt-201',
      station_id: STATION_ID,
      timestamp: minsAgo(360),
      source: 'RPI5_VISION',
      severity: 'warning',
      title: 'Visible Canopy Thinning / Leaf Loss Indicator',
      description:
        'Visual indicator segmentation flagged leaf loss on peripheral quadrant (84% confidence).',
      capture_id: 'cap-103',
      acknowledged: true,
      verification_status: 'False Positive',
      notifications: [
        {
          id: 'ntf-301',
          alert_id: 'alt-201',
          channel: 'LGU Webhook',
          recipient: 'MENRO / Bantay Dagat Coastal Desk',
          dispatched_at: minsAgo(359.98),
          status: 'Delivered',
          latency_ms: 860,
          http_status: 200,
        },
      ],
    },
  ];
}

export function createSeedDeviceStatus(anchorIso = '2026-12-09T11:00:00Z'): StationDeviceStatus {
  return {
    device_id: STATION_ID,
    gateway_type: 'Raspberry Pi 5 Gateway + ESP32 MQTT Node (Mock)',
    status: 'ONLINE',
    last_heartbeat_at: anchorIso,
    offline_threshold_seconds: 120,
    firmware_mode: 'MOCK_PRESENTATION',
  };
}

export function createSeedAuditLogs(anchorIso = '2026-12-09T11:00:00Z'): AuditLogEntry[] {
  const anchorMs = Date.parse(anchorIso);
  const minsAgo = (m: number) => new Date(anchorMs - m * 60 * 1000).toISOString();
  return [
    {
      id: 'aud-102',
      timestamp: minsAgo(90),
      actor_role: 'PERSONNEL',
      action: 'VERIFY_CAPTURE',
      target: 'cap-105',
      details: 'Marked human presence observation as Confirmed Threat after ranger patrol check.',
    },
    {
      id: 'aud-101',
      timestamp: minsAgo(350),
      actor_role: 'PERSONNEL',
      action: 'VERIFY_CAPTURE',
      target: 'cap-103',
      details: 'Marked leaf loss indicator as False Positive (seasonal wind-shed outside plot).',
    },
  ];
}
