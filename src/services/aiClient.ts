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
  LguNotificationRecord,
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

import { validateAccountContacts, type AccountContacts, type StationContact } from '../utils/accountContacts';
import type { AlertDeliveryChannel, AlertDraftRecipient } from '../utils/alertMessage';
import { getStationId, type StationId } from '../utils/stations';

// Browser-local fallback accounts & audit logs used ONLY on purely static/offline hosts where /api is unavailable.
// Passwords use PBKDF2-SHA256 verification; no plaintext passcodes or server secrets live in client code.
const STATIC_ACCOUNTS_KEY = 'rhizoguard_static_accounts_v1';
const STATIC_AUDIT_KEY = 'rhizoguard_static_audit_v1';

interface LocalStaticAccount {
  id: string;
  contacts?: AccountContacts;
  displayName: string;
  username: string;
  role: UserRole;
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
      rangerInviteRequired: Boolean(json.rangerInviteRequired),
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
} & AccountContacts): Promise<{
  ok: boolean;
  error?: string;
  account?: RegisteredAccountSummary;
}> {
  const contacts = validateAccountContacts(params);
  if (!contacts.ok) return contacts;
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

  if (params.role === 'VIEWER' && activeStaticActor?.role !== 'ADMIN') {
    return { ok: false, error: 'Ask an Admin to create a Viewer account.' };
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
      contacts: contacts.contacts,
      role: params.role,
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
        stationId: created.contacts?.stationId,
        role: created.role,
        createdAt: created.createdAt,
      },
    };
  } catch {
    return { ok: false, error: 'Unable to reach RhizoGuard registration server.' };
  }
}


import { scanPeople } from './personDetector';
import { applyPersonScan, isPersonBox, type PersonScan } from '../utils/personScan';

type ContactProfileResult = { ok: boolean; contacts?: AccountContacts | null; error?: string };

export async function accountNotificationProfile(contacts?: AccountContacts, accountId?: string): Promise<ContactProfileResult> {
  const path = accountId
    ? '/api/auth/accounts/' + encodeURIComponent(accountId) + '/notification-profile'
    : '/api/auth/notification-profile';
  try {
    const response = await fetch(apiUrl(path), {
      method: contacts ? 'PATCH' : 'GET',
      headers: buildAuthHeaders(contacts ? { 'Content-Type': 'application/json' } : undefined),
      body: contacts ? JSON.stringify(contacts) : undefined,
    });
    const parsed = await parseApiJson<ContactProfileResult>(response);
    if (parsed.data) return parsed.data;
  } catch {
    // Server profiles remain on the server, including during an outage.
  }
  return { ok: false, error: 'Connect to the RhizoGuard server to manage notification contacts.' };
}


type StationContactsResult = { ok: boolean; contacts?: StationContact[]; revision?: string; error?: string };

export async function stationNotificationContacts(
  stationId: StationId,
  update?: { contacts: StationContact[]; revision: string },
): Promise<StationContactsResult> {
  try {
    const response = await fetch(apiUrl('/api/auth/stations/' + encodeURIComponent(stationId) + '/contacts'), {
      method: update ? 'PATCH' : 'GET',
      headers: buildAuthHeaders(update ? { 'Content-Type': 'application/json' } : undefined),
      body: update ? JSON.stringify(update) : undefined,
    });
    const parsed = await parseApiJson<StationContactsResult>(response);
    if (parsed.data) return parsed.data;
  } catch {
    // Roster edits require the server.
  }
  return { ok: false, error: 'Connect to the RhizoGuard server to manage station contacts.' };
}

type AlertDispatchResult = {
  ok: boolean;
  error?: string;
  missingStationContacts?: StationId;
  records?: LguNotificationRecord[];
  drafts?: AlertDraftRecipient[];
};

export async function notifyAlertContacts(alertId: string, channel?: AlertDeliveryChannel): Promise<AlertDispatchResult> {
  try {
    const response = await fetch(apiUrl('/api/telemetry/alerts/' + encodeURIComponent(alertId) + '/notify'), {
      method: 'POST',
      headers: buildAuthHeaders(channel ? { 'Content-Type': 'application/json' } : undefined),
      body: channel ? JSON.stringify({ channel }) : undefined,
    });
    const parsed = await parseApiJson<AlertDispatchResult>(response);
    if (parsed.data) return parsed.data;
  } catch {
    // Notifications require the server. The browser cannot confirm delivery during an outage.
  }
  return { ok: false, error: 'Connect to the RhizoGuard server to send notifications.' };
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
      stationId: account.contacts?.stationId,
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
      details: `${localSession.displayName} (${localSession.role === 'VIEWER' ? 'Viewer' : localSession.role === 'PERSONNEL' ? 'Ranger' : 'Admin'}) signed in.`,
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
        details: `${activeStaticActor.displayName} (${activeStaticActor.role === 'VIEWER' ? 'Viewer' : activeStaticActor.role === 'PERSONNEL' ? 'Ranger' : 'Admin'}) logged out.`,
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
  deletedCaptureIds?: string[];
  alerts?: IncidentAlert[];
  auditLogs?: AuditLogEntry[];
  deviceStatus?: StationDeviceStatus;
  stationDevices?: Record<string, StationDeviceStatus>;
  fieldMode?: boolean;
  thresholds?: AlertThresholds;
  calibration?: CalibrationConfig;
} | null> {
  try {
    const res = await fetch(apiUrl('/api/telemetry/state'), { headers: buildAuthHeaders() });
    if (!res.ok) return null;
    const parsed = await parseApiJson<{
      ok: boolean;
      readings?: SensorReading[];
      captures?: VisionCapture[];
      deletedCaptureIds?: string[];
      alerts?: IncidentAlert[];
      auditLogs?: AuditLogEntry[];
      deviceStatus?: StationDeviceStatus;
      stationDevices?: Record<string, StationDeviceStatus>;
      fieldMode?: boolean;
      thresholds?: AlertThresholds;
      calibration?: CalibrationConfig;
    }>(res);
    if (parsed.apiUnavailable || !parsed.data) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export type ResearchRecordKind = 'captures' | 'readings' | 'alerts';

export async function fetchResearchArchive(
  kind: ResearchRecordKind,
  { station, from, through, offset }: { station: string; from: string; through: string; offset: number },
  signal: AbortSignal,
) {
  const query = new URLSearchParams({ offset: String(offset) });
  if (station) query.set('station', station);
  if (from) query.set('from', from);
  if (through) query.set('through', through);
  const response = await fetch(apiUrl('/api/telemetry/archive/' + kind + '?' + query), { headers: buildAuthHeaders(), signal });
  const parsed = await parseApiJson<{ records: Array<VisionCapture | SensorReading | IncidentAlert>; nextOffset: number | null; error?: string }>(response);
  if (!response.ok || !parsed.data || !Array.isArray(parsed.data.records)) {
    throw new Error(parsed.data?.error ?? 'The research archive is unavailable.');
  }
  return parsed.data;
}

export async function fetchSightingEvidence(id: string): Promise<VisionCapture | undefined> {
  const response = await fetch(apiUrl('/api/telemetry/evidence/' + encodeURIComponent(id)), { headers: buildAuthHeaders() });
  if (!response.ok) return;
  const parsed = await parseApiJson<{ capture?: VisionCapture }>(response);
  return parsed.data?.capture;
}

export async function fetchSightingWaterHistory(id: string, signal: AbortSignal): Promise<SensorReading[]> {
  const url = apiUrl('/api/telemetry/evidence/' + encodeURIComponent(id) + '/water');
  const response = await fetch(url, { headers: buildAuthHeaders(), signal });
  if (!response.ok) return [];
  const { data } = await parseApiJson<{ readings?: SensorReading[] }>(response);
  return data?.readings ?? [];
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
      stationId: a.contacts?.stationId,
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
  const effectiveProvider = provider === 'auto' ? 'local' : provider;
  const model = effectiveProvider === 'local' ? 'rhizoguard-telemetry' : effectiveProvider;
  const phVal = (capture?.sensor_snapshot?.ph ?? 7.4).toFixed(2);
  const salVal = (capture?.sensor_snapshot?.salinity_ppt ?? 23.0).toFixed(1);
  const tempVal = (capture?.sensor_snapshot?.water_temp_c ?? 28.0).toFixed(1);
  const tideVal = (capture?.sensor_snapshot?.water_level_cm ?? 70.0).toFixed(1);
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
    integration_status: effectiveProvider === 'local' ? 'local' : 'server_key_required',
    status_note: 'This summary was generated by RhizoGuard’s built-in rules.',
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
  personScan?: PersonScan;
  physicalDamageDetected?: boolean;
  assessment?: AiAssessmentRecord;
  aiAnalysis?: AiAnalysisResult;
}

export async function analyzePlantPhotoPreview(params: {
  imageDataUrl: string;
  notes?: string;
  provider?: AiProviderTarget;
  pixelMetrics?: PixelColorMetrics | null;
  localOnly?: boolean;
}): Promise<PhotoPredictionPreview> {
  const trimmedImage = params.imageDataUrl.trim();
  const isSafeImage = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(
    trimmedImage
  );
  const isAssetSample = trimmedImage.startsWith('/src/assets/images/');
  if ((!isSafeImage && !isAssetSample) || trimmedImage.length > 2_800_000) {
    return { ok: false, error: 'Please upload a valid PNG, JPEG, or WebP photo under 2 MB.' };
  }

  const personScan = await scanPeople(trimmedImage);
  const metrics =
    params.pixelMetrics !== undefined
      ? params.pixelMetrics
      : await extractImagePixelMetricsFromUrl(trimmedImage);

  if (!params.localOnly && !activeAuthToken?.startsWith('local-static-')) {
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
        return { ...parsed.data, personScan, humanDetected: parsed.data.humanDetected || Boolean(personScan?.detections.length) };
      }
    } catch {
      // Fall through to edge pixel classifier when /api is unreachable
    }
  }

  if (!metrics && !isAssetSample) return { ok: false, error: 'The photo could not be analyzed. Try a clear JPEG, PNG, or WebP.' };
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
    humanDetected: edge.human_detected || Boolean(personScan?.detections.length),
    personScan,
    physicalDamageDetected: edge.physical_damage_detected,
    assessment,
    aiAnalysis: {
      ...buildOfflineFallbackAssessment('local'),
      model: modelVersion,
      summary: edge.summary,
      visual_indicator_summary: edge.visual_indicators.join(' · '),
      recommended_actions: [
        getRecommendedAction(edge.mangrove_status),
        'Take a follow-up photo from the same angle and compare the canopy and leaf color.',
      ],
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
  stationId: StationId;
  sensorSnapshot?: SensorReading['calibrated'];
  personScan?: PersonScan;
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

  const personScan = params.personScan ?? await scanPeople(trimmedImage);
  const requestBody: Record<string, unknown> = {
    imageDataUrl: trimmedImage,
    personScan,
    stationId: params.stationId,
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
    station_id: params.stationId,
    timestamp: nowIso,
    event_type: `AI_AUTO_UPLOAD_${status}`,
    mangrove_status: status,
    confidence: edge.confidence,
    model_version: modelVersion,
    discoloration_score: edge.discoloration_score,
    leaf_count: edge.leaf_count,
    canopy_coverage_pct: edge.canopy_coverage_pct,
    human_detected: edge.human_detected || Boolean(personScan?.detections.length),
    person_scan_model: personScan?.model,
    physical_damage_detected: status === 'PHYSICAL_DAMAGE' || edge.physical_damage_detected,
    detections: [
      {
        label: predictedCondition === 'HEALTHY' ? 'healthy_rhizophora_canopy' : status.toLowerCase(),
        category: edge.detection_category,
        confidence: edge.confidence,
        bbox: [90, 75, 550, 410],
      },
      ...(personScan?.detections ?? []),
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
    sensor_snapshot: params.sensorSnapshot,
    ai_assessment: aiAssessment,
  };

  const aiAnalysis = {
    ...buildOfflineFallbackAssessment('local', capture),
    model: modelVersion,
    summary: edge.summary,
  };
  capture.ai_care_tips = aiAnalysis;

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
    plantCondition?: 'HEALTHY' | 'UNHEALTHY';
    mangroveStatus?: 'HEALTHY' | 'LEAF_DISCOLORATION' | 'LEAF_LOSS' | 'PHYSICAL_DAMAGE' | 'CANOPY_CHANGE';
    notes?: string;
    imageDataUrl?: string;
    personScan?: PersonScan;
    imageFingerprint?: string;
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
  let replacementMetrics: PixelColorMetrics | null = null;
  let personScan = params.personScan;
  if (params.imageDataUrl) {
    const trimmed = params.imageDataUrl.trim();
    const isDataUrl = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed);
    const isAssetImg = trimmed.startsWith('/src/assets/images/');
    if ((!isDataUrl && !isAssetImg) || trimmed.length > 2_800_000) {
      return { ok: false, error: 'Please select a valid PNG, JPEG, or WebP photo under 2 MB.' };
    }
    replacementMetrics = await extractImagePixelMetricsFromUrl(trimmed);
    personScan ??= await scanPeople(trimmed);
    if (!replacementMetrics && !isAssetImg) return { ok: false, error: 'The replacement photo could not be analyzed.' };
  }

  if (!activeAuthToken?.startsWith('local-static-')) {
    try {
      const res = await fetch(apiUrl(`/api/captures/${encodeURIComponent(captureId)}`), {
        method: 'PATCH',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ...params, personScan, pixelMetrics: replacementMetrics }),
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

  if (params.imageDataUrl && existingCapture) {
    const preview = await analyzePlantPhotoPreview({
      imageDataUrl: params.imageDataUrl,
      notes: params.notes,
      localOnly: true,
      pixelMetrics: replacementMetrics,
    });
    if (!preview.ok || !preview.predictedCondition || !preview.mangroveStatus) {
      return { ok: false, error: preview.error ?? 'The replacement photo could not be analyzed.' };
    }
    const assessment = preview.assessment ? { ...preview.assessment, capture_id: captureId } : undefined;
    const capture: VisionCapture = {
      ...existingCapture,
      image_url: params.imageDataUrl.trim(),
      plant_condition: preview.predictedCondition,
      mangrove_status: preview.mangroveStatus,
      discoloration_score: preview.discolorationScore,
      leaf_count: preview.leafCount,
      canopy_coverage_pct: preview.canopyCoveragePct,
      confidence: preview.confidence ?? existingCapture.confidence,
      model_version: preview.modelVersion,
      human_detected: Boolean(preview.humanDetected),
      person_scan_model: personScan?.model,
      physical_damage_detected: Boolean(preview.physicalDamageDetected),
      detections: personScan?.detections ?? [],
      verification_status: 'Unverified',
      verification_notes: params.notes?.trim() || undefined,
      upload_notes: params.notes?.trim() || undefined,
      ai_assessment: assessment,
      ai_care_tips: preview.aiAnalysis,
    };
    appendLocalStaticAuditLog({
      actor_role: activeStaticActor?.role ?? 'PERSONNEL',
      actor_name: activeStaticActor?.displayName ?? 'Field Ranger',
      actor_username: activeStaticActor?.username,
      action: 'EDIT_PLANT_PHOTO',
      target: captureId,
      details: `Replaced photo and saved a new ${capture.plant_condition} assessment.`,
    });
    return { ok: true, capture, aiAnalysis: preview.aiAnalysis, auditLogs: readLocalStaticAuditLogs() };
  }

  if (params.imageFingerprint && personScan && existingCapture) {
    return { ok: true, capture: applyPersonScan(existingCapture, personScan) };
  }

  if (!params.plantCondition && !params.mangroveStatus && existingCapture) {
    const notes = params.notes?.trim() || undefined;
    const capture = { ...existingCapture, upload_notes: notes, verification_notes: notes };
    appendLocalStaticAuditLog({
      actor_role: activeStaticActor?.role ?? 'PERSONNEL',
      actor_name: activeStaticActor?.displayName ?? 'Field Ranger',
      actor_username: activeStaticActor?.username,
      action: 'EDIT_PLANT_PHOTO',
      target: captureId,
      details: 'Updated photo observation notes.',
    });
    return { ok: true, capture, aiAnalysis: capture.ai_care_tips, auditLogs: readLocalStaticAuditLogs() };
  }

  const plantCondition = params.plantCondition ?? existingCapture?.plant_condition ?? 'HEALTHY';
  const isHealthy = plantCondition === 'HEALTHY';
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
    plant_condition: plantCondition,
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
        bbox: base.detections.find((box) => !isPersonBox(box))?.bbox ?? [70, 55, 570, 425],
      },
      ...base.detections.filter(isPersonBox),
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

export async function rescanSightingPeople(capture: VisionCapture) {
  const personScan = await scanPeople(capture.image_url);
  if (!personScan) return { ok: false, error: 'Person detection is unavailable for this photo. Check your connection and try again.' };
  const imageFingerprint = await sha256Hex(capture.image_url);
  return updatePlantCapture(capture.id, { personScan, imageFingerprint }, capture);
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

export function subscribeTelemetryStream(onEvent: (eventType: string) => void): () => void {
  if (!activeAuthToken || activeAuthToken.startsWith('local-static-')) return () => undefined;
  const controller = new AbortController();
  const headers = buildAuthHeaders({ Accept: 'text/event-stream' });
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function connect() {
    try {
      const response = await fetch(apiUrl('/api/events/stream'), { headers, signal: controller.signal });
      if (!response.ok || !response.body || !response.headers.get('Content-Type')?.includes('text/event-stream')) return;
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        for (let boundary = buffer.indexOf('\n\n'); boundary >= 0; boundary = buffer.indexOf('\n\n')) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const event = frame.split('\n').find((line) => line.startsWith('event: '));
          if (event) onEvent(event.slice(7));
        }
      }
    } catch {
      // Periodic reads continue while the streaming connection is down.
    } finally {
      if (!controller.signal.aborted) {
        onEvent('disconnected');
        retry = setTimeout(connect, 15_000);
      }
    }
  }

  void connect();
  return () => {
    controller.abort();
    clearTimeout(retry);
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
