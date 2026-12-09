export type ConnectionType = 'WIFI' | '4G_LTE_SIM7600';

export type MangroveHealthStatus =
  | 'HEALTHY'
  | 'LEAF_DISCOLORATION'
  | 'LEAF_LOSS'
  | 'CANOPY_CHANGE'
  | 'HUMAN_PRESENCE'
  | 'PHYSICAL_DAMAGE';

export type VisionCategoryFilter = 'ALL' | 'CANOPY_HEALTH' | 'HUMAN_PRESENCE' | 'PHYSICAL_DAMAGE';

export type VerificationStatus =
  | 'Unverified'
  | 'Confirmed Threat'
  | 'False Positive'
  | 'Resolved';

export type AlertSeverity = 'warning' | 'critical';

export type AlertSource = 'ESP32_HYDROLOGY' | 'RPI5_VISION';

export type DeliveryStatus = 'Sent' | 'Delivered' | 'Acknowledged';

export interface PowerTelemetry {
  battery_voltage: number;
  battery_percent: number;
  solar_charging: boolean;
}

export interface RawSensorValues {
  ph: number;
  ec_ms_cm: number;
  salinity_ppt: number;
  water_temp_c: number;
  water_level_cm: number;
}

export interface SensorReading {
  id: string;
  station_id: string;
  timestamp: string;
  connection_type: ConnectionType;
  power: PowerTelemetry;
  raw: RawSensorValues;
  calibrated: RawSensorValues;
  calibration_applied: {
    ph_offset: number;
    salinity_offset_ppt: number;
    ec_offset_ms_cm: number;
  };
}

export interface CalibrationConfig {
  ph_offset: number;
  salinity_offset_ppt: number;
  ec_offset_ms_cm: number;
}

export interface MetricThreshold {
  min: number;
  max: number;
}

export interface AlertThresholds {
  ph: MetricThreshold;
  salinity_ppt: MetricThreshold;
  water_temp_c: MetricThreshold;
  water_level_cm: MetricThreshold;
}

export interface DetectionBox {
  label: string;
  confidence: number;
  bbox: [number, number, number, number]; // [x1, y1, x2, y2] in 640x480 coordinate space
}

export interface VisionCapture {
  id: string;
  station_id: string;
  timestamp: string;
  event_type: string;
  mangrove_status: MangroveHealthStatus;
  confidence: number;
  human_detected: boolean;
  physical_damage_detected: boolean;
  detections: DetectionBox[];
  image_url: string;
  verification_status: VerificationStatus;
  verification_notes?: string;
  sensor_snapshot: RawSensorValues;
}

export interface LguNotificationRecord {
  id: string;
  alert_id: string;
  channel: 'SMS + Email Webhook' | 'SMS Gateway' | 'LGU Webhook';
  recipient: string;
  dispatched_at: string;
  status: DeliveryStatus;
  latency_ms: number;
  http_status?: number;
}

export interface IncidentAlert {
  id: string;
  station_id: string;
  timestamp: string;
  source: AlertSource;
  severity: AlertSeverity;
  title: string;
  description: string;
  metric_key?: keyof RawSensorValues;
  metric_value?: number;
  threshold_summary?: string;
  capture_id?: string;
  acknowledged: boolean;
  verification_status: VerificationStatus;
  notifications: LguNotificationRecord[];
}

export interface CloudIntegrationConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  lguWebhookUrl: string;
  lguRecipientLabel: string;
  mode: 'SIMULATION' | 'LIVE_CLOUD';
  lastSyncAt?: string;
  lastSyncStatus?: string;
}

export interface IngestionPayload {
  station_id: string;
  timestamp: string;
  connection_type: ConnectionType;
  power: PowerTelemetry;
  esp32_sensors: RawSensorValues;
  rpi5_vision?: {
    event_type: string;
    mangrove_status: MangroveHealthStatus;
    confidence: number;
    human_detected: boolean;
    physical_damage_detected: boolean;
    detections: DetectionBox[];
    image_url?: string;
  };
}

export interface ToastNotification {
  id: string;
  severity: AlertSeverity | 'info' | 'success';
  title: string;
  message: string;
  timestamp: string;
}

export interface ThesisMetrics {
  totalAlerts: number;
  criticalAlerts: number;
  warningAlerts: number;
  sensorUptimePercent: number;
  avgNotificationLatencyMs: number;
  confirmedThreats: number;
  falsePositives: number;
  resolvedCount: number;
  unverifiedCount: number;
  aiPrecisionPercent: number | null;
}

export type ActiveTab = 'overview' | 'vision' | 'alerts' | 'console';

export type AiProviderTarget = 'auto' | 'gpt-astra' | 'claude-opus-5.5';

export interface AiProviderStatus {
  id: 'gpt-astra' | 'claude-opus-5.5';
  label: string;
  vendor: 'OpenAI' | 'Anthropic';
  model: string;
  configured: boolean;
  endpointPath: string;
}

export interface AiCapabilities {
  providers: AiProviderStatus[];
  agentEndpoints: {
    openapi: string;
    tools: string;
    mcp: string;
    context: string;
    analyze: string;
    telemetryState: string;
    telemetryIngest: string;
  };
  agentAuthRequired: boolean;
}

export interface AiAnalysisResult {
  ok: boolean;
  mode: 'live_ai' | 'preview_synthesis';
  provider: 'gpt-astra' | 'claude-opus-5.5';
  model: string;
  latency_ms: number;
  integration_status: 'connected' | 'server_key_required' | 'upstream_error';
  status_note?: string;
  summary: string;
  ecological_diagnosis: string;
  hydrology_correlation: string;
  urgency_level: 'normal' | 'attention' | 'urgent';
  recommended_actions: string[];
  lgu_dispatch_note: string;
  generated_at: string;
}

