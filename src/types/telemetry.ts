export type ConnectionType = 'WIFI' | '4G_LTE_SIM7600';

export type MangroveHealthStatus =
  | 'UNASSESSED'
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

export type UserRole = 'ADMIN' | 'PERSONNEL' | 'VIEWER';

export type AlertSeverity = 'observation' | 'warning' | 'critical';

export type AlertSource = 'ESP32_HYDROLOGY' | 'RPI5_VISION' | 'DEVICE_HEARTBEAT';

export type DeliveryStatus = 'Sent' | 'Delivered' | 'Acknowledged' | 'Failed';

export interface PowerTelemetry {
  measured?: boolean;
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
  source: string;
  updated_by?: string;
}

export interface AlertThresholds {
  ph: MetricThreshold;
  salinity_ppt: MetricThreshold;
  water_temp_c: MetricThreshold;
  water_level_cm: MetricThreshold;
}

export type DetectionCategory =
  | 'HEALTHY_CANOPY'
  | 'LEAF'
  | 'LEAF_DISCOLORATION'
  | 'LEAF_LOSS'
  | 'CANOPY_CHANGE'
  | 'HUMAN_PRESENCE'
  | 'BRANCH_DAMAGE'
  | 'TRUNK_ROOT_DAMAGE';

export interface PixelColorMetrics {
  greenRatio: number;
  yellowBrownRatio: number;
  darkShadowRatio: number;
  meanBrightness: number;
}

export interface DetectionBox {
  label: string;
  category?: DetectionCategory;
  confidence: number;
  bbox: [number, number, number, number]; // [x1, y1, x2, y2] in 640x480 coordinate space
}

export interface AiAssessmentRecord {
  capture_id: string;
  model_version: string;
  predicted_condition: 'HEALTHY' | 'UNHEALTHY';
  mangrove_status: MangroveHealthStatus;
  discoloration_score: number;
  leaf_count: number;
  canopy_coverage: number;
  confidence: number;
  visual_indicators: string[];
  raw_output: Record<string, unknown>;
}

export interface VisionCapture {
  id: string;
  station_id: string;
  timestamp: string;
  event_type: string;
  mangrove_status: MangroveHealthStatus;
  confidence: number;
  model_version?: string;
  discoloration_score?: number;
  leaf_count?: number;
  canopy_coverage_pct?: number;
  human_detected: boolean;
  person_scan_model?: string;
  physical_damage_detected: boolean;
  detections: DetectionBox[];
  image_url: string;
  verification_status: VerificationStatus;
  verification_notes?: string;
  sensor_snapshot?: RawSensorValues;
  uploaded_by_role?: UserRole;
  uploaded_by_name?: string;
  plant_condition?: 'HEALTHY' | 'UNHEALTHY';
  upload_notes?: string;
  ai_care_tips?: AiAnalysisResult;
  ai_assessment?: AiAssessmentRecord;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor_role: UserRole;
  actor_name?: string;
  actor_username?: string;
  action: string;
  target: string;
  details: string;
}

export interface StationDeviceStatus {
  device_id: string;
  gateway_type: string;
  status: 'ONLINE' | 'OFFLINE';
  last_heartbeat_at: string;
  offline_threshold_seconds: number;
  firmware_mode: 'MOCK_PRESENTATION' | 'GATEWAY_READY';
}

export interface LguNotificationRecord {
  id: string;
  alert_id: string;
  channel: 'SMS + Email Webhook' | 'SMS Gateway' | 'LGU Webhook' | 'Email' | 'SMS';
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
  validReadingPercent: number | null;
  validReadings: number;
  avgNotificationLatencyMs: number | null;
  confirmedThreats: number;
  falsePositives: number;
  resolvedCount: number;
  unverifiedCount: number;
  reviewConfirmationPercent: number | null;
}

export type ActiveTab = 'overview' | 'vision' | 'alerts' | 'archive' | 'console';

export type AiProviderTarget = 'auto' | 'local' | 'gemini-4-hydrogen' | 'gpt-astra' | 'claude-opus-5.5';

export interface AiProviderStatus {
  id: 'gemini-4-hydrogen' | 'gpt-astra' | 'claude-opus-5.5';
  label: string;
  vendor: 'Google' | 'OpenAI' | 'Anthropic';
  model: string;
  configured: boolean;
  endpointPath: string;
}

export interface AiCapabilities {
  providers: AiProviderStatus[];
  localOnly: boolean;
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
  provider: Exclude<AiProviderTarget, 'auto'>;
  model: string;
  latency_ms: number;
  integration_status: 'connected' | 'local' | 'server_key_required' | 'upstream_error';
  status_note?: string;
  summary: string;
  visual_indicator_summary: string;
  hydrology_correlation: string;
  urgency_level: 'normal' | 'attention' | 'urgent';
  recommended_actions: string[];
  lgu_dispatch_note: string;
  generated_at: string;
}

export interface AuthSessionInfo {
  token: string;
  role: UserRole;
  displayName: string;
  username?: string;
  stationId?: string;
  landingTab: ActiveTab;
  issuedAt: string;
  expiresAt: string;
}

export interface AuthStatusInfo {
  adminConfigured: boolean;
  rangerConfigured: boolean;
  adminViaEnv: boolean;
  rangerViaEnv: boolean;
  hasAdminAccount: boolean;
  rangerInviteRequired?: boolean;
  accountCount: number;
}

export interface RegisteredAccountSummary {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  stationId?: string;
  createdAt: string;
}


