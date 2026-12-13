import type {
  AlertThresholds,
  CalibrationConfig,
  IncidentAlert,
  IngestionPayload,
  MangroveHealthStatus,
  RawSensorValues,
  SensorReading,
  ThesisMetrics,
  VisionCapture,
  VisionCategoryFilter,
} from '../types/telemetry';

export const DEFAULT_CALIBRATION: CalibrationConfig = {
  ph_offset: 0.0,
  salinity_offset_ppt: 0.0,
  ec_offset_ms_cm: 0.0,
};

export const DEFAULT_THRESHOLDS: AlertThresholds = {
  ph: {
    min: 6.5,
    max: 8.5,
    source: 'DENR DAO 2016-08 Class SC Marine/Estuarine Water Quality',
  },
  salinity_ppt: {
    min: 15.0,
    max: 35.0,
    source: 'Kathiresan & Bingham (2001) — Rhizophora apiculata brackish tolerance',
  },
  water_temp_c: {
    min: 23.0,
    max: 33.5,
    source: 'BFAR Estuarine Mangrove & Coastal Thermal Guidelines',
  },
  water_level_cm: {
    min: 25.0,
    max: 145.0,
    source: 'Tawsan Ecopark Tidal Datum Reference (JSN-SR04T)',
  },
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function roundTo(value: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/**
 * Temperature-compensated estuarine salinity estimation (simplified PSS-78 approximation)
 * Reference temperature: 25.0 °C with 2.0% / °C conductivity compensation coefficient.
 */
export function calculateTemperatureCompensatedSalinity(
  rawEcMsCm: number,
  waterTempC: number
): { compensatedEcMsCm: number; salinityPpt: number } {
  const alpha = 0.02;
  const tempDiff = waterTempC - 25.0;
  const divisor = Math.max(0.5, 1 + alpha * tempDiff);
  const ec25 = Math.max(0, rawEcMsCm / divisor);

  // Estuarine conversion factor for Rhizophora brackish water (approx 0.645 ppt per mS/cm @25C)
  const salinityPpt = roundTo(ec25 * 0.645, 2);
  return {
    compensatedEcMsCm: roundTo(ec25, 2),
    salinityPpt,
  };
}

export function applyCalibration(
  raw: RawSensorValues,
  calibration: CalibrationConfig
): RawSensorValues {
  const calibratedPh = roundTo(clamp(raw.ph + calibration.ph_offset, 0, 14), 2);
  const calibratedEc = roundTo(Math.max(0, raw.ec_ms_cm + calibration.ec_offset_ms_cm), 2);
  const comp = calculateTemperatureCompensatedSalinity(calibratedEc, raw.water_temp_c);

  // If raw.salinity_ppt was explicitly supplied, apply offset on top of temperature-compensated delta
  const baseSalinity =
    raw.salinity_ppt > 0 && raw.ec_ms_cm > 0
      ? roundTo(
          Math.max(
            0,
            raw.salinity_ppt +
              calibration.salinity_offset_ppt +
              calibration.ec_offset_ms_cm * 0.645 -
              (raw.water_temp_c - 25.0) * 0.12
          ),
          2
        )
      : roundTo(Math.max(0, comp.salinityPpt + calibration.salinity_offset_ppt), 2);

  return {
    ph: calibratedPh,
    ec_ms_cm: calibratedEc,
    salinity_ppt: baseSalinity,
    water_temp_c: roundTo(raw.water_temp_c, 2),
    water_level_cm: roundTo(Math.max(0, raw.water_level_cm), 1),
  };
}

export interface ThresholdViolation {
  metric_key: keyof RawSensorValues;
  severity: 'warning' | 'critical';
  title: string;
  description: string;
  metric_value: number;
  threshold_summary: string;
}

export function evaluateSensorThresholds(
  calibrated: RawSensorValues,
  thresholds: AlertThresholds
): ThresholdViolation[] {
  const violations: ThresholdViolation[] = [];

  if (calibrated.ph < thresholds.ph.min || calibrated.ph > thresholds.ph.max) {
    const isAcidic = calibrated.ph < thresholds.ph.min;
    const delta = isAcidic
      ? thresholds.ph.min - calibrated.ph
      : calibrated.ph - thresholds.ph.max;
    violations.push({
      metric_key: 'ph',
      severity: delta >= 0.7 ? 'critical' : 'warning',
      title: isAcidic ? 'Acidic Water pH Drop' : 'Alkaline Water pH Spike',
      description: `Calibrated estuarine pH measured ${calibrated.ph.toFixed(2)} pH (safe band ${thresholds.ph.min.toFixed(1)}–${thresholds.ph.max.toFixed(1)} pH).`,
      metric_value: calibrated.ph,
      threshold_summary: `${thresholds.ph.min.toFixed(1)}–${thresholds.ph.max.toFixed(1)} pH`,
    });
  }

  if (
    calibrated.salinity_ppt < thresholds.salinity_ppt.min ||
    calibrated.salinity_ppt > thresholds.salinity_ppt.max
  ) {
    const isLow = calibrated.salinity_ppt < thresholds.salinity_ppt.min;
    const delta = isLow
      ? thresholds.salinity_ppt.min - calibrated.salinity_ppt
      : calibrated.salinity_ppt - thresholds.salinity_ppt.max;
    violations.push({
      metric_key: 'salinity_ppt',
      severity: delta >= 5.0 ? 'critical' : 'warning',
      title: isLow ? 'Freshwater Dilution / Low Salinity' : 'Hypersaline Estuarine Spike',
      description: `Temperature-compensated salinity reached ${calibrated.salinity_ppt.toFixed(2)} ppt (EC ${calibrated.ec_ms_cm.toFixed(1)} mS/cm).`,
      metric_value: calibrated.salinity_ppt,
      threshold_summary: `${thresholds.salinity_ppt.min.toFixed(1)}–${thresholds.salinity_ppt.max.toFixed(1)} ppt`,
    });
  }

  if (
    calibrated.water_temp_c < thresholds.water_temp_c.min ||
    calibrated.water_temp_c > thresholds.water_temp_c.max
  ) {
    const isHot = calibrated.water_temp_c > thresholds.water_temp_c.max;
    violations.push({
      metric_key: 'water_temp_c',
      severity: Math.abs(calibrated.water_temp_c - (isHot ? thresholds.water_temp_c.max : thresholds.water_temp_c.min)) >= 2.5 ? 'critical' : 'warning',
      title: isHot ? 'Elevated Water Temperature' : 'Cold Estuarine Water Drop',
      description: `DS18B20 submerged probe recorded ${calibrated.water_temp_c.toFixed(1)} °C outside configured range.`,
      metric_value: calibrated.water_temp_c,
      threshold_summary: `${thresholds.water_temp_c.min.toFixed(1)}–${thresholds.water_temp_c.max.toFixed(1)} °C`,
    });
  }

  if (
    calibrated.water_level_cm < thresholds.water_level_cm.min ||
    calibrated.water_level_cm > thresholds.water_level_cm.max
  ) {
    const isHigh = calibrated.water_level_cm > thresholds.water_level_cm.max;
    violations.push({
      metric_key: 'water_level_cm',
      severity: isHigh && calibrated.water_level_cm - thresholds.water_level_cm.max >= 15 ? 'critical' : 'warning',
      title: isHigh ? 'High Tide Surge Warning' : 'Extreme Low Tide Exposure',
      description: `JSN-SR04T ultrasonic level measured ${calibrated.water_level_cm.toFixed(1)} cm relative to datum.`,
      metric_value: calibrated.water_level_cm,
      threshold_summary: `${thresholds.water_level_cm.min.toFixed(0)}–${thresholds.water_level_cm.max.toFixed(0)} cm`,
    });
  }

  return violations;
}

export interface VisionThreatEvaluation {
  shouldAlert: boolean;
  severity: 'observation' | 'warning' | 'critical';
  title: string;
  description: string;
}

export function evaluateVisionThreat(capture: {
  mangrove_status: MangroveHealthStatus;
  confidence: number;
  human_detected: boolean;
  physical_damage_detected: boolean;
}): VisionThreatEvaluation {
  const pct = Math.round(capture.confidence * 100);

  if (capture.human_detected || capture.mangrove_status === 'HUMAN_PRESENCE') {
    return {
      shouldAlert: true,
      severity: 'observation',
      title: 'Human Presence Observation',
      description: `A person was detected near Rhizophora apiculata (${pct}% confidence). Review the activity in the photo before determining a cause or threat.`,
    };
  }

  if (capture.physical_damage_detected || capture.mangrove_status === 'PHYSICAL_DAMAGE') {
    return {
      shouldAlert: true,
      severity: 'critical',
      title: 'Visible Structural Damage Indicator',
      description: `Visual indicator of broken branches or severed prop roots flagged by Pi Camera Module 3 (${pct}% confidence).`,
    };
  }

  if (capture.mangrove_status === 'LEAF_LOSS' || capture.mangrove_status === 'CANOPY_CHANGE') {
    return {
      shouldAlert: true,
      severity: capture.confidence >= 0.85 ? 'critical' : 'warning',
      title:
        capture.mangrove_status === 'LEAF_LOSS'
          ? 'Visible Canopy Thinning / Leaf Loss Indicator'
          : 'Visible Canopy Structure Shift Indicator',
      description: `Visual indicator model flagged ${capture.mangrove_status.toLowerCase().replace('_', ' ')} (${pct}% confidence) for ranger review.`,
    };
  }

  if (capture.mangrove_status === 'LEAF_DISCOLORATION') {
    return {
      shouldAlert: true,
      severity: capture.confidence >= 0.9 ? 'warning' : 'warning',
      title: 'Visible Leaf Discoloration Indicator',
      description: `Visual indicator classifier flagged yellowing foliage on Rhizophora apiculata (${pct}% confidence) for human verification.`,
    };
  }

  return {
    shouldAlert: false,
    severity: 'observation',
    title: capture.mangrove_status === 'UNASSESSED' ? 'Plant condition unassessed' : 'Healthy Canopy Visual Indicator',
    description: capture.mangrove_status === 'UNASSESSED' ? 'No plant condition result is available.' :
      `Routine check recorded no detected visual stress (${pct}% confidence).`,
  };
}

export function shouldDebounceAlert(
  existingAlerts: IncidentAlert[],
  matchKey: { metric_key?: string; source: IncidentAlert['source']; title: string; station_id?: string },
  timestampIso: string,
  cooldownMinutes = 10
): boolean {
  const targetMs = Date.parse(timestampIso);
  if (Number.isNaN(targetMs)) return false;
  const windowMs = cooldownMinutes * 60 * 1000;

  return existingAlerts.some((a) => {
    if (matchKey.station_id && a.station_id !== matchKey.station_id) return false;
    const sameTarget = matchKey.metric_key
      ? a.metric_key === matchKey.metric_key && a.title === matchKey.title
      : a.source === matchKey.source && a.title === matchKey.title;
    if (!sameTarget) return false;
    const prevMs = Date.parse(a.timestamp);
    return !Number.isNaN(prevMs) && Math.abs(targetMs - prevMs) <= windowMs;
  });
}

export function filterVisionCaptures(
  captures: VisionCapture[],
  category: VisionCategoryFilter
): VisionCapture[] {
  if (category === 'ALL') return captures;
  if (category === 'HUMAN_PRESENCE') {
    return captures.filter(
      (c) => c.human_detected || c.mangrove_status === 'HUMAN_PRESENCE'
    );
  }
  if (category === 'PHYSICAL_DAMAGE') {
    return captures.filter(
      (c) => c.physical_damage_detected || c.mangrove_status === 'PHYSICAL_DAMAGE'
    );
  }
  return captures.filter(
    (c) =>
      !c.physical_damage_detected &&
      c.mangrove_status !== 'HUMAN_PRESENCE' &&
      c.mangrove_status !== 'PHYSICAL_DAMAGE'
  );
}

export function computeThesisMetrics(
  readings: SensorReading[],
  captures: VisionCapture[],
  alerts: IncidentAlert[]
): ThesisMetrics {
  const totalAlerts = alerts.length;
  const criticalAlerts = alerts.filter((a) => a.severity === 'critical').length;
  const warningAlerts = alerts.filter((a) => a.severity === 'warning').length;

  const allNotifications = alerts.flatMap((a) => a.notifications)
    .filter((entry) => Number.isFinite(entry.latency_ms) && entry.latency_ms >= 0);
  const avgNotificationLatencyMs =
    allNotifications.length > 0
      ? Math.round(
          allNotifications.reduce((acc, n) => acc + n.latency_ms, 0) / allNotifications.length
        )
      : null;

  const confirmedThreats = captures.filter(
    (c) => c.verification_status === 'Confirmed Threat'
  ).length;
  const falsePositives = captures.filter(
    (c) => c.verification_status === 'False Positive'
  ).length;
  const resolvedCount = captures.filter((c) => c.verification_status === 'Resolved').length;
  const unverifiedCount = captures.filter((c) => c.verification_status === 'Unverified').length;

  const evaluatedTotal = confirmedThreats + falsePositives;
  const reviewConfirmationPercent =
    evaluatedTotal > 0
      ? roundTo((confirmedThreats / evaluatedTotal) * 100, 1)
      : null;

  const validReadings = readings.filter(
    (r) =>
      Number.isFinite(r.calibrated.ph) &&
      Number.isFinite(r.calibrated.ec_ms_cm) &&
      Number.isFinite(r.calibrated.salinity_ppt) &&
      Number.isFinite(r.calibrated.water_temp_c) &&
      Number.isFinite(r.calibrated.water_level_cm)
  ).length;
  const validReadingPercent = readings.length ? roundTo((validReadings / readings.length) * 100, 1) : null;

  return {
    totalAlerts,
    criticalAlerts,
    warningAlerts,
    validReadingPercent,
    validReadings,
    avgNotificationLatencyMs,
    confirmedThreats,
    falsePositives,
    resolvedCount,
    unverifiedCount,
    reviewConfirmationPercent,
  };
}

function escapeCsvCell(value: string | number | boolean | undefined | null): string {
  if (value === undefined || value === null) return '';
  const str = typeof value === 'string' && /^[\s\uFEFF]*[=+@-]/u.test(value) ? "'" + value : String(value);
  if (str.includes(',') || str.includes('"') || /[\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateTelemetryCsv(
  readings: SensorReading[],
  captures: VisionCapture[],
  alerts: IncidentAlert[]
): string {
  const lines: string[] = [];

  lines.push('--- SECTION 1: ESP32 COASTAL TELEMETRY LOGS ---');
  lines.push(
    [
      'reading_id',
      'station_id',
      'timestamp',
      'connection_type',
      'battery_percent',
      'battery_voltage',
      'solar_charging',
      'raw_ph',
      'calibrated_ph',
      'raw_ec_ms_cm',
      'calibrated_ec_ms_cm',
      'raw_salinity_ppt',
      'calibrated_salinity_ppt',
      'water_temp_c',
      'water_level_cm',
    ].join(',')
  );

  for (const r of readings) {
    lines.push(
      [
        r.id,
        r.station_id,
        r.timestamp,
        r.connection_type,
        r.power.battery_percent,
        r.power.battery_voltage,
        r.power.solar_charging,
        r.raw.ph,
        r.calibrated.ph,
        r.raw.ec_ms_cm,
        r.calibrated.ec_ms_cm,
        r.raw.salinity_ppt,
        r.calibrated.salinity_ppt,
        r.calibrated.water_temp_c,
        r.calibrated.water_level_cm,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  lines.push('');
  lines.push('--- SECTION 2: RASPBERRY PI 5 AI VISION DETECTIONS & LGU VERIFICATION ---');
  lines.push(
    [
      'capture_id',
      'station_id',
      'timestamp',
      'event_type',
      'mangrove_status',
      'model_version',
      'confidence',
      'human_detected',
      'physical_damage_detected',
      'verification_status',
      'snapshot_ph',
      'snapshot_salinity_ppt',
      'snapshot_temp_c',
      'snapshot_water_level_cm',
    ].join(',')
  );

  for (const c of captures) {
    lines.push(
      [
        c.id,
        c.station_id,
        c.timestamp,
        c.event_type,
        c.mangrove_status,
        c.model_version ?? 'rhizoguard-vis-v1.0-mock',
        c.confidence,
        c.human_detected,
        c.physical_damage_detected,
        c.verification_status,
        c.sensor_snapshot?.ph ?? '',
        c.sensor_snapshot?.salinity_ppt ?? '',
        c.sensor_snapshot?.water_temp_c ?? '',
        c.sensor_snapshot?.water_level_cm ?? '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  lines.push('');
  lines.push('--- SECTION 3: INCIDENT ALERTS & LGU NOTIFICATION LATENCY ---');
  lines.push(
    [
      'alert_id',
      'timestamp',
      'source',
      'severity',
      'title',
      'description',
      'verification_status',
      'acknowledged',
      'lgu_delivery_status',
      'lgu_latency_ms',
    ].join(',')
  );

  for (const a of alerts) {
    const latestNotif = a.notifications[0];
    lines.push(
      [
        a.id,
        a.timestamp,
        a.source,
        a.severity,
        a.title,
        a.description,
        a.verification_status,
        a.acknowledged,
        latestNotif?.status ?? 'Pending',
        latestNotif?.latency_ms ?? '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return lines.join('\n');
}

export function validateIngestionPayload(input: unknown): {
  valid: boolean;
  error?: string;
  payload?: IngestionPayload;
} {
  if (!input || typeof input !== 'object') {
    return { valid: false, error: 'Payload must be a JSON object.' };
  }
  const obj = input as Record<string, unknown>;
  if (typeof obj.station_id !== 'string' || !obj.station_id.trim()) {
    return { valid: false, error: 'Missing required field: station_id.' };
  }
  if (typeof obj.timestamp !== 'string' || Number.isNaN(Date.parse(obj.timestamp))) {
    return { valid: false, error: 'Invalid ISO-8601 timestamp.' };
  }
  if (!obj.esp32_sensors || typeof obj.esp32_sensors !== 'object') {
    return { valid: false, error: 'Missing esp32_sensors telemetry object.' };
  }
  const s = obj.esp32_sensors as Record<string, unknown>;
  const numericFields = ['ph', 'ec_ms_cm', 'salinity_ppt', 'water_temp_c', 'water_level_cm'];
  for (const field of numericFields) {
    if (typeof s[field] !== 'number' || !Number.isFinite(s[field] as number)) {
      return { valid: false, error: `esp32_sensors.${field} must be a finite number.` };
    }
  }

  return { valid: true, payload: input as IngestionPayload };
}

export function formatManilaTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Manila',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatFullTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatManilaDateTime(iso: string): {
  date: string;
  time: string;
  full: string;
} {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { date: iso, time: '', full: iso };
  }
  const date = d.toLocaleDateString('en-US', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
  const time = d.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Manila',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
  return {
    date,
    time: `${time} PHT`,
    full: `${date} · ${time} PHT`,
  };
}

export function formatHealthStatusLabel(status: MangroveHealthStatus): string {
  switch (status) {
    case 'UNASSESSED':
      return 'Plant condition unassessed';
    case 'HEALTHY':
      return 'No visible stress detected';
    case 'LEAF_DISCOLORATION':
      return 'Yellowing Leaves';
    case 'LEAF_LOSS':
      return 'Thinning Leaves';
    case 'CANOPY_CHANGE':
      return 'Canopy Shift';
    case 'HUMAN_PRESENCE':
      return 'Human Activity Spotted';
    case 'PHYSICAL_DAMAGE':
      return 'Broken Branch / Root';
  }
}

export function getCertaintyLabel(confidence: number): string {
  const pct = Math.round(confidence * 100);
  return Number.isFinite(pct) && pct > 0 ? `Model score ${pct}%` : 'Model score unavailable';
}

export function getRecommendedAction(status: MangroveHealthStatus): string {
  switch (status) {
    case 'HUMAN_PRESENCE':
      return 'Review the scene and record the activity observed. Escalate only when there is separate evidence of a threat.';
    case 'PHYSICAL_DAMAGE':
      return 'Inspect mangrove saplings and prop roots for snapped branches.';
    case 'LEAF_DISCOLORATION':
      return 'Check yellowing leaves for salt stress or acidic water runoff.';
    case 'LEAF_LOSS':
    case 'CANOPY_CHANGE':
      return 'Verify canopy foliage density during next low-tide patrol.';
    case 'UNASSESSED':
      return 'Review the photo in the field to assess visible plant condition.';
    case 'HEALTHY':
    default:
      return 'Continue routine monitoring and compare future photos from the same viewpoint.';
  }
}

export function getPlainVerificationLabel(status: string): string {
  switch (status) {
    case 'Confirmed Threat':
      return 'Confirmed by LGU';
    case 'False Positive':
      return 'False Alarm';
    case 'Resolved':
      return 'Resolved';
    case 'Unverified':
    default:
      return 'Needs Ranger Review';
  }
}

export function getPlainMetricStatus(
  metricKey: keyof AlertThresholds,
  value: number,
  thresholds: AlertThresholds
): { label: string; tone: 'healthy' | 'warning' | 'critical' } {
  const { min, max } = thresholds[metricKey];
  const range = Math.max(1, max - min);
  const isWithin = value >= min && value <= max;
  const overshoot = value < min ? min - value : value - max;
  const tone: 'healthy' | 'warning' | 'critical' = isWithin
    ? 'healthy'
    : overshoot >= range * 0.25
      ? 'critical'
      : 'warning';

  if (metricKey === 'ph') {
    if (isWithin) return { label: 'Balanced Water', tone };
    return { label: value < min ? 'Too Acidic' : 'Too Alkaline', tone };
  }
  if (metricKey === 'salinity_ppt') {
    if (isWithin) return { label: 'Ideal Brackish Water', tone };
    return { label: value < min ? 'Low Salt (Freshwater)' : 'Too Salty', tone };
  }
  if (metricKey === 'water_temp_c') {
    if (isWithin) return { label: 'Comfortable Temp', tone };
    return { label: value < min ? 'Cool Water' : 'Warm Stress', tone };
  }
  if (isWithin) return { label: 'Normal Tide Depth', tone };
  return { label: value < min ? 'Very Low Tide' : 'High Tide Surge', tone };
}

export interface SanctuaryHealthSummary {
  tone: 'healthy' | 'attention' | 'critical';
  headline: string;
  subtext: string;
  primaryActionLabel: string;
  primaryActionTarget: 'alerts' | 'vision';
  captureId?: string;
}

export function getSanctuaryHealthSummary(
  latestReading: SensorReading | undefined,
  latestCapture: VisionCapture | undefined,
  alerts: IncidentAlert[],
  thresholds: AlertThresholds,
  deviceOnline = true
): SanctuaryHealthSummary {
  if (!deviceOnline) {
    return {
      tone: 'critical',
      headline: 'Station Offline — Missed Gateway Heartbeat',
      subtext:
        'Raspberry Pi 5 gateway missed its scheduled heartbeat check. Offline SQLite buffering will sync queued telemetry when restored.',
      primaryActionLabel: 'View Latest Alert',
      primaryActionTarget: 'alerts',
    };
  }

  const openCritical = alerts.find((a) => !a.acknowledged && a.severity === 'critical');
  if (openCritical) {
    return {
      tone: 'critical',
      headline: `Urgent Alert — ${openCritical.title}`,
      subtext: openCritical.description,
      primaryActionLabel: openCritical.capture_id ? 'Inspect Camera Photo' : 'View Latest Alert',
      primaryActionTarget: openCritical.capture_id ? 'vision' : 'alerts',
      captureId: openCritical.capture_id,
    };
  }

  if (latestReading) {
    const violations = evaluateSensorThresholds(latestReading.calibrated, thresholds);
    if (violations.length > 0) {
      const first = violations.find((violation) => violation.severity === 'critical') ?? violations[0];
      return {
        tone: first.severity === 'critical' ? 'critical' : 'attention',
        headline:
          first.severity === 'critical'
            ? `Urgent Water Check Needed — ${first.title}`
            : `Water Condition Shift — ${first.title}`,
        subtext: first.description,
        primaryActionLabel: 'View Latest Alert',
        primaryActionTarget: 'alerts',
      };
    }
  }

  const openWarning = alerts.find((a) => !a.acknowledged && a.severity === 'warning');
  if (openWarning) {
    return {
      tone: 'attention',
      headline: `Mangrove Area Needs Attention — ${openWarning.title}`,
      subtext: openWarning.description,
      primaryActionLabel: openWarning.capture_id ? 'Inspect Camera Photo' : 'View Latest Alert',
      primaryActionTarget: openWarning.capture_id ? 'vision' : 'alerts',
      captureId: openWarning.capture_id,
    };
  }

  const openObservation = alerts.find((a) => !a.acknowledged && a.severity === 'observation');
  if (openObservation) {
    return {
      tone: 'attention',
      headline: `Observation Logged — ${openObservation.title}`,
      subtext: openObservation.description,
      primaryActionLabel: openObservation.capture_id ? 'Inspect Camera Photo' : 'View Latest Alert',
      primaryActionTarget: openObservation.capture_id ? 'vision' : 'alerts',
      captureId: openObservation.capture_id,
    };
  }

  if (
    latestCapture &&
    latestCapture.mangrove_status !== 'HEALTHY' &&
    latestCapture.mangrove_status !== 'UNASSESSED' &&
    latestCapture.verification_status === 'Unverified'
  ) {
    return {
      tone: latestCapture.physical_damage_detected ? 'critical' : 'attention',
      headline: `Mangrove Area Needs Attention — ${formatHealthStatusLabel(latestCapture.mangrove_status)}`,
      subtext: getRecommendedAction(latestCapture.mangrove_status),
      primaryActionLabel: 'Inspect Camera Photo',
      primaryActionTarget: 'vision',
    };
  }

  if (!latestReading) return {
    tone: 'attention',
    headline: 'Waiting for station readings',
    subtext: 'A water assessment will appear after the first station reading.',
    primaryActionLabel: 'View sightings',
    primaryActionTarget: 'vision',
  };

  return {
    tone: 'healthy',
    headline: 'Latest water readings within range',
    subtext: 'The most recent pH, salinity, temperature, and tide depth are within the configured ranges.',
    primaryActionLabel: 'Inspect Camera Photo',
    primaryActionTarget: 'vision',
  };
}

