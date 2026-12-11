import type {
  AiAnalysisResult,
  AiAssessmentRecord,
  AiCapabilities,
  AiProviderTarget,
  AlertThresholds,
  AuditLogEntry,
  AuthSessionInfo,
  AuthStatusInfo,
  CalibrationConfig,
  IncidentAlert,
  MangroveHealthStatus,
  PixelColorMetrics,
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
import {
  classifyMangroveFromPixels,
  extractImagePixelMetricsFromUrl,
} from '../utils/imageFeatureExtractor';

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
    return {
      apiUnavailable:
        res.status === 404 ||
        res.status === 405 ||
        res.status >= 500 ||
        contentType.includes('text/html'),
    };
  }
  try {
    const data = (await res.json()) as T;
    return { data, apiUnavailable: false };
  } catch {
    return { apiUnavailable: res.status === 404 || res.status === 405 || res.status >= 500 };
  }
}

// Browser-local fallback accounts & audit logs used ONLY on purely static/offline hosts where /api is unavailable.
// Passwords use PBKDF2-SHA256 verification; no plaintext passcodes or server secrets live in client code.
const STATIC_ACCOUNTS_KEY = 'rhizoguard_static_accounts_v1';
const STATIC_AUDIT_KEY = 'rhizoguard_static_audit_v1';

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

function readLocalStaticAuditLogs(): AuditLogEntry[] {
  try {
    const raw = window.localStorage.getItem(STATIC_AUDIT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AuditLogEntry[]) : [];
  } catch {
    return [];
  }
}

function appendLocalStaticAuditLog(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): void {
  try {
    const next: AuditLogEntry = {
      id: `loc-aud-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    const existing = readLocalStaticAuditLogs();
    window.localStorage.setItem(STATIC_AUDIT_KEY, JSON.stringify([next, ...existing].slice(0, 200)));
  } catch {
    // Ignore storage quota errors
  }
}

let activeStaticActor: {
  displayName: string;
  username: string;
  role: UserRole;
} | null = null;

async function sha256Hex(value: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto unavailable.');
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(value));
  return toHex(new Uint8Array(digest));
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

  if (params.role !== 'ADMIN' && params.role !== 'PERSONNEL') {
    return {
      ok: false,
      error: 'Only Admin or Ranger (PERSONNEL) accounts can be created.',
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
    activeStaticActor = {
      displayName: localSession.displayName,
      username: localSession.username ?? normalizedUser,
      role: localSession.role,
    };
    appendLocalStaticAuditLog({
      actor_role: localSession.role,
      actor_name: localSession.displayName,
      actor_username: localSession.username,
      action: 'AUTH_LOGIN',
      target: localSession.username ?? localSession.displayName,
      details: `${localSession.displayName} (${localSession.role === 'PERSONNEL' ? 'Ranger' : 'Admin'}) signed in.`,
    });
    setAuthToken(localSession.token);
    return { ok: true, session: localSession };
  } catch {
    return { ok: false, error: 'Unable to verify local account credentials.' };
  }
}

export async function logoutSession(): Promise<void> {
  if (activeAuthToken?.startsWith('local-static-')) {
    if (activeStaticActor) {
      appendLocalStaticAuditLog({
        actor_role: activeStaticActor.role,
        actor_name: activeStaticActor.displayName,
        actor_username: activeStaticActor.username,
        action: 'AUTH_LOGOUT',
        target: activeStaticActor.username,
        details: `${activeStaticActor.displayName} (${activeStaticActor.role === 'PERSONNEL' ? 'Ranger' : 'Admin'}) logged out.`,
      });
    }
    activeStaticActor = null;
    setAuthToken(null);
    return;
  }
  if (!activeAuthToken) return;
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
  if (activeAuthToken?.startsWith('local-static-')) {
    return readLocalStaticAuditLogs();
  }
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
  if (activeAuthToken?.startsWith('local-static-')) {
    return readLocalStaticAccounts().map((a) => ({
      id: a.id,
      displayName: a.displayName,
      username: a.username,
      role: a.role,
      createdAt: a.createdAt,
    }));
  }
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
  if (activeAuthToken?.startsWith('local-static-')) {
    if (role !== 'ADMIN' && role !== 'PERSONNEL') {
      return { ok: false, error: 'Only Admin or Ranger roles can be assigned to staff accounts.' };
    }
    const accounts = readLocalStaticAccounts();
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return { ok: false, error: 'Account not found.' };
    accounts[idx] = { ...accounts[idx], role };
    writeLocalStaticAccounts(accounts);
    const updated = accounts[idx];
    return {
      ok: true,
      account: {
        id: updated.id,
        displayName: updated.displayName,
        username: updated.username,
        role: updated.role,
        createdAt: updated.createdAt,
      },
    };
  }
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
  const effectiveProvider: 'gemini-4-hydrogen' | 'gpt-astra' | 'claude-opus-5.5' =
    provider === 'gemini-4-hydrogen'
      ? 'gemini-4-hydrogen'
      : provider === 'claude-opus-5.5'
        ? 'claude-opus-5.5'
        : 'gpt-astra';
  const model =
    effectiveProvider === 'gemini-4-hydrogen'
      ? 'gemini-4-hydrogen'
      : effectiveProvider === 'claude-opus-5.5'
        ? 'claude-opus-5-5'
        : 'gpt-astra';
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

export interface PhotoPredictionPreview {
  ok: boolean;
  error?: string;
  predictedCondition?: 'HEALTHY' | 'UNHEALTHY';
  mangroveStatus?: MangroveHealthStatus;
  confidence?: number;
  modelVersion?: string;
  discolorationScore?: number;
  leafCount?: number;
  canopyCoveragePct?: number;
  humanDetected?: boolean;
  physicalDamageDetected?: boolean;
  assessment?: AiAssessmentRecord;
  aiAnalysis?: AiAnalysisResult;
}

export async function analyzePlantPhotoPreview(params: {
  imageDataUrl: string;
  notes?: string;
  provider?: AiProviderTarget;
  pixelMetrics?: PixelColorMetrics | null;
}): Promise<PhotoPredictionPreview> {
  const trimmedImage = params.imageDataUrl.trim();
  const isSafeImage = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(
    trimmedImage
  );
  const isAssetSample = trimmedImage.startsWith('/src/assets/images/');
  if ((!isSafeImage && !isAssetSample) || trimmedImage.length > 2_800_000) {
    return { ok: false, error: 'Please upload a valid PNG, JPEG, or WebP photo under 2 MB.' };
  }

  const metrics =
    params.pixelMetrics !== undefined
      ? params.pixelMetrics
      : await extractImagePixelMetricsFromUrl(trimmedImage);

  if (!activeAuthToken?.startsWith('local-static-')) {
    try {
      const res = await fetch(apiUrl('/api/captures/analyze-photo'), {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          imageDataUrl: trimmedImage,
          notes: params.notes,
          provider: params.provider ?? 'auto',
          pixelMetrics: metrics,
        }),
      });
      const parsed = await parseApiJson<PhotoPredictionPreview>(res);
      if (!parsed.apiUnavailable && parsed.data) {
        return parsed.data;
      }
    } catch {
      // Fall through to edge pixel classifier when /api is unreachable
    }
  }

  const edge = classifyMangroveFromPixels(metrics, {
    imageUrl: trimmedImage,
    notes: params.notes,
  });
  const modelVersion = 'rhizoguard-edge-rgb-v1';
  const assessment: AiAssessmentRecord = {
    capture_id: 'preview',
    model_version: modelVersion,
    predicted_condition: edge.predicted_condition,
    mangrove_status: edge.mangrove_status,
    discoloration_score: edge.discoloration_score,
    leaf_count: edge.leaf_count,
    canopy_coverage: edge.canopy_coverage_pct,
    confidence: edge.confidence,
    visual_indicators: edge.visual_indicators,
    raw_output: {
      classifier: modelVersion,
      pixel_metrics: metrics ?? null,
      predicted_condition: edge.predicted_condition,
      mangrove_status: edge.mangrove_status,
      discoloration_score: edge.discoloration_score,
      leaf_count: edge.leaf_count,
      canopy_coverage_pct: edge.canopy_coverage_pct,
      confidence: edge.confidence,
    },
  };

  return {
    ok: true,
    predictedCondition: edge.predicted_condition,
    mangroveStatus: edge.mangrove_status,
    confidence: edge.confidence,
    modelVersion,
    discolorationScore: edge.discoloration_score,
    leafCount: edge.leaf_count,
    canopyCoveragePct: edge.canopy_coverage_pct,
    humanDetected: edge.human_detected,
    physicalDamageDetected: edge.physical_damage_detected,
    assessment,
    aiAnalysis: {
      ...buildOfflineFallbackAssessment(params.provider ?? 'gemini-4-hydrogen'),
      model: modelVersion,
      summary: edge.summary,
      visual_indicator_summary: edge.visual_indicators.join(' · '),
      urgency_level: edge.physical_damage_detected
        ? 'urgent'
        : edge.predicted_condition === 'UNHEALTHY'
          ? 'attention'
          : 'normal',
    },
  };
}

export async function uploadPlantPhoto(params: {
  imageDataUrl: string;
  plantCondition?: 'AUTO' | 'HEALTHY' | 'UNHEALTHY';
  mangroveStatus?: 'HEALTHY' | 'LEAF_DISCOLORATION' | 'LEAF_LOSS' | 'PHYSICAL_DAMAGE' | 'CANOPY_CHANGE';
  notes?: string;
  provider?: AiProviderTarget;
  pixelMetrics?: PixelColorMetrics | null;
}): Promise<{
  ok: boolean;
  error?: string;
  capture?: VisionCapture;
  aiAnalysis?: AiAnalysisResult;
  aiAssessment?: AiAssessmentRecord;
  newAlert?: IncidentAlert;
  auditLogs?: AuditLogEntry[];
}> {
  const trimmedImage = params.imageDataUrl.trim();
  const isSafeImage = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(
    trimmedImage
  );
  const isAssetSample = trimmedImage.startsWith('/src/assets/images/');
  if ((!isSafeImage && !isAssetSample) || trimmedImage.length > 2_800_000) {
    return { ok: false, error: 'Please upload a valid PNG, JPEG, or WebP photo under 2 MB.' };
  }

  const metrics =
    params.pixelMetrics !== undefined
      ? params.pixelMetrics
      : await extractImagePixelMetricsFromUrl(trimmedImage);

  const requestBody: Record<string, unknown> = {
    imageDataUrl: trimmedImage,
    notes: params.notes,
    provider: params.provider ?? 'auto',
    pixelMetrics: metrics,
  };
  if (params.plantCondition === 'HEALTHY' || params.plantCondition === 'UNHEALTHY') {
    requestBody.plantCondition = params.plantCondition;
    requestBody.mangroveStatus = params.mangroveStatus;
  }

  if (!activeAuthToken?.startsWith('local-static-')) {
    try {
      const res = await fetch(apiUrl('/api/captures/upload'), {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(requestBody),
      });
      const parsed = await parseApiJson<{
        ok: boolean;
        error?: string;
        capture?: VisionCapture;
        aiAnalysis?: AiAnalysisResult;
        aiAssessment?: AiAssessmentRecord;
        newAlert?: IncidentAlert;
        auditLogs?: AuditLogEntry[];
      }>(res);
      if (!parsed.apiUnavailable && parsed.data) {
        return parsed.data;
      }
    } catch {
      // Fall through to local edge classifier when /api is unreachable
    }
  }

  const edge = classifyMangroveFromPixels(metrics, {
    imageUrl: trimmedImage,
    notes: params.notes,
  });
  const isOverride = params.plantCondition === 'HEALTHY' || params.plantCondition === 'UNHEALTHY';
  const predictedCondition: 'HEALTHY' | 'UNHEALTHY' = isOverride
    ? params.plantCondition === 'HEALTHY'
      ? 'HEALTHY'
      : 'UNHEALTHY'
    : edge.predicted_condition;
  const status: MangroveHealthStatus =
    predictedCondition === 'HEALTHY'
      ? 'HEALTHY'
      : isOverride && params.mangroveStatus && params.mangroveStatus !== 'HEALTHY'
        ? params.mangroveStatus
        : edge.mangrove_status === 'HEALTHY'
          ? 'LEAF_DISCOLORATION'
          : edge.mangrove_status;

  const nowIso = new Date().toISOString();
  const actorName = activeStaticActor?.displayName ?? 'Field Ranger';
  const captureId = `cap-up-${Date.now()}`;
  const modelVersion = 'rhizoguard-edge-rgb-v1';

  const aiAssessment: AiAssessmentRecord = {
    capture_id: captureId,
    model_version: modelVersion,
    predicted_condition: predictedCondition,
    mangrove_status: status,
    discoloration_score: edge.discoloration_score,
    leaf_count: edge.leaf_count,
    canopy_coverage: edge.canopy_coverage_pct,
    confidence: edge.confidence,
    visual_indicators: edge.visual_indicators,
    raw_output: {
      classifier: modelVersion,
      pixel_metrics: metrics ?? null,
      predicted_condition: predictedCondition,
      mangrove_status: status,
      discoloration_score: edge.discoloration_score,
      leaf_count: edge.leaf_count,
      canopy_coverage_pct: edge.canopy_coverage_pct,
      confidence: edge.confidence,
    },
  };

  const capture: VisionCapture = {
    id: captureId,
    station_id: 'RHIZO-STN-01',
    timestamp: nowIso,
    event_type: `AI_AUTO_UPLOAD_${status}`,
    mangrove_status: status,
    confidence: edge.confidence,
    model_version: modelVersion,
    discoloration_score: edge.discoloration_score,
    leaf_count: edge.leaf_count,
    canopy_coverage_pct: edge.canopy_coverage_pct,
    human_detected: edge.human_detected,
    physical_damage_detected: status === 'PHYSICAL_DAMAGE' || edge.physical_damage_detected,
    detections: [
      {
        label: predictedCondition === 'HEALTHY' ? 'healthy_rhizophora_canopy' : status.toLowerCase(),
        category: edge.detection_category,
        confidence: edge.confidence,
        bbox: [90, 75, 550, 410],
      },
    ],
    image_url: trimmedImage,
    verification_status: 'Unverified',
    verification_notes:
      params.notes?.trim() ||
      `AI (${modelVersion}) predicted ${predictedCondition} (${formatHealthStatusLabel(status)}).`,
    uploaded_by_name: actorName,
    uploaded_by_role: activeStaticActor?.role ?? 'PERSONNEL',
    plant_condition: predictedCondition,
    upload_notes: params.notes?.trim() || undefined,
    sensor_snapshot: {
      ph: 7.4,
      ec_ms_cm: 36.2,
      salinity_ppt: 22.8,
      water_temp_c: 28.1,
      water_level_cm: 68.5,
    },
    ai_assessment: aiAssessment,
  };

  const aiAnalysis =
    predictedCondition === 'UNHEALTHY'
      ? {
          ...buildOfflineFallbackAssessment(params.provider ?? 'gemini-4-hydrogen', capture),
          model: modelVersion,
          summary: edge.summary,
        }
      : undefined;
  if (aiAnalysis) {
    capture.ai_care_tips = aiAnalysis;
  }

  appendLocalStaticAuditLog({
    actor_role: activeStaticActor?.role ?? 'PERSONNEL',
    actor_name: actorName,
    actor_username: activeStaticActor?.username,
    action: 'UPLOAD_PLANT_PHOTO',
    target: capture.id,
    details: `${actorName} uploaded photo -> AI predicted ${predictedCondition} (${status}).`,
  });

  return {
    ok: true,
    capture,
    aiAnalysis,
    aiAssessment,
    auditLogs: readLocalStaticAuditLogs(),
  };
}

export async function updatePlantCapture(
  captureId: string,
  params: {
    plantCondition: 'HEALTHY' | 'UNHEALTHY';
    mangroveStatus?: 'HEALTHY' | 'LEAF_DISCOLORATION' | 'LEAF_LOSS' | 'PHYSICAL_DAMAGE' | 'CANOPY_CHANGE';
    notes?: string;
    imageDataUrl?: string;
    provider?: AiProviderTarget;
  },
  existingCapture?: VisionCapture
): Promise<{
  ok: boolean;
  error?: string;
  capture?: VisionCapture;
  aiAnalysis?: AiAnalysisResult;
  auditLogs?: AuditLogEntry[];
}> {
  if (params.imageDataUrl) {
    const trimmed = params.imageDataUrl.trim();
    const isDataUrl = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed);
    const isAssetImg = trimmed.startsWith('/src/assets/images/');
    if ((!isDataUrl && !isAssetImg) || trimmed.length > 2_800_000) {
      return { ok: false, error: 'Please select a valid PNG, JPEG, or WebP photo under 2 MB.' };
    }
  }

  if (!activeAuthToken?.startsWith('local-static-')) {
    try {
      const res = await fetch(apiUrl(`/api/captures/${encodeURIComponent(captureId)}`), {
        method: 'PATCH',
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
      if (!parsed.apiUnavailable && parsed.data) {
        return parsed.data;
      }
    } catch {
      // Fall through to browser-local update when /api is unreachable
    }
  }

  const isHealthy = params.plantCondition === 'HEALTHY';
  const nextStatus = isHealthy
    ? 'HEALTHY'
    : params.mangroveStatus && params.mangroveStatus !== 'HEALTHY'
      ? params.mangroveStatus
      : 'LEAF_DISCOLORATION';
  const actorName = activeStaticActor?.displayName ?? 'Field Ranger';
  const cleanNotes = params.notes?.trim() ?? '';

  const base: VisionCapture = existingCapture ?? {
    id: captureId,
    station_id: 'RHIZO-STN-01',
    timestamp: new Date().toISOString(),
    event_type: isHealthy ? 'FIELD_UPLOAD_HEALTHY' : `FIELD_UPLOAD_${nextStatus}`,
    mangrove_status: nextStatus,
    confidence: 1.0,
    human_detected: false,
    physical_damage_detected: nextStatus === 'PHYSICAL_DAMAGE',
    detections: [],
    image_url: params.imageDataUrl ?? '',
    verification_status: isHealthy ? 'Resolved' : 'Unverified',
    sensor_snapshot: {
      ph: 7.4,
      ec_ms_cm: 36.2,
      salinity_ppt: 22.8,
      water_temp_c: 28.1,
      water_level_cm: 68.5,
    },
  };

  const updated: VisionCapture = {
    ...base,
    mangrove_status: nextStatus,
    physical_damage_detected: nextStatus === 'PHYSICAL_DAMAGE',
    plant_condition: params.plantCondition,
    image_url: params.imageDataUrl ? params.imageDataUrl.trim() : base.image_url,
    upload_notes: cleanNotes || undefined,
    verification_notes: cleanNotes || base.verification_notes,
    verification_status: isHealthy
      ? 'Resolved'
      : base.verification_status === 'Resolved'
        ? 'Unverified'
        : base.verification_status,
    detections: [
      {
        label: isHealthy ? 'healthy_rhizophora_baseline' : nextStatus.toLowerCase(),
        confidence: base.confidence ?? 1.0,
        bbox: base.detections[0]?.bbox ?? [70, 55, 570, 425],
      },
    ],
  };

  const aiAnalysis = !isHealthy
    ? buildOfflineFallbackAssessment(params.provider ?? 'gemini-4-hydrogen', updated)
    : undefined;
  updated.ai_care_tips = aiAnalysis;

  appendLocalStaticAuditLog({
    actor_role: activeStaticActor?.role ?? 'PERSONNEL',
    actor_name: actorName,
    actor_username: activeStaticActor?.username,
    action: 'EDIT_PLANT_PHOTO',
    target: captureId,
    details: `${actorName} updated photo ${captureId} (${params.plantCondition}, ${nextStatus}).`,
  });

  return {
    ok: true,
    capture: updated,
    aiAnalysis,
    auditLogs: readLocalStaticAuditLogs(),
  };
}

export async function deletePlantCapture(captureId: string): Promise<{
  ok: boolean;
  error?: string;
  deletedId?: string;
  auditLogs?: AuditLogEntry[];
}> {
  if (!activeAuthToken?.startsWith('local-static-')) {
    try {
      const res = await fetch(apiUrl(`/api/captures/${encodeURIComponent(captureId)}`), {
        method: 'DELETE',
        headers: buildAuthHeaders(),
      });
      const parsed = await parseApiJson<{
        ok: boolean;
        error?: string;
        deletedId?: string;
        auditLogs?: AuditLogEntry[];
      }>(res);
      if (!parsed.apiUnavailable && parsed.data) {
        return parsed.data;
      }
    } catch {
      // Fall through to local delete when /api is unreachable
    }
  }

  const actorName = activeStaticActor?.displayName ?? 'Field Ranger';
  appendLocalStaticAuditLog({
    actor_role: activeStaticActor?.role ?? 'PERSONNEL',
    actor_name: actorName,
    actor_username: activeStaticActor?.username,
    action: 'DELETE_PLANT_PHOTO',
    target: captureId,
    details: `${actorName} removed photo record ${captureId}.`,
  });

  return {
    ok: true,
    deletedId: captureId,
    auditLogs: readLocalStaticAuditLogs(),
  };
}

export function subscribeTelemetryStream(
  onEvent: (eventType: string) => void
): () => void {
  if (
    typeof window === 'undefined' ||
    typeof EventSource === 'undefined' ||
    activeAuthToken?.startsWith('local-static-')
  ) {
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
    'capture_updated',
    'capture_deleted',
    'alert_created',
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
