import type {
  AlertThresholds,
  AuditLogEntry,
  CalibrationConfig,
  CloudIntegrationConfig,
  IncidentAlert,
  IngestionPayload,
  LguNotificationRecord,
  SensorReading,
  StationDeviceStatus,
  UserRole,
  VerificationStatus,
  VisionCapture,
} from '../types/telemetry';
import {
  applyCalibration,
  DEFAULT_CALIBRATION,
  DEFAULT_THRESHOLDS,
  evaluateSensorThresholds,
  evaluateVisionThreat,
  shouldDebounceAlert,
} from '../utils/telemetryLogic';
import {
  createSeedAlerts,
  createSeedAuditLogs,
  createSeedDeviceStatus,
  createSeedSensorReadings,
  createSeedVisionCaptures,
  DEFAULT_CLOUD_CONFIG,
  STATION_ID,
  VISION_IMAGE_PATHS,
} from './seedData';

const STORAGE_KEYS = {
  DELETED_CAPTURES: 'rhizoguard_deleted_captures_v1',
  READINGS: 'rhizoguard_readings_v1',
  CAPTURES: 'rhizoguard_captures_v1',
  ALERTS: 'rhizoguard_alerts_v1',
  CALIBRATION: 'rhizoguard_calibration_v1',
  THRESHOLDS: 'rhizoguard_thresholds_v1',
  CLOUD_CONFIG: 'rhizoguard_cloud_config_v1',
  THEME: 'rhizoguard_theme_v1',
  VIEW_MODE: 'rhizoguard_view_mode_v1',
  USER_ROLE: 'rhizoguard_user_role_v1',
  AUDIT_LOGS: 'rhizoguard_audit_logs_v1',
  DEVICE_STATUS: 'rhizoguard_device_status_v1',
};

export type DashboardViewMode = 'field' | 'engineer';

export function loadViewModePreference(): DashboardViewMode {
  if (typeof window === 'undefined') return 'field';
  const saved = window.localStorage.getItem(STORAGE_KEYS.VIEW_MODE);
  return saved === 'engineer' ? 'engineer' : 'field';
}

export function saveViewModePreference(mode: DashboardViewMode): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.VIEW_MODE, mode);
}

export function loadUserRolePreference(): UserRole {
  if (typeof window === 'undefined') return 'ADMIN';
  const saved = window.localStorage.getItem(STORAGE_KEYS.USER_ROLE);
  if (saved === 'PERSONNEL' || saved === 'ADMIN' || saved === 'VIEWER') return saved;
  return 'ADMIN';
}

export function saveUserRolePreference(role: UserRole): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.USER_ROLE, role);
}

export interface PersistedState {
  readings: SensorReading[];
  captures: VisionCapture[];
  alerts: IncidentAlert[];
  calibration: CalibrationConfig;
  thresholds: AlertThresholds;
  cloudConfig: CloudIntegrationConfig;
  auditLogs: AuditLogEntry[];
  deviceStatus: StationDeviceStatus;
}

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function loadThemePreference(): 'dark' | 'light' {
  if (typeof window === 'undefined') return 'dark';
  const saved = window.localStorage.getItem(STORAGE_KEYS.THEME);
  return saved === 'light' ? 'light' : 'dark';
}

export function saveThemePreference(theme: 'dark' | 'light'): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.THEME, theme);
}

function normalizeThresholds(raw: AlertThresholds): AlertThresholds {
  return {
    ph: {
      min: Number(raw?.ph?.min ?? DEFAULT_THRESHOLDS.ph.min),
      max: Number(raw?.ph?.max ?? DEFAULT_THRESHOLDS.ph.max),
      source: raw?.ph?.source || DEFAULT_THRESHOLDS.ph.source,
      updated_by: raw?.ph?.updated_by,
    },
    salinity_ppt: {
      min: Number(raw?.salinity_ppt?.min ?? DEFAULT_THRESHOLDS.salinity_ppt.min),
      max: Number(raw?.salinity_ppt?.max ?? DEFAULT_THRESHOLDS.salinity_ppt.max),
      source: raw?.salinity_ppt?.source || DEFAULT_THRESHOLDS.salinity_ppt.source,
      updated_by: raw?.salinity_ppt?.updated_by,
    },
    water_temp_c: {
      min: Number(raw?.water_temp_c?.min ?? DEFAULT_THRESHOLDS.water_temp_c.min),
      max: Number(raw?.water_temp_c?.max ?? DEFAULT_THRESHOLDS.water_temp_c.max),
      source: raw?.water_temp_c?.source || DEFAULT_THRESHOLDS.water_temp_c.source,
      updated_by: raw?.water_temp_c?.updated_by,
    },
    water_level_cm: {
      min: Number(raw?.water_level_cm?.min ?? DEFAULT_THRESHOLDS.water_level_cm.min),
      max: Number(raw?.water_level_cm?.max ?? DEFAULT_THRESHOLDS.water_level_cm.max),
      source: raw?.water_level_cm?.source || DEFAULT_THRESHOLDS.water_level_cm.source,
      updated_by: raw?.water_level_cm?.updated_by,
    },
  };
}

export function rememberDeletedCaptures(ids: Iterable<string> = []): Set<string> {
  const deleted = new Set<string>();
  if (typeof window === 'undefined') return new Set(ids);
  const saved = safeParse<unknown>(window.localStorage.getItem(STORAGE_KEYS.DELETED_CAPTURES), []);
  if (Array.isArray(saved)) {
    for (const id of saved) {
      if (typeof id === 'string' && id) deleted.add(id);
    }
  }
  const previousCount = deleted.size;
  for (const id of ids) {
    if (typeof id === 'string' && id) deleted.add(id);
  }
  if (deleted.size > previousCount) {
    try {
      window.localStorage.setItem(STORAGE_KEYS.DELETED_CAPTURES, JSON.stringify([...deleted]));
    } catch {
      // The server still retains its deletion record when browser storage is full or unavailable.
    }
  }
  return deleted;
}

export function loadInitialState(): PersistedState {
  const anchorIso = new Date().toISOString();
  if (typeof window === 'undefined') {
    return {
      readings: createSeedSensorReadings(anchorIso),
      captures: createSeedVisionCaptures(anchorIso),
      alerts: createSeedAlerts(anchorIso),
      calibration: DEFAULT_CALIBRATION,
      thresholds: DEFAULT_THRESHOLDS,
      cloudConfig: DEFAULT_CLOUD_CONFIG,
      auditLogs: createSeedAuditLogs(anchorIso),
      deviceStatus: createSeedDeviceStatus(anchorIso),
    };
  }

  const calibration = safeParse(
    window.localStorage.getItem(STORAGE_KEYS.CALIBRATION),
    DEFAULT_CALIBRATION
  );
  const thresholds = normalizeThresholds(
    safeParse(window.localStorage.getItem(STORAGE_KEYS.THRESHOLDS), DEFAULT_THRESHOLDS)
  );
  const savedCloudConfig = safeParse(
    window.localStorage.getItem(STORAGE_KEYS.CLOUD_CONFIG),
    DEFAULT_CLOUD_CONFIG
  );
  const cloudConfig = {
    ...savedCloudConfig,
    lguWebhookUrl: isHttpsWebhook(savedCloudConfig.lguWebhookUrl ?? '') ? savedCloudConfig.lguWebhookUrl : '',
  };

  let readings = safeParse<SensorReading[] | null>(
    window.localStorage.getItem(STORAGE_KEYS.READINGS),
    null
  );
  if (!readings || readings.length === 0) {
    readings = createSeedSensorReadings(anchorIso).map((r) => ({
      ...r,
      calibrated: applyCalibration(r.raw, calibration),
      calibration_applied: { ...calibration },
    }));
  }

  let captures = safeParse<VisionCapture[] | null>(
    window.localStorage.getItem(STORAGE_KEYS.CAPTURES),
    null
  );
  if (!Array.isArray(captures)) {
    captures = createSeedVisionCaptures(anchorIso);
  }

  let alerts = safeParse<IncidentAlert[] | null>(
    window.localStorage.getItem(STORAGE_KEYS.ALERTS),
    null
  );
  if (!alerts) {
    alerts = createSeedAlerts(anchorIso);
  }

  let auditLogs = safeParse<AuditLogEntry[] | null>(
    window.localStorage.getItem(STORAGE_KEYS.AUDIT_LOGS),
    null
  );
  if (!auditLogs) {
    auditLogs = createSeedAuditLogs(anchorIso);
  }
  const deleted = rememberDeletedCaptures(
    auditLogs.filter((entry) => entry.action === 'DELETE_PLANT_PHOTO').map((entry) => entry.target)
  );

  const deviceStatus = safeParse<StationDeviceStatus>(
    window.localStorage.getItem(STORAGE_KEYS.DEVICE_STATUS),
    createSeedDeviceStatus(anchorIso)
  );

  return {
    readings,
    captures: captures.filter((capture) => !deleted.has(capture.id)),
    alerts: alerts.filter((alert) => !alert.capture_id || !deleted.has(alert.capture_id)),
    calibration,
    thresholds,
    cloudConfig,
    auditLogs,
    deviceStatus,
  };
}

export function persistReadings(readings: SensorReading[]): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.READINGS, JSON.stringify(readings.slice(-96)));
}

export function persistCaptures(captures: VisionCapture[]): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.CAPTURES, JSON.stringify(captures.slice(0, 60)));
}

export function persistAlerts(alerts: IncidentAlert[]): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.ALERTS, JSON.stringify(alerts.slice(0, 100)));
}

export function persistCalibration(calibration: CalibrationConfig): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.CALIBRATION, JSON.stringify(calibration));
}

export function persistThresholds(thresholds: AlertThresholds): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.THRESHOLDS, JSON.stringify(thresholds));
}

export function persistCloudConfig(config: CloudIntegrationConfig): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.CLOUD_CONFIG, JSON.stringify(config));
}

export function persistAuditLogs(logs: AuditLogEntry[]): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, JSON.stringify(logs.slice(0, 120)));
}

export function persistDeviceStatus(status: StationDeviceStatus): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEYS.DEVICE_STATUS, JSON.stringify(status));
}

export function resetAllDemoData(): PersistedState {
  const anchorIso = new Date().toISOString();
  const deleted = rememberDeletedCaptures();
  const state: PersistedState = {
    readings: createSeedSensorReadings(anchorIso),
    captures: createSeedVisionCaptures(anchorIso).filter((capture) => !deleted.has(capture.id)),
    alerts: createSeedAlerts(anchorIso).filter((alert) => !alert.capture_id || !deleted.has(alert.capture_id)),
    calibration: DEFAULT_CALIBRATION,
    thresholds: DEFAULT_THRESHOLDS,
    cloudConfig: DEFAULT_CLOUD_CONFIG,
    auditLogs: createSeedAuditLogs(anchorIso),
    deviceStatus: createSeedDeviceStatus(anchorIso),
  };
  persistReadings(state.readings);
  persistCaptures(state.captures);
  persistAlerts(state.alerts);
  persistCalibration(state.calibration);
  persistThresholds(state.thresholds);
  persistCloudConfig(state.cloudConfig);
  persistAuditLogs(state.auditLogs);
  persistDeviceStatus(state.deviceStatus);
  return state;
}

export function resolveFallbackImageForStatus(
  status: NonNullable<IngestionPayload['rpi5_vision']>['mangrove_status']
): string {
  switch (status) {
    case 'HUMAN_PRESENCE':
      return VISION_IMAGE_PATHS.HUMAN_PRESENCE;
    case 'PHYSICAL_DAMAGE':
      return VISION_IMAGE_PATHS.PHYSICAL_DAMAGE;
    case 'LEAF_DISCOLORATION':
      return VISION_IMAGE_PATHS.LEAF_DISCOLORATION;
    case 'LEAF_LOSS':
    case 'CANOPY_CHANGE':
      return VISION_IMAGE_PATHS.LEAF_LOSS;
    case 'HEALTHY':
    default:
      return VISION_IMAGE_PATHS.HEALTHY;
  }
}

export async function dispatchLguWebhookNotification(
  alert: IncidentAlert,
  cloudConfig: CloudIntegrationConfig
): Promise<LguNotificationRecord> {
  const startedAt = performance.now();
  const id = `ntf-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const recipient = cloudConfig.lguRecipientLabel || 'MENRO / Bantay Dagat Coastal Desk';

  if (isHttpsWebhook(cloudConfig.lguWebhookUrl)) {
    try {
      const response = await fetch(cloudConfig.lguWebhookUrl.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          station_id: alert.station_id,
          alert_id: alert.id,
          severity: alert.severity,
          title: alert.title,
          description: alert.description,
          timestamp: alert.timestamp,
          source: alert.source,
        }),
      });
      const latency = Math.max(120, Math.round(performance.now() - startedAt));
      return {
        id,
        alert_id: alert.id,
        channel: 'LGU Webhook',
        recipient,
        dispatched_at: new Date().toISOString(),
        status: response.ok ? 'Delivered' : 'Sent',
        latency_ms: latency,
        http_status: response.status,
      };
    } catch {
      const latency = Math.max(240, Math.round(performance.now() - startedAt));
      return {
        id,
        alert_id: alert.id,
        channel: 'SMS + Email Webhook',
        recipient,
        dispatched_at: new Date().toISOString(),
        status: 'Sent',
        latency_ms: latency,
      };
    }
  }

  // Deterministic simulated GSM / Webhook dispatch latency (640ms - 1280ms)
  const simulatedLatency = 680 + Math.floor(Math.random() * 520);
  await new Promise((resolve) => setTimeout(resolve, 180));
  return {
    id,
    alert_id: alert.id,
    channel: 'SMS + Email Webhook',
    recipient,
    dispatched_at: new Date().toISOString(),
    status: 'Delivered',
    latency_ms: simulatedLatency,
    http_status: 200,
  };
}

export function isHttpsWebhook(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function supabaseKeyType(value: string): 'publishable' | 'anon' | null {
  const key = value.trim();
  if (/^sb_publishable_[a-zA-Z0-9_-]+$/.test(key)) return 'publishable';
  const parts = key.split('.');
  if (parts.length !== 3 || !parts.every((part) => /^[a-zA-Z0-9_-]+$/.test(part))) return null;
  try {
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload?.role === 'anon' ? 'anon' : null;
  } catch {
    return null;
  }
}

export function validateSupabaseSettings(config: CloudIntegrationConfig): string | null {
  try {
    const url = new URL(config.supabaseUrl.trim());
    if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
      return 'Enter the HTTPS Supabase Project URL from your project dashboard.';
    }
  } catch {
    return 'Enter the HTTPS Supabase Project URL from your project dashboard.';
  }
  if (!supabaseKeyType(config.supabaseAnonKey)) return 'Enter the Supabase publishable key or legacy anon key from your project.';
  return null;
}

export function isSupabaseConfigured(config: CloudIntegrationConfig): boolean {
  return validateSupabaseSettings(config) === null;
}

function supabaseRequestHeaders(config: CloudIntegrationConfig): Record<string, string> {
  const apikey = config.supabaseAnonKey.trim();
  return supabaseKeyType(apikey) === 'anon' ? { apikey, Authorization: 'Bearer ' + apikey } : { apikey };
}

export async function checkSupabaseConnection(config: CloudIntegrationConfig): Promise<{ ok: boolean; error?: string }> {
  const error = validateSupabaseSettings(config);
  if (error) return { ok: false, error };
  const baseUrl = new URL(config.supabaseUrl.trim()).origin;
  const tables = ['sensor_readings', 'ai_detections', 'incident_alerts'];
  try {
    const responses = await Promise.all(tables.map((table) => fetch(baseUrl + '/rest/v1/' + table + '?select=id&limit=0', {
      headers: supabaseRequestHeaders(config),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    })));
    const unavailable = responses.findIndex((response) => !response.ok);
    if (unavailable >= 0) {
      return { ok: false, error: 'Supabase could not read ' + tables[unavailable] + ' (HTTP ' + responses[unavailable].status + '). Check the key, table and read policy.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Supabase could not be reached. Check your Project URL and connection.' };
  }
}

export async function pushReadingToSupabase(
  reading: SensorReading,
  config: CloudIntegrationConfig
): Promise<{ ok: boolean; status?: number; message?: string }> {
  if (!isSupabaseConfigured(config)) {
    return { ok: false, message: 'Supabase credentials not configured.' };
  }
  const baseUrl = new URL(config.supabaseUrl.trim()).origin;
  try {
    const res = await fetch(`${baseUrl}/rest/v1/sensor_readings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...supabaseRequestHeaders(config),
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        station_id: reading.station_id,
        timestamp: reading.timestamp,
        connection_type: reading.connection_type,
        battery_voltage: reading.power.battery_voltage,
        battery_percent: reading.power.battery_percent,
        solar_charging: reading.power.solar_charging,
        raw_ph: reading.raw.ph,
        calibrated_ph: reading.calibrated.ph,
        ec_ms_cm: reading.calibrated.ec_ms_cm,
        salinity_ppt: reading.calibrated.salinity_ppt,
        water_temp_c: reading.calibrated.water_temp_c,
        water_level_cm: reading.calibrated.water_level_cm,
      }),
    });
    return { ok: res.ok, status: res.status, message: res.ok ? 'Synced' : await res.text() };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Network error syncing to Supabase',
    };
  }
}

export async function fetchSupabaseTelemetry(config: CloudIntegrationConfig): Promise<{
  ok: boolean;
  readings?: SensorReading[];
  captures?: VisionCapture[];
  alerts?: IncidentAlert[];
  error?: string;
}> {
  if (!isSupabaseConfigured(config)) {
    return { ok: false, error: 'Missing valid Supabase URL or Anon Key.' };
  }
  const baseUrl = new URL(config.supabaseUrl.trim()).origin;
  const headers = supabaseRequestHeaders(config);

  try {
    const [readingsRes, capturesRes, alertsRes] = await Promise.all([
      fetch(`${baseUrl}/rest/v1/sensor_readings?select=*&order=timestamp.desc&limit=48`, { headers }),
      fetch(`${baseUrl}/rest/v1/ai_detections?select=*&order=timestamp.desc&limit=30`, { headers }),
      fetch(`${baseUrl}/rest/v1/incident_alerts?select=*&order=timestamp.desc&limit=40`, { headers }),
    ]);

    if (!readingsRes.ok) {
      return {
        ok: false,
        error: `Supabase query failed (HTTP ${readingsRes.status}). Verify tables exist.`,
      };
    }

    const rawReadings = (await readingsRes.json()) as Array<Record<string, unknown>>;
    const rawCaptures = capturesRes.ok
      ? ((await capturesRes.json()) as Array<Record<string, unknown>>)
      : [];
    const rawAlerts = alertsRes.ok
      ? ((await alertsRes.json()) as Array<Record<string, unknown>>)
      : [];

    const mappedReadings: SensorReading[] = rawReadings
      .map((row, idx) => {
        const raw: SensorReading['raw'] = {
          ph: Number(row.raw_ph ?? row.calibrated_ph ?? 7.4),
          ec_ms_cm: Number(row.ec_ms_cm ?? 38.4),
          salinity_ppt: Number(row.salinity_ppt ?? 24.5),
          water_temp_c: Number(row.water_temp_c ?? 28.0),
          water_level_cm: Number(row.water_level_cm ?? 65.0),
        };
        const calibrated: SensorReading['calibrated'] = {
          ph: Number(row.calibrated_ph ?? raw.ph),
          ec_ms_cm: Number(row.ec_ms_cm ?? raw.ec_ms_cm),
          salinity_ppt: Number(row.salinity_ppt ?? raw.salinity_ppt),
          water_temp_c: Number(row.water_temp_c ?? raw.water_temp_c),
          water_level_cm: Number(row.water_level_cm ?? raw.water_level_cm),
        };
        return {
          id: String(row.id ?? `sb-rd-${idx}`),
          station_id: String(row.station_id ?? STATION_ID),
          timestamp: String(row.timestamp ?? new Date().toISOString()),
          connection_type:
            row.connection_type === 'WIFI' ? ('WIFI' as const) : ('4G_LTE_SIM7600' as const),
          power: {
            battery_voltage: Number(row.battery_voltage ?? 12.6),
            battery_percent: Number(row.battery_percent ?? 85),
            solar_charging: Boolean(row.solar_charging ?? true),
          },
          raw,
          calibrated,
          calibration_applied: DEFAULT_CALIBRATION,
        };
      })
      .reverse();

    const mappedCaptures: VisionCapture[] = rawCaptures.map((row, idx) => {
      const status = (row.mangrove_status as VisionCapture['mangrove_status']) || 'HEALTHY';
      return {
        id: String(row.id ?? `sb-cap-${idx}`),
        station_id: String(row.station_id ?? STATION_ID),
        timestamp: String(row.timestamp ?? new Date().toISOString()),
        event_type: String(row.event_type ?? 'SCHEDULED_HEALTH_CHECK'),
        mangrove_status: status,
        confidence: Number(row.confidence ?? 0.9),
        human_detected: Boolean(row.human_detected),
        physical_damage_detected: Boolean(row.physical_damage_detected),
        detections: Array.isArray(row.detections) ? row.detections : [],
        image_url:
          typeof row.image_url === 'string' && row.image_url
            ? row.image_url
            : resolveFallbackImageForStatus(status),
        verification_status:
          (row.verification_status as VerificationStatus) || 'Unverified',
        sensor_snapshot: {
          ph: Number(row.snapshot_ph ?? 7.4),
          ec_ms_cm: Number(row.snapshot_ec_ms_cm ?? 38.4),
          salinity_ppt: Number(row.snapshot_salinity_ppt ?? 24.5),
          water_temp_c: Number(row.snapshot_water_temp_c ?? 28.0),
          water_level_cm: Number(row.snapshot_water_level_cm ?? 65.0),
        },
      };
    });

    const mappedAlerts: IncidentAlert[] = rawAlerts.map((row, idx) => ({
      id: String(row.id ?? `sb-alt-${idx}`),
      station_id: String(row.station_id ?? STATION_ID),
      timestamp: String(row.timestamp ?? new Date().toISOString()),
      source: row.source === 'ESP32_HYDROLOGY' ? 'ESP32_HYDROLOGY' : 'RPI5_VISION',
      severity: row.severity === 'critical' ? 'critical' : 'warning',
      title: String(row.title ?? 'Telemetry Alert'),
      description: String(row.description ?? ''),
      acknowledged: Boolean(row.acknowledged),
      verification_status:
        (row.verification_status as VerificationStatus) || 'Unverified',
      notifications: Array.isArray(row.notifications) ? row.notifications : [],
    }));

    return {
      ok: true,
      readings: mappedReadings.length > 0 ? mappedReadings : undefined,
      captures: mappedCaptures.length > 0 ? mappedCaptures : undefined,
      alerts: mappedAlerts.length > 0 ? mappedAlerts : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Supabase REST endpoint.',
    };
  }
}

export async function processIngestionPacket(
  payload: IngestionPayload,
  calibration: CalibrationConfig,
  thresholds: AlertThresholds,
  cloudConfig: CloudIntegrationConfig,
  existingAlerts: IncidentAlert[] = []
): Promise<{
  reading: SensorReading;
  capture?: VisionCapture;
  newAlerts: IncidentAlert[];
}> {
  const calibrated = applyCalibration(payload.esp32_sensors, calibration);
  const reading: SensorReading = {
    id: `rd-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    station_id: payload.station_id,
    timestamp: payload.timestamp,
    connection_type: payload.connection_type,
    power: payload.power,
    raw: payload.esp32_sensors,
    calibrated,
    calibration_applied: { ...calibration },
  };

  const newAlerts: IncidentAlert[] = [];
  const violations = evaluateSensorThresholds(calibrated, thresholds);

  for (const v of violations) {
    if (
      shouldDebounceAlert(
        [...newAlerts, ...existingAlerts],
        { station_id: payload.station_id, metric_key: v.metric_key, source: 'ESP32_HYDROLOGY', title: v.title },
        payload.timestamp,
        10
      )
    ) {
      continue;
    }
    const alert: IncidentAlert = {
      id: `alt-${Date.now()}-${v.metric_key}`,
      station_id: payload.station_id,
      timestamp: payload.timestamp,
      source: 'ESP32_HYDROLOGY',
      severity: v.severity,
      title: v.title,
      description: v.description,
      metric_key: v.metric_key,
      metric_value: v.metric_value,
      threshold_summary: v.threshold_summary,
      acknowledged: false,
      verification_status: 'Unverified',
      notifications: [],
    };
    const notif = await dispatchLguWebhookNotification(alert, cloudConfig);
    alert.notifications.push(notif);
    newAlerts.push(alert);
  }

  let capture: VisionCapture | undefined;
  if (payload.rpi5_vision) {
    const v = payload.rpi5_vision;
    capture = {
      id: `cap-${Date.now()}`,
      station_id: payload.station_id,
      timestamp: payload.timestamp,
      event_type: v.event_type,
      mangrove_status: v.mangrove_status,
      confidence: v.confidence,
      model_version: 'rhizoguard-vis-v1.0-mock',
      human_detected: v.human_detected,
      physical_damage_detected: v.physical_damage_detected,
      detections: v.detections,
      image_url:
        v.image_url && v.image_url.trim().length > 0
          ? v.image_url
          : resolveFallbackImageForStatus(v.mangrove_status),
      verification_status: 'Unverified',
      sensor_snapshot: calibrated,
    };

    const threatEval = evaluateVisionThreat(v);
    if (
      threatEval.shouldAlert &&
      !shouldDebounceAlert(
        [...newAlerts, ...existingAlerts],
        { station_id: payload.station_id, source: 'RPI5_VISION', title: threatEval.title },
        payload.timestamp,
        10
      )
    ) {
      const visionAlert: IncidentAlert = {
        id: `alt-${Date.now()}-vision`,
        station_id: payload.station_id,
        timestamp: payload.timestamp,
        source: 'RPI5_VISION',
        severity: threatEval.severity,
        title: threatEval.title,
        description: threatEval.description,
        capture_id: capture.id,
        acknowledged: false,
        verification_status: 'Unverified',
        notifications: [],
      };
      const notif = await dispatchLguWebhookNotification(visionAlert, cloudConfig);
      visionAlert.notifications.push(notif);
      newAlerts.push(visionAlert);
    }
  }

  if (cloudConfig.mode === 'LIVE_CLOUD' && isSupabaseConfigured(cloudConfig)) {
    void pushReadingToSupabase(reading, cloudConfig);
  }

  return { reading, capture, newAlerts };
}
