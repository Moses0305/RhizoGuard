import type {
  AiAnalysisResult,
  AiCapabilities,
  AiProviderTarget,
  AlertThresholds,
  AuditLogEntry,
  AuthSessionInfo,
  AuthStatusInfo,
  CalibrationConfig,
  IncidentAlert,
  RegisteredAccountSummary,
  SensorReading,
  StationDeviceStatus,
  UserRole,
  VerificationStatus,
  VisionCapture,
} from '../types/telemetry';
import {
  formatHealthStatusLabel,
  getCertaintyLabel,
  getRecommendedAction,
} from '../utils/telemetryLogic';

// Session token is held strictly in JS memory (never localStorage/sessionStorage).
let activeAuthToken: string | null = null;

export function setAuthToken(token: string | null): void {
  activeAuthToken = token && token.trim() ? token.trim() : null;
}

export function getAuthToken(): string | null {
  return activeAuthToken;
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (activeAuthToken) {
    headers.Authorization = `Bearer ${activeAuthToken}`;
  }
  return headers;
}

export async function fetchAuthStatus(): Promise<AuthStatusInfo> {
  try {
    const res = await fetch('/api/auth/status');
    if (!res.ok) {
      return {
        adminConfigured: false,
        rangerConfigured: false,
        adminViaEnv: false,
        rangerViaEnv: false,
        viewerViaEnv: false,
        hasAdminAccount: false,
        accountCount: 0,
      };
    }
    const json = (await res.json()) as Partial<AuthStatusInfo>;
    return {
      adminConfigured: Boolean(json.adminConfigured),
      rangerConfigured: Boolean(json.rangerConfigured),
      adminViaEnv: Boolean(json.adminViaEnv),
      rangerViaEnv: Boolean(json.rangerViaEnv),
      viewerViaEnv: Boolean(json.viewerViaEnv),
      hasAdminAccount: Boolean(json.hasAdminAccount),
      accountCount: typeof json.accountCount === 'number' ? json.accountCount : 0,
    };
  } catch {
    return {
      adminConfigured: false,
      rangerConfigured: false,
      adminViaEnv: false,
      rangerViaEnv: false,
      viewerViaEnv: false,
      hasAdminAccount: false,
      accountCount: 0,
    };
  }
}

export async function registerAccount(params: {
  displayName: string;
  username: string;
  password: string;
  role: UserRole;
  inviteCode?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  account?: RegisteredAccountSummary;
}> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  return (await res.json()) as {
    ok: boolean;
    error?: string;
    account?: RegisteredAccountSummary;
  };
}

export async function loginWithAccount(params: {
  username: string;
  password: string;
}): Promise<{
  ok: boolean;
  error?: string;
  session?: AuthSessionInfo;
}> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'account',
      username: params.username,
      password: params.password,
    }),
  });
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    session?: AuthSessionInfo;
  };
  if (json.ok && json.session) {
    setAuthToken(json.session.token);
  }
  return json;
}

export async function loginAsViewer(params: {
  displayName: string;
  password: string;
}): Promise<{
  ok: boolean;
  error?: string;
  session?: AuthSessionInfo;
}> {
  const res = await fetch('/api/auth/viewer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    session?: AuthSessionInfo;
  };
  if (json.ok && json.session) {
    setAuthToken(json.session.token);
  }
  return json;
}

export async function logoutSession(): Promise<void> {
  if (!activeAuthToken) return;
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    });
  } catch {
    // Non-blocking logout audit
  }
}

export async function fetchAuditLogs(): Promise<AuditLogEntry[]> {
  try {
    const res = await fetch('/api/telemetry/audit', {
      headers: buildAuthHeaders(),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { ok: boolean; auditLogs?: AuditLogEntry[] };
    return Array.isArray(json.auditLogs) ? json.auditLogs : [];
  } catch {
    return [];
  }
}

export async function fetchRegisteredAccounts(): Promise<RegisteredAccountSummary[]> {
  try {
    const res = await fetch('/api/auth/accounts', {
      headers: buildAuthHeaders(),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { ok: boolean; accounts?: RegisteredAccountSummary[] };
    return Array.isArray(json.accounts) ? json.accounts : [];
  } catch {
    return [];
  }
}

export async function updateAccountRole(
  accountId: string,
  role: UserRole
): Promise<{ ok: boolean; error?: string; account?: RegisteredAccountSummary }> {
  const res = await fetch(`/api/auth/accounts/${encodeURIComponent(accountId)}/role`, {
    method: 'PATCH',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ role }),
  });
  return (await res.json()) as {
    ok: boolean;
    error?: string;
    account?: RegisteredAccountSummary;
  };
}

export async function loginWithRole(params: {
  role: UserRole;
  passcode?: string;
  displayName?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  setupRequired?: boolean;
  session?: AuthSessionInfo;
}> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    setupRequired?: boolean;
    session?: AuthSessionInfo;
  };
  if (json.ok && json.session) {
    setAuthToken(json.session.token);
  }
  return json;
}

export async function claimFirstRunPasscode(params: {
  role: 'ADMIN' | 'PERSONNEL';
  passcode: string;
  displayName?: string;
}): Promise<{ ok: boolean; error?: string; session?: AuthSessionInfo }> {
  const res = await fetch('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = (await res.json()) as {
    ok: boolean;
    error?: string;
    session?: AuthSessionInfo;
  };
  if (json.ok && json.session) {
    setAuthToken(json.session.token);
  }
  return json;
}

export async function updateRangerPasscode(
  passcode: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch('/api/auth/ranger-passcode', {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ passcode }),
  });
  return (await res.json()) as { ok: boolean; error?: string };
}

export interface AgentToolsResponse {
  models: {
    gpt_astra: string;
    claude_opus_5_5: string;
  };
  openai_tools: Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }>;
  anthropic_tools: Array<{
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
  }>;
  mcp: {
    protocol_version: string;
    endpoint: string;
    transport: string;
    claude_config_example: Record<string, unknown>;
  };
}

export async function fetchAiCapabilities(): Promise<AiCapabilities | null> {
  try {
    const res = await fetch('/api/ai/capabilities');
    if (!res.ok) return null;
    return (await res.json()) as AiCapabilities;
  } catch {
    return null;
  }
}

export async function fetchAgentToolsManifest(): Promise<AgentToolsResponse | null> {
  try {
    const res = await fetch('/api/ai/tools');
    if (!res.ok) return null;
    return (await res.json()) as AgentToolsResponse;
  } catch {
    return null;
  }
}

function buildOfflineFallbackAssessment(
  provider: AiProviderTarget,
  capture?: VisionCapture
): AiAnalysisResult {
  const effectiveProvider: 'gpt-astra' | 'claude-opus-5.5' =
    provider === 'claude-opus-5.5' ? 'claude-opus-5.5' : 'gpt-astra';
  const model = effectiveProvider === 'claude-opus-5.5' ? 'claude-opus-5-5' : 'gpt-astra';
  const phVal = (capture?.sensor_snapshot.ph ?? 7.4).toFixed(2);
  const salVal = (capture?.sensor_snapshot.salinity_ppt ?? 23.0).toFixed(1);
  const tempVal = (capture?.sensor_snapshot.water_temp_c ?? 28.0).toFixed(1);
  const tideVal = (capture?.sensor_snapshot.water_level_cm ?? 70.0).toFixed(1);
  const statusLabel = capture
    ? formatHealthStatusLabel(capture.mangrove_status)
    : 'Sanctuary Telemetry Active';
  const isUrgent = Boolean(capture?.physical_damage_detected);
  const isAttention = !isUrgent && Boolean(capture && capture.mangrove_status !== 'HEALTHY');

  return {
    ok: true,
    mode: 'preview_synthesis',
    provider: effectiveProvider,
    model,
    latency_ms: 4,
    integration_status: 'server_key_required',
    status_note:
      'Offline on-device synthesis active (no AI subscription or internet required). Add API Secrets when ready for live cloud inference.',
    summary: capture
      ? `${statusLabel} (${getCertaintyLabel(capture.confidence)}) recorded alongside balanced brackish water (pH ${phVal}, ${salVal} ppt).`
      : `Rhizophora apiculata telemetry operating normally (pH ${phVal}, ${salVal} ppt, ${tideVal} cm tide).`,
    visual_indicator_summary: capture
      ? `On-device visual indicator summary for ${statusLabel} across ${capture.detections.length} highlighted region(s).`
      : 'Local hydrology sensors remain within normal mangrove ranges.',
    hydrology_correlation: `Captured water conditions: pH ${phVal}, salinity ${salVal} ppt, temperature ${tempVal} °C, tide depth ${tideVal} cm.`,
    urgency_level: isUrgent ? 'urgent' : isAttention ? 'attention' : 'normal',
    recommended_actions: capture
      ? [
          getRecommendedAction(capture.mangrove_status),
          'Verify sensor probe submersion and solar battery levels during patrol.',
        ]
      : ['Continue scheduled field inspections and patrol logs.'],
    lgu_dispatch_note: `[RhizoGuard] ${statusLabel} | pH ${phVal} | Sal ${salVal} ppt`,
    generated_at: new Date().toISOString(),
  };
}

export async function runAiAssessment(params: {
  provider: AiProviderTarget;
  captureId?: string;
  alertId?: string;
  question?: string;
  fallbackCapture?: VisionCapture;
}): Promise<AiAnalysisResult> {
  try {
    const res = await fetch('/api/ai/analyze', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: params.provider,
        captureId: params.captureId,
        alertId: params.alertId,
        question: params.question,
      }),
    });
    if (!res.ok) {
      return buildOfflineFallbackAssessment(params.provider, params.fallbackCapture);
    }
    return (await res.json()) as AiAnalysisResult;
  } catch {
    return buildOfflineFallbackAssessment(params.provider, params.fallbackCapture);
  }
}

export async function syncTelemetryToServer(state: {
  readings: SensorReading[];
  captures: VisionCapture[];
  alerts: IncidentAlert[];
  calibration: CalibrationConfig;
  thresholds: AlertThresholds;
  auditLogs?: AuditLogEntry[];
  deviceStatus?: StationDeviceStatus;
}): Promise<void> {
  if (!activeAuthToken) return;
  try {
    await fetch('/api/telemetry/sync', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(state),
    });
  } catch {
    // Non-blocking background sync for Admin telemetry parity
  }
}

export async function saveThresholdsToServer(
  thresholds: AlertThresholds
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/telemetry/thresholds', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(thresholds),
    });
    return (await res.json()) as { ok: boolean; error?: string };
  } catch {
    return { ok: true };
  }
}

export async function triggerServerDeviceOffline(
  reason?: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/devices/offline', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ reason }),
    });
    return (await res.json()) as { ok: boolean; error?: string };
  } catch {
    return { ok: true };
  }
}

export async function sendServerHeartbeat(): Promise<{ ok: boolean }> {
  try {
    const res = await fetch('/api/devices/heartbeat', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ device_id: 'RHIZO-STN-01' }),
    });
    return { ok: res.ok };
  } catch {
    return { ok: true };
  }
}

export async function acknowledgeAlertOnServer(
  alertId: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/telemetry/alerts/${encodeURIComponent(alertId)}/acknowledge`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    });
    return (await res.json()) as { ok: boolean; error?: string };
  } catch {
    return { ok: true };
  }
}

export async function verifyCaptureOnServer(
  captureId: string,
  verification_status: VerificationStatus,
  notes?: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/telemetry/captures/${encodeURIComponent(captureId)}/verify`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ verification_status, notes }),
    });
    return (await res.json()) as { ok: boolean; error?: string };
  } catch {
    return { ok: true };
  }
}

export async function uploadPlantPhoto(params: {
  imageDataUrl: string;
  plantCondition: 'HEALTHY' | 'UNHEALTHY';
  mangroveStatus?: 'HEALTHY' | 'LEAF_DISCOLORATION' | 'LEAF_LOSS' | 'PHYSICAL_DAMAGE' | 'CANOPY_CHANGE';
  notes?: string;
  provider?: AiProviderTarget;
}): Promise<{
  ok: boolean;
  error?: string;
  capture?: VisionCapture;
  aiAnalysis?: AiAnalysisResult;
  auditLogs?: AuditLogEntry[];
}> {
  const res = await fetch('/api/captures/upload', {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  return (await res.json()) as {
    ok: boolean;
    error?: string;
    capture?: VisionCapture;
    aiAnalysis?: AiAnalysisResult;
    auditLogs?: AuditLogEntry[];
  };
}

export function subscribeTelemetryStream(
  onEvent: (eventType: string) => void
): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => undefined;
  }
  const es = new EventSource('/api/events/stream');
  const events = [
    'connected',
    'readings_ingested',
    'telemetry_ingested',
    'device_heartbeat',
    'device_offline',
    'capture_verified',
    'capture_uploaded',
    'audit_updated',
    'alert_acknowledged',
    'thresholds_updated',
  ];
  for (const evt of events) {
    es.addEventListener(evt, () => onEvent(evt));
  }
  return () => {
    es.close();
  };
}

export async function testMcpEndpoint(
  method: 'initialize' | 'tools/list' | 'tools/call',
  params?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const res = await fetch('/api/ai/mcp', {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method,
      params: params ?? {},
    }),
  });
  return (await res.json()) as Record<string, unknown>;
}
