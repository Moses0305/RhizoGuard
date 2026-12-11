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

export function getApiBaseUrl(): string {
  try {
    const raw =
      typeof import.meta !== 'undefined' &&
      (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL;
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
    return '';
  } catch {
    return '';
  }
}

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (activeAuthToken) {
    headers.Authorization = `Bearer ${activeAuthToken}`;
  }
  return headers;
}

async function parseApiJson<T>(res: Response): Promise<{
  data?: T;
  apiUnavailable: boolean;
}> {
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return { apiUnavailable: res.status === 404 || res.status === 405 || contentType.includes('text/html') };
  }
  try {
    const data = (await res.json()) as T;
    return { data, apiUnavailable: false };
  } catch {
    return { apiUnavailable: res.status === 404 || res.status === 405 };
  }
}

// Browser-local fallback accounts used ONLY on purely static/offline hosts where /api is 404.
// Passwords are PBKDF2-SHA256 salted per user; no credentials or server secrets live in client code.
const STATIC_ACCOUNTS_KEY = 'rhizoguard_static_accounts_v1';

interface LocalStaticAccount {
  id: string;
  displayName: string;
  username: string;
  role: 'ADMIN' | 'PERSONNEL';
  saltHex: string;
  hashHex: string;
  createdAt: string;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function deriveLocalPasswordHash(password: string, saltHex: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto unavailable.');
  }
  const keyMaterial = await subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const saltBytes = fromHex(saltHex);
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return toHex(new Uint8Array(bits));
}

function readLocalStaticAccounts(): LocalStaticAccount[] {
  try {
    const raw = window.localStorage.getItem(STATIC_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalStaticAccount[]) : [];
  } catch {
    return [];
  }
}

function writeLocalStaticAccounts(accounts: LocalStaticAccount[]): void {
  try {
    window.localStorage.setItem(STATIC_ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {
    // Ignore storage quota errors
  }
}

export async function fetchAuthStatus(): Promise<AuthStatusInfo> {
  try {
    const res = await fetch(apiUrl('/api/auth/status'));
    const parsed = await parseApiJson<Partial<AuthStatusInfo>>(res);
    if (!res.ok || parsed.apiUnavailable || !parsed.data) {
      const localCount = readLocalStaticAccounts().length;
      const hasLocalAdmin = readLocalStaticAccounts().some((a) => a.role === 'ADMIN');
      return {
        adminConfigured: false,
        rangerConfigured: false,
        adminViaEnv: false,
        rangerViaEnv: false,
        viewerViaEnv: false,
        hasAdminAccount: hasLocalAdmin,
        accountCount: localCount,
      };
    }
    const json = parsed.data;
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
    const localAccounts = readLocalStaticAccounts();
    return {
      adminConfigured: false,
      rangerConfigured: false,
      adminViaEnv: false,
      rangerViaEnv: false,
      viewerViaEnv: false,
      hasAdminAccount: localAccounts.some((a) => a.role === 'ADMIN'),
      accountCount: localAccounts.length,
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
  try {
    const res = await fetch(apiUrl('/api/auth/register'), {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(params),
    });
    const parsed = await parseApiJson<{
      ok: boolean;
      error?: string;
      account?: RegisteredAccountSummary;
    }>(res);
    if (!parsed.apiUnavailable && parsed.data) {
      return parsed.data;
    }
  } catch {
    // Fall through only when API endpoint is unreachable on a static host
  }

  if (params.role === 'VIEWER') {
    return {
      ok: false,
      error: 'Viewer accounts use the Viewer Log In tab directly.',
    };
  }
  const normalizedUser = params.username.trim().toLowerCase();
  const displayName = params.displayName.trim();
  const existing = readLocalStaticAccounts();
  if (existing.some((a) => a.username === normalizedUser)) {
    return { ok: false, error: 'An account with this email or username already exists.' };
  }
  try {
    const saltHex = toHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
    const hashHex = await deriveLocalPasswordHash(params.password, saltHex);
    const created: LocalStaticAccount = {
      id: `loc-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      displayName,
      username: normalizedUser,
      role: params.role === 'ADMIN' ? 'ADMIN' : 'PERSONNEL',
      saltHex,
      hashHex,
      createdAt: new Date().toISOString(),
    };
    writeLocalStaticAccounts([...existing, created]);
    return {
      ok: true,
      account: {
        id: created.id,
        displayName: created.displayName,
        username: created.username,
        role: created.role,
        createdAt: created.createdAt,
      },
    };
  } catch {
    return { ok: false, error: 'Unable to reach RhizoGuard registration server.' };
  }
}

export async function loginWithAccount(params: {
  username: string;
  password: string;
}): Promise<{
  ok: boolean;
  error?: string;
  session?: AuthSessionInfo;
}> {
  try {
    const res = await fetch(apiUrl('/api/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'account',
        username: params.username,
        password: params.password,
      }),
    });
    const parsed = await parseApiJson<{
      ok: boolean;
      error?: string;
      session?: AuthSessionInfo;
    }>(res);
    if (!parsed.apiUnavailable && parsed.data) {
      if (parsed.data.ok && parsed.data.session) {
        setAuthToken(parsed.data.session.token);
      }
      return parsed.data;
    }
  } catch {
    // Fall through only when API endpoint is unreachable on a static host
  }

  // Static-host offline fallback using PBKDF2-salted local accounts
  const normalizedUser = params.username.trim().toLowerCase();
  const account = readLocalStaticAccounts().find((a) => a.username === normalizedUser);
  if (!account) {
    return {
      ok: false,
      error:
        'No RhizoGuard server (/api) responded and no local account was found on this browser. Click Create new account to register.',
    };
  }
  try {
    const hashHex = await deriveLocalPasswordHash(params.password, account.saltHex);
    if (hashHex !== account.hashHex) {
      return { ok: false, error: 'Invalid email/username or password.' };
    }
    const localSession: AuthSessionInfo = {
      token: `local-static-${account.id}`,
      role: account.role,
      displayName: account.displayName,
      username: account.username,
      landingTab: account.role === 'PERSONNEL' ? 'alerts' : 'overview',
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
    };
    setAuthToken(localSession.token);
    return { ok: true, session: localSession };
  } catch {
    return { ok: false, error: 'Unable to verify local account credentials.' };
  }
}

export async function loginAsViewer(params: {
  displayName: string;
  password: string;
}): Promise<{
  ok: boolean;
  error?: string;
  session?: AuthSessionInfo;
}> {
  try {
    const res = await fetch(apiUrl('/api/auth/viewer'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const parsed = await parseApiJson<{
      ok: boolean;
      error?: string;
      session?: AuthSessionInfo;
    }>(res);
    if (parsed.apiUnavailable || !parsed.data) {
      return {
        ok: false,
        error:
          'RhizoGuard backend API (/api) is not active on this host. Deploy with Vercel Serverless Functions (api/[...path].ts + vercel.json) or set VITE_API_BASE_URL.',
      };
    }
    if (parsed.data.ok && parsed.data.session) {
      setAuthToken(parsed.data.session.token);
    }
    return parsed.data;
  } catch {
    return {
      ok: false,
      error: 'Unable to reach RhizoGuard authentication server.',
    };
  }
}

export async function logoutSession(): Promise<void> {
  if (!activeAuthToken || activeAuthToken.startsWith('local-static-')) return;
  try {
    await fetch(apiUrl('/api/auth/logout'), {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    });
  } catch {
    // Non-blocking logout audit
  }
}

export async function fetchTelemetryState(): Promise<{
  ok: boolean;
  readings?: SensorReading[];
  captures?: VisionCapture[];
  alerts?: IncidentAlert[];
  auditLogs?: AuditLogEntry[];
  deviceStatus?: StationDeviceStatus;
} | null> {
  try {
    const res = await fetch(apiUrl('/api/telemetry/state'));
    if (!res.ok) return null;
    const parsed = await parseApiJson<{
      ok: boolean;
      readings?: SensorReading[];
      captures?: VisionCapture[];
      alerts?: IncidentAlert[];
      auditLogs?: AuditLogEntry[];
      deviceStatus?: StationDeviceStatus;
    }>(res);
    if (parsed.apiUnavailable || !parsed.data) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export async function fetchAuditLogs(): Promise<AuditLogEntry[]> {
  try {
    const res = await fetch(apiUrl('/api/telemetry/audit'), {
      headers: buildAuthHeaders(),
    });
    if (!res.ok) return [];
    const parsed = await parseApiJson<{ ok: boolean; auditLogs?: AuditLogEntry[] }>(res);
    return Array.isArray(parsed.data?.auditLogs) ? parsed.data.auditLogs : [];
  } catch {
    return [];
  }
}

export async function fetchRegisteredAccounts(): Promise<RegisteredAccountSummary[]> {
  try {
    const res = await fetch(apiUrl('/api/auth/accounts'), {
      headers: buildAuthHeaders(),
    });
    if (!res.ok) return [];
    const parsed = await parseApiJson<{ ok: boolean; accounts?: RegisteredAccountSummary[] }>(res);
    return Array.isArray(parsed.data?.accounts) ? parsed.data.accounts : [];
  } catch {
    return [];
  }
}

export async function updateAccountRole(
  accountId: string,
  role: UserRole
): Promise<{ ok: boolean; error?: string; account?: RegisteredAccountSummary }> {
  const res = await fetch(apiUrl(`/api/auth/accounts/${encodeURIComponent(accountId)}/role`), {
    method: 'PATCH',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ role }),
  });
  const parsed = await parseApiJson<{
    ok: boolean;
    error?: string;
    account?: RegisteredAccountSummary;
  }>(res);
  return parsed.data ?? { ok: false, error: 'Backend API unavailable.' };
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
  const res = await fetch(apiUrl('/api/auth/login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const parsed = await parseApiJson<{
    ok: boolean;
    error?: string;
    setupRequired?: boolean;
    session?: AuthSessionInfo;
  }>(res);
  const json = parsed.data ?? { ok: false, error: 'Backend API unavailable.' };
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
  const res = await fetch(apiUrl('/api/auth/setup'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const parsed = await parseApiJson<{
    ok: boolean;
    error?: string;
    session?: AuthSessionInfo;
  }>(res);
  const json = parsed.data ?? { ok: false, error: 'Backend API unavailable.' };
  if (json.ok && json.session) {
    setAuthToken(json.session.token);
  }
  return json;
}

export async function updateRangerPasscode(
  passcode: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(apiUrl('/api/auth/ranger-passcode'), {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ passcode }),
  });
  const parsed = await parseApiJson<{ ok: boolean; error?: string }>(res);
  return parsed.data ?? { ok: false, error: 'Backend API unavailable.' };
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
    const res = await fetch(apiUrl('/api/ai/capabilities'));
    if (!res.ok) return null;
    const parsed = await parseApiJson<AiCapabilities>(res);
    return parsed.data ?? null;
  } catch {
    return null;
  }
}

export async function fetchAgentToolsManifest(): Promise<AgentToolsResponse | null> {
  try {
    const res = await fetch(apiUrl('/api/ai/tools'));
    if (!res.ok) return null;
    const parsed = await parseApiJson<AgentToolsResponse>(res);
    return parsed.data ?? null;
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
    const res = await fetch(apiUrl('/api/ai/analyze'), {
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
    const parsed = await parseApiJson<AiAnalysisResult>(res);
    return parsed.data ?? buildOfflineFallbackAssessment(params.provider, params.fallbackCapture);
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
  if (!activeAuthToken || activeAuthToken.startsWith('local-static-')) return;
  try {
    await fetch(apiUrl('/api/telemetry/sync'), {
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
    const res = await fetch(apiUrl('/api/telemetry/thresholds'), {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(thresholds),
    });
    const parsed = await parseApiJson<{ ok: boolean; error?: string }>(res);
    return parsed.data ?? { ok: true };
  } catch {
    return { ok: true };
  }
}

export async function triggerServerDeviceOffline(
  reason?: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(apiUrl('/api/devices/offline'), {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ reason }),
    });
    const parsed = await parseApiJson<{ ok: boolean; error?: string }>(res);
    return parsed.data ?? { ok: true };
  } catch {
    return { ok: true };
  }
}

export async function sendServerHeartbeat(): Promise<{ ok: boolean }> {
  try {
    const res = await fetch(apiUrl('/api/devices/heartbeat'), {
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
    const res = await fetch(apiUrl(`/api/telemetry/alerts/${encodeURIComponent(alertId)}/acknowledge`), {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    });
    const parsed = await parseApiJson<{ ok: boolean; error?: string }>(res);
    return parsed.data ?? { ok: true };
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
    const res = await fetch(apiUrl(`/api/telemetry/captures/${encodeURIComponent(captureId)}/verify`), {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ verification_status, notes }),
    });
    const parsed = await parseApiJson<{ ok: boolean; error?: string }>(res);
    return parsed.data ?? { ok: true };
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
  const res = await fetch(apiUrl('/api/captures/upload'), {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  const parsed = await parseApiJson<{
    ok: boolean;
    error?: string;
    capture?: VisionCapture;
    aiAnalysis?: AiAnalysisResult;
    auditLogs?: AuditLogEntry[];
  }>(res);
  return parsed.data ?? { ok: false, error: 'Backend API (/api/captures/upload) unavailable.' };
}

export function subscribeTelemetryStream(
  onEvent: (eventType: string) => void
): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => undefined;
  }
  const es = new EventSource(apiUrl('/api/events/stream'));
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
  const res = await fetch(apiUrl('/api/ai/mcp'), {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method,
      params: params ?? {},
    }),
  });
  const parsed = await parseApiJson<Record<string, unknown>>(res);
  return parsed.data ?? { ok: false, error: 'MCP backend unavailable.' };
}
