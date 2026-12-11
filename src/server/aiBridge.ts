import crypto from 'node:crypto';
import type {
  ActiveTab,
  AiAnalysisResult,
  AiCapabilities,
  AiProviderStatus,
  AiProviderTarget,
  AlertThresholds,
  AuditLogEntry,
  AuthSessionInfo,
  AuthStatusInfo,
  CalibrationConfig,
  IncidentAlert,
  IngestionPayload,
  MangroveHealthStatus,
  RawSensorValues,
  RegisteredAccountSummary,
  SensorReading,
  StationDeviceStatus,
  UserRole,
  VerificationStatus,
  VisionCapture,
} from '../types/telemetry.ts';
import {
  applyCalibration,
  DEFAULT_CALIBRATION,
  DEFAULT_THRESHOLDS,
  evaluateSensorThresholds,
  evaluateVisionThreat,
  formatHealthStatusLabel,
  getCertaintyLabel,
  getPlainMetricStatus,
  getRecommendedAction,
  getSanctuaryHealthSummary,
  shouldDebounceAlert,
  validateIngestionPayload,
} from '../utils/telemetryLogic.ts';
import {
  createSeedAlerts,
  createSeedAuditLogs,
  createSeedDeviceStatus,
  createSeedSensorReadings,
  createSeedVisionCaptures,
  STATION_ID,
  VISION_IMAGE_PATHS,
} from '../services/seedData.ts';

export interface RegisteredUserRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  passwordHash: string;
  createdAt: string;
}

export interface ServerAuthState {
  users: RegisteredUserRecord[];
  adminPasscodeHash?: string;
  rangerPasscodeHash?: string;
  sessionSecret: string;
}

export interface ServerTelemetryStore {
  readings: SensorReading[];
  captures: VisionCapture[];
  alerts: IncidentAlert[];
  calibration: CalibrationConfig;
  thresholds: AlertThresholds;
  auditLogs: AuditLogEntry[];
  deviceStatus: StationDeviceStatus;
  seenReadingIds: Set<string>;
  auth: ServerAuthState;
  lastSyncedAt: string;
}

export function createInitialServerStore(
  anchorIso = new Date().toISOString(),
  env: Record<string, string | undefined> = process.env
): ServerTelemetryStore {
  const readings = createSeedSensorReadings(anchorIso);
  const envSecret = (env.RHIZOGUARD_SESSION_SECRET ?? '').trim();
  return {
    readings,
    captures: createSeedVisionCaptures(anchorIso),
    alerts: createSeedAlerts(anchorIso),
    calibration: { ...DEFAULT_CALIBRATION },
    thresholds: {
      ph: { ...DEFAULT_THRESHOLDS.ph },
      salinity_ppt: { ...DEFAULT_THRESHOLDS.salinity_ppt },
      water_temp_c: { ...DEFAULT_THRESHOLDS.water_temp_c },
      water_level_cm: { ...DEFAULT_THRESHOLDS.water_level_cm },
    },
    auditLogs: createSeedAuditLogs(anchorIso),
    deviceStatus: createSeedDeviceStatus(anchorIso),
    seenReadingIds: new Set(readings.map((r) => r.id)),
    auth: {
      users: [],
      sessionSecret: envSecret || crypto.randomBytes(32).toString('hex'),
    },
    lastSyncedAt: anchorIso,
  };
}

const PRIVATE_OR_LOCAL_HOST_RE =
  /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|169\.254\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/i;

export function validateExternalBaseUrl(rawUrl: string | undefined, fallbackUrl: string): string {
  const candidate = (rawUrl ?? '').trim();
  if (!candidate) return fallbackUrl;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return fallbackUrl;
    if (PRIVATE_OR_LOCAL_HOST_RE.test(parsed.hostname)) return fallbackUrl;
    return candidate.replace(/\/+$/, '');
  } catch {
    return fallbackUrl;
  }
}

export function verifyAgentBearerToken(
  authHeader: string | undefined,
  expectedToken: string | undefined
): boolean {
  const expected = (expectedToken ?? '').trim();
  if (!expected) return true;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice('Bearer '.length).trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyDeviceApiKey(
  providedKey: string | undefined,
  expectedKey: string | undefined
): boolean {
  const expected = (expectedKey ?? '').trim();
  if (!expected) return true;
  const provided = (providedKey ?? '').trim();
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function validateRolePermission(
  roleHeader: string | undefined,
  allowedRoles: UserRole[],
  defaultWhenUnset: UserRole = 'ADMIN'
): { allowed: boolean; role: UserRole } {
  if (roleHeader === undefined || roleHeader.trim() === '') {
    return {
      allowed: allowedRoles.includes(defaultWhenUnset),
      role: defaultWhenUnset,
    };
  }
  const normalized = roleHeader.trim().toUpperCase();
  const role: UserRole =
    normalized === 'ADMIN' || normalized === 'PERSONNEL' || normalized === 'VIEWER'
      ? normalized
      : 'VIEWER';
  return {
    allowed: allowedRoles.includes(role),
    role,
  };
}

export function appendAuditLog(
  store: ServerTelemetryStore,
  actorRole: UserRole,
  action: string,
  target: string,
  details: string,
  actorName?: string,
  actorUsername?: string
): AuditLogEntry {
  const entry: AuditLogEntry = {
    id: `aud-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    timestamp: new Date().toISOString(),
    actor_role: actorRole,
    actor_name: actorName,
    actor_username: actorUsername,
    action,
    target,
    details,
  };
  store.auditLogs = [entry, ...store.auditLogs.slice(0, 119)];
  return entry;
}

export function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPasscodeHash(passcode: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(passcode, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function verifyPasscodeAgainstEnvOrHash(
  passcode: string,
  envPasscode: string | undefined,
  storedHash: string | undefined
): boolean {
  const trimmedInput = passcode.trim();
  if (!trimmedInput) return false;
  const envSecret = (envPasscode ?? '').trim();
  if (envSecret.length > 0) {
    const a = Buffer.from(trimmedInput, 'utf8');
    const b = Buffer.from(envSecret, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  if (!storedHash) return false;
  return verifyPasscodeHash(trimmedInput, storedHash);
}

export function getAuthStatus(
  store: ServerTelemetryStore,
  env: Record<string, string | undefined>
): AuthStatusInfo {
  const adminViaEnv = Boolean((env.RHIZOGUARD_ADMIN_PASSCODE ?? '').trim());
  const rangerViaEnv = Boolean((env.RHIZOGUARD_RANGER_PASSCODE ?? '').trim());
  const viewerViaEnv = Boolean((env.RHIZOGUARD_VIEWER_PASSCODE ?? '').trim());
  const hasAdminAccount = store.auth.users.some((u) => u.role === 'ADMIN');
  const hasRangerAccount = store.auth.users.some((u) => u.role === 'PERSONNEL');
  return {
    adminConfigured: adminViaEnv || Boolean(store.auth.adminPasscodeHash) || hasAdminAccount,
    rangerConfigured: rangerViaEnv || Boolean(store.auth.rangerPasscodeHash) || hasRangerAccount,
    adminViaEnv,
    rangerViaEnv,
    viewerViaEnv,
    hasAdminAccount,
    accountCount: store.auth.users.length,
  };
}

function getDefaultLandingTabForRole(role: UserRole): ActiveTab {
  if (role === 'PERSONNEL') return 'alerts';
  return 'overview';
}

function getDefaultDisplayNameForRole(role: UserRole): string {
  if (role === 'ADMIN') return 'System Administrator';
  if (role === 'PERSONNEL') return 'Bantay Dagat / MENRO Ranger';
  return 'Sanctuary Guest Viewer';
}

export function issueSessionToken(
  role: UserRole,
  displayName: string,
  sessionSecret: string,
  ttlMs = 12 * 60 * 60 * 1000,
  username?: string
): AuthSessionInfo {
  const nowMs = Date.now();
  const issuedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  const landingTab = getDefaultLandingTabForRole(role);
  const claims = {
    sub: `${role.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`,
    role,
    displayName,
    username,
    landingTab,
    iat: nowMs,
    exp: nowMs + ttlMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', sessionSecret)
    .update(payloadB64)
    .digest('base64url');
  return {
    token: `${payloadB64}.${sigB64}`,
    role,
    displayName,
    username,
    landingTab,
    issuedAt,
    expiresAt,
  };
}

export function verifySessionToken(
  authHeader: string | undefined,
  sessionSecret: string
): {
  valid: boolean;
  role?: UserRole;
  displayName?: string;
  username?: string;
  landingTab?: ActiveTab;
  expiresAt?: string;
} {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { valid: false };
  }
  const rawToken = authHeader.slice('Bearer '.length).trim();
  const parts = rawToken.split('.');
  if (parts.length !== 2) return { valid: false };
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return { valid: false };

  const expectedSigB64 = crypto
    .createHmac('sha256', sessionSecret)
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSigB64, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false };
  }

  try {
    const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      role?: string;
      displayName?: string;
      username?: string;
      landingTab?: ActiveTab;
      exp?: number;
    };
    if (
      (claims.role !== 'ADMIN' && claims.role !== 'PERSONNEL' && claims.role !== 'VIEWER') ||
      typeof claims.exp !== 'number' ||
      Date.now() > claims.exp
    ) {
      return { valid: false };
    }
    return {
      valid: true,
      role: claims.role,
      displayName:
        typeof claims.displayName === 'string' && claims.displayName.trim()
          ? claims.displayName
          : getDefaultDisplayNameForRole(claims.role),
      username: typeof claims.username === 'string' ? claims.username : undefined,
      landingTab: claims.landingTab ?? getDefaultLandingTabForRole(claims.role),
      expiresAt: new Date(claims.exp).toISOString(),
    };
  } catch {
    return { valid: false };
  }
}

export function claimInitialPasscode(
  store: ServerTelemetryStore,
  rawBody: unknown,
  env: Record<string, string | undefined>
): { ok: boolean; status: number; error?: string; session?: AuthSessionInfo } {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, status: 400, error: 'Invalid setup request body.' };
  }
  const b = rawBody as Record<string, unknown>;
  const role = b.role === 'PERSONNEL' ? 'PERSONNEL' : 'ADMIN';
  const passcode = typeof b.passcode === 'string' ? b.passcode.trim() : '';
  const displayName =
    typeof b.displayName === 'string' && b.displayName.trim()
      ? b.displayName.trim().slice(0, 60)
      : getDefaultDisplayNameForRole(role);

  if (passcode.length < 6 || passcode.length > 128) {
    return {
      ok: false,
      status: 400,
      error: 'Passcode must be between 6 and 128 characters.',
    };
  }

  if (role === 'ADMIN') {
    if ((env.RHIZOGUARD_ADMIN_PASSCODE ?? '').trim() || store.auth.adminPasscodeHash) {
      return {
        ok: false,
        status: 409,
        error: 'Admin passcode is already configured. Sign in with your Admin passcode.',
      };
    }
    store.auth.adminPasscodeHash = hashPasscode(passcode);
    appendAuditLog(
      store,
      'ADMIN',
      'AUTH_SETUP_ADMIN',
      STATION_ID,
      `Claimed initial Admin workspace passcode (${displayName}).`
    );
  } else {
    if ((env.RHIZOGUARD_RANGER_PASSCODE ?? '').trim() || store.auth.rangerPasscodeHash) {
      return {
        ok: false,
        status: 409,
        error: 'Ranger passcode is already configured. Sign in with your Ranger passcode.',
      };
    }
    store.auth.rangerPasscodeHash = hashPasscode(passcode);
    appendAuditLog(
      store,
      'PERSONNEL',
      'AUTH_SETUP_RANGER',
      STATION_ID,
      `Claimed initial Ranger patrol passcode (${displayName}).`
    );
  }

  const session = issueSessionToken(role, displayName, store.auth.sessionSecret);
  return { ok: true, status: 200, session };
}

export function updateRangerPasscodeByAdmin(
  store: ServerTelemetryStore,
  rawBody: unknown,
  env: Record<string, string | undefined>
): { ok: boolean; status: number; error?: string } {
  if ((env.RHIZOGUARD_RANGER_PASSCODE ?? '').trim()) {
    return {
      ok: false,
      status: 409,
      error: 'RHIZOGUARD_RANGER_PASSCODE environment secret overrides in-app passcodes.',
    };
  }
  const b = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>;
  const passcode = typeof b.passcode === 'string' ? b.passcode.trim() : '';
  if (passcode.length < 6 || passcode.length > 128) {
    return { ok: false, status: 400, error: 'Ranger passcode must be 6–128 characters.' };
  }
  store.auth.rangerPasscodeHash = hashPasscode(passcode);
  appendAuditLog(
    store,
    'ADMIN',
    'AUTH_UPDATE_RANGER_PASSCODE',
    STATION_ID,
    'Updated Bantay Dagat / MENRO Ranger sign-in passcode.'
  );
  return { ok: true, status: 200 };
}

export function authenticateRoleLogin(
  store: ServerTelemetryStore,
  rawBody: unknown,
  env: Record<string, string | undefined>
): {
  ok: boolean;
  status: number;
  error?: string;
  setupRequired?: boolean;
  session?: AuthSessionInfo;
} {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, status: 400, error: 'Login body must be JSON.' };
  }
  const b = rawBody as Record<string, unknown>;
  const rawRole = typeof b.role === 'string' ? b.role.trim().toUpperCase() : '';
  if (rawRole !== 'ADMIN' && rawRole !== 'PERSONNEL' && rawRole !== 'VIEWER') {
    return { ok: false, status: 400, error: 'Role must be ADMIN, PERSONNEL, or VIEWER.' };
  }
  const role: UserRole = rawRole;
  const displayName =
    typeof b.displayName === 'string' && b.displayName.trim()
      ? b.displayName.trim().slice(0, 60)
      : getDefaultDisplayNameForRole(role);

  if (role === 'VIEWER') {
    const session = issueSessionToken('VIEWER', displayName, store.auth.sessionSecret);
    appendAuditLog(store, 'VIEWER', 'AUTH_LOGIN', STATION_ID, `Direct Viewer entry (${displayName}).`);
    return { ok: true, status: 200, session };
  }

  const passcode = typeof b.passcode === 'string' ? b.passcode : '';
  const authStatus = getAuthStatus(store, env);

  if (role === 'ADMIN') {
    if (!authStatus.adminConfigured) {
      return {
        ok: false,
        status: 403,
        setupRequired: true,
        error: 'Admin passcode not set yet. Complete first-run Admin setup first.',
      };
    }
    const valid = verifyPasscodeAgainstEnvOrHash(
      passcode,
      env.RHIZOGUARD_ADMIN_PASSCODE,
      store.auth.adminPasscodeHash
    );
    if (!valid) {
      return { ok: false, status: 401, error: 'Invalid Admin passcode.' };
    }
    const session = issueSessionToken('ADMIN', displayName, store.auth.sessionSecret);
    appendAuditLog(store, 'ADMIN', 'AUTH_LOGIN', STATION_ID, `Admin signed in (${displayName}).`);
    return { ok: true, status: 200, session };
  }

  // PERSONNEL (Ranger)
  if (!authStatus.rangerConfigured) {
    return {
      ok: false,
      status: 403,
      setupRequired: true,
      error: 'Ranger passcode not set yet. Complete first-run Ranger setup first.',
    };
  }
  const valid = verifyPasscodeAgainstEnvOrHash(
    passcode,
    env.RHIZOGUARD_RANGER_PASSCODE,
    store.auth.rangerPasscodeHash
  );
  if (!valid) {
    return { ok: false, status: 401, error: 'Invalid Ranger passcode.' };
  }
  const session = issueSessionToken('PERSONNEL', displayName, store.auth.sessionSecret);
  appendAuditLog(store, 'PERSONNEL', 'AUTH_LOGIN', STATION_ID, `Ranger signed in (${displayName}).`);
  return { ok: true, status: 200, session };
}

function normalizeUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function toSafeAccountSummary(record: RegisteredUserRecord): RegisteredAccountSummary {
  return {
    id: record.id,
    username: record.username,
    displayName: record.displayName,
    role: record.role,
    createdAt: record.createdAt,
  };
}

export function listRegisteredAccounts(store: ServerTelemetryStore): RegisteredAccountSummary[] {
  return store.auth.users.map(toSafeAccountSummary);
}

export function registerUserAccount(
  store: ServerTelemetryStore,
  rawBody: unknown,
  env: Record<string, string | undefined>,
  actorRole?: UserRole
): { ok: boolean; status: number; error?: string; account?: RegisteredAccountSummary } {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, status: 400, error: 'Registration payload must be JSON.' };
  }
  const b = rawBody as Record<string, unknown>;
  const displayName = typeof b.displayName === 'string' ? b.displayName.trim() : '';
  const username = normalizeUsername(b.username);
  const password = typeof b.password === 'string' ? b.password : '';
  const inviteCode = typeof b.inviteCode === 'string' ? b.inviteCode.trim() : '';
  const rawRole = typeof b.role === 'string' ? b.role.trim().toUpperCase() : 'PERSONNEL';
  if (rawRole === 'VIEWER') {
    return {
      ok: false,
      status: 400,
      error: 'Viewer accounts use the Viewer Log In tab directly (enter your name and viewer password).',
    };
  }
  const role: UserRole = rawRole === 'ADMIN' ? 'ADMIN' : 'PERSONNEL';

  if (displayName.length < 2 || displayName.length > 60) {
    return { ok: false, status: 400, error: 'Full name must be between 2 and 60 characters.' };
  }
  if (!/^[a-z0-9._@+-]{3,80}$/.test(username)) {
    return {
      ok: false,
      status: 400,
      error: 'Email or username must be 3–80 characters (letters, numbers, ., _, -, +, @).',
    };
  }
  if (password.length < 6 || password.length > 128) {
    return { ok: false, status: 400, error: 'Password must be between 6 and 128 characters.' };
  }
  if (store.auth.users.some((u) => u.username === username)) {
    return {
      ok: false,
      status: 409,
      error: 'An account with this email or username already exists. Log in instead.',
    };
  }

  // Privilege boundary check for ADMIN registration:
  // Once at least one Admin account is registered (or explicit Station Admin Code is set),
  // additional Admin self-registrations require either an existing Admin session or the Station Admin Code.
  const hasExistingAdminAccount = store.auth.users.some((u) => u.role === 'ADMIN');
  const hasStationAdminLock =
    hasExistingAdminAccount || Boolean(store.auth.adminPasscodeHash);

  if (role === 'ADMIN' && actorRole !== 'ADMIN' && hasStationAdminLock) {
    const validCode = verifyPasscodeAgainstEnvOrHash(
      inviteCode,
      env.RHIZOGUARD_ADMIN_PASSCODE,
      store.auth.adminPasscodeHash
    );
    if (!validCode) {
      return {
        ok: false,
        status: 403,
        error:
          'An Admin already exists. Enter the Station Admin Code or ask an Admin to add your account.',
      };
    }
  }

  const record: RegisteredUserRecord = {
    id: `usr-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
    username,
    displayName,
    role,
    passwordHash: hashPasscode(password),
    createdAt: new Date().toISOString(),
  };

  store.auth.users = [record, ...store.auth.users];
  appendAuditLog(
    store,
    actorRole ?? role,
    'AUTH_REGISTER',
    STATION_ID,
    `Created ${role === 'PERSONNEL' ? 'Ranger' : 'Admin'} account for ${displayName} (${username}).`,
    displayName,
    username
  );
  return { ok: true, status: 201, account: toSafeAccountSummary(record) };
}

export function authenticateAccountLogin(
  store: ServerTelemetryStore,
  rawBody: unknown
): { ok: boolean; status: number; error?: string; session?: AuthSessionInfo } {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, status: 400, error: 'Login body must be JSON.' };
  }
  const b = rawBody as Record<string, unknown>;
  const username = normalizeUsername(b.username);
  const password = typeof b.password === 'string' ? b.password : '';

  if (!username || !password) {
    return { ok: false, status: 400, error: 'Enter your email or username and password.' };
  }

  const user = store.auth.users.find((u) => u.username === username);
  if (!user || !verifyPasscodeHash(password, user.passwordHash)) {
    return {
      ok: false,
      status: 401,
      error:
        'Invalid email/username or password. If you have not registered on this host yet, click Create new account.',
    };
  }

  const session = issueSessionToken(
    user.role,
    user.displayName,
    store.auth.sessionSecret,
    12 * 60 * 60 * 1000,
    user.username
  );
  appendAuditLog(
    store,
    user.role,
    'AUTH_LOGIN',
    STATION_ID,
    `${user.role === 'PERSONNEL' ? 'Ranger' : user.role === 'ADMIN' ? 'Admin' : 'User'} logged in: ${user.displayName} (${user.username}).`,
    user.displayName,
    user.username
  );
  return { ok: true, status: 200, session };
}

export function authenticateViewerLogin(
  store: ServerTelemetryStore,
  rawBody: unknown,
  env: Record<string, string | undefined>
): { ok: boolean; status: number; error?: string; session?: AuthSessionInfo } {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, status: 400, error: 'Viewer login payload must be JSON.' };
  }
  const b = rawBody as Record<string, unknown>;
  const displayName = typeof b.displayName === 'string' ? b.displayName.trim() : '';
  const password = typeof b.password === 'string' ? b.password.trim() : '';

  if (displayName.length < 2 || displayName.length > 60) {
    return { ok: false, status: 400, error: 'Please enter your name (at least 2 characters).' };
  }
  if (!password) {
    return { ok: false, status: 400, error: 'Please enter the viewer password.' };
  }

  const expectedViewerPass = (env.RHIZOGUARD_VIEWER_PASSCODE ?? '').trim() || '12345';
  const a = Buffer.from(password, 'utf8');
  const bBuf = Buffer.from(expectedViewerPass, 'utf8');
  if (a.length !== bBuf.length || !crypto.timingSafeEqual(a, bBuf)) {
    return { ok: false, status: 401, error: 'Incorrect viewer password.' };
  }

  const session = issueSessionToken('VIEWER', displayName, store.auth.sessionSecret);
  appendAuditLog(
    store,
    'VIEWER',
    'AUTH_VIEWER_LOGIN',
    STATION_ID,
    `Viewer logged in: ${displayName}.`,
    displayName
  );
  return { ok: true, status: 200, session };
}

export function recordLogoutAudit(
  store: ServerTelemetryStore,
  authHeader: string | undefined
): { ok: boolean; logged: boolean; entry?: AuditLogEntry } {
  const verified = verifySessionToken(authHeader, store.auth.sessionSecret);
  if (!verified.valid || !verified.role) {
    return { ok: true, logged: false };
  }
  const roleLabel =
    verified.role === 'ADMIN'
      ? 'Admin'
      : verified.role === 'PERSONNEL'
        ? 'Ranger'
        : 'Viewer';
  const name = verified.displayName || getDefaultDisplayNameForRole(verified.role);
  const entry = appendAuditLog(
    store,
    verified.role,
    'AUTH_LOGOUT',
    STATION_ID,
    `${roleLabel} logged out: ${name}${verified.username ? ` (${verified.username})` : ''}.`,
    name,
    verified.username
  );
  return { ok: true, logged: true, entry };
}

export function updateAccountRoleByAdmin(
  store: ServerTelemetryStore,
  accountId: string,
  rawBody: unknown
): { ok: boolean; status: number; error?: string; account?: RegisteredAccountSummary } {
  const b = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>;
  const rawRole = typeof b.role === 'string' ? b.role.trim().toUpperCase() : '';
  if (rawRole !== 'ADMIN' && rawRole !== 'PERSONNEL' && rawRole !== 'VIEWER') {
    return { ok: false, status: 400, error: 'Role must be ADMIN, PERSONNEL, or VIEWER.' };
  }
  const target = store.auth.users.find((u) => u.id === accountId);
  if (!target) {
    return { ok: false, status: 404, error: 'Account not found.' };
  }
  if (target.role === 'ADMIN' && rawRole !== 'ADMIN') {
    const remainingAdmins = store.auth.users.filter((u) => u.role === 'ADMIN' && u.id !== target.id).length;
    if (remainingAdmins === 0) {
      return {
        ok: false,
        status: 409,
        error: 'At least one Admin account must remain active.',
      };
    }
  }
  target.role = rawRole;
  appendAuditLog(
    store,
    'ADMIN',
    'AUTH_UPDATE_ROLE',
    STATION_ID,
    `Updated ${target.displayName} (${target.username}) role to ${rawRole}.`
  );
  return { ok: true, status: 200, account: toSafeAccountSummary(target) };
}

export function getAiCapabilities(env: Record<string, string | undefined>): AiCapabilities {
  const openaiKey = (env.OPENAI_API_KEY ?? '').trim();
  const anthropicKey = (env.ANTHROPIC_API_KEY ?? '').trim();

  const gptAstraModel = (env.GPT_ASTRA_MODEL ?? '').trim() || 'gpt-astra';
  const claudeOpusModel = (env.CLAUDE_OPUS_MODEL ?? '').trim() || 'claude-opus-5-5';

  const providers: AiProviderStatus[] = [
    {
      id: 'gpt-astra',
      label: 'GPT Astra',
      vendor: 'OpenAI',
      model: gptAstraModel,
      configured: openaiKey.length > 0 && !openaiKey.startsWith('MY_'),
      endpointPath: '/api/ai/analyze',
    },
    {
      id: 'claude-opus-5.5',
      label: 'Claude Opus 5.5',
      vendor: 'Anthropic',
      model: claudeOpusModel,
      configured: anthropicKey.length > 0 && !anthropicKey.startsWith('MY_'),
      endpointPath: '/api/ai/analyze',
    },
  ];

  return {
    providers,
    agentEndpoints: {
      openapi: '/api/openapi.json',
      tools: '/api/ai/tools',
      mcp: '/api/ai/mcp',
      context: '/api/ai/context',
      analyze: '/api/ai/analyze',
      telemetryState: '/api/telemetry/state',
      telemetryIngest: '/api/telemetry/ingest',
    },
    agentAuthRequired: Boolean((env.RHIZOGUARD_AGENT_TOKEN ?? '').trim()),
  };
}

export function resolveEffectiveProvider(
  requested: AiProviderTarget | undefined,
  capabilities: AiCapabilities
): 'gpt-astra' | 'claude-opus-5.5' {
  if (requested === 'gpt-astra' || requested === 'claude-opus-5.5') {
    return requested;
  }
  const configured = capabilities.providers.find((p) => p.configured);
  return configured ? configured.id : 'gpt-astra';
}

export interface NormalizedAnalyzeInput {
  provider: AiProviderTarget;
  modelOverride?: string;
  captureId?: string;
  alertId?: string;
  question?: string;
}

export function validateAnalyzeInput(rawBody: unknown): {
  ok: boolean;
  data?: NormalizedAnalyzeInput;
  error?: string;
} {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: true, data: { provider: 'auto' } };
  }
  const body = rawBody as Record<string, unknown>;
  const providerRaw = typeof body.provider === 'string' ? body.provider.trim() : 'auto';
  const provider: AiProviderTarget =
    providerRaw === 'gpt-astra' || providerRaw === 'claude-opus-5.5' || providerRaw === 'auto'
      ? providerRaw
      : 'auto';

  let modelOverride: string | undefined;
  if (typeof body.model === 'string' && body.model.trim().length > 0) {
    const cleanModel = body.model.trim();
    if (!/^[a-zA-Z0-9._-]{1,64}$/.test(cleanModel)) {
      return { ok: false, error: 'Invalid model identifier format.' };
    }
    modelOverride = cleanModel;
  }

  const captureId =
    typeof body.captureId === 'string' && body.captureId.trim().length > 0
      ? body.captureId.trim().slice(0, 80)
      : undefined;

  const alertId =
    typeof body.alertId === 'string' && body.alertId.trim().length > 0
      ? body.alertId.trim().slice(0, 80)
      : undefined;

  const question =
    typeof body.question === 'string' && body.question.trim().length > 0
      ? body.question.trim().slice(0, 500)
      : undefined;

  return {
    ok: true,
    data: {
      provider,
      modelOverride,
      captureId,
      alertId,
      question,
    },
  };
}

export function buildAgentContextPayload(store: ServerTelemetryStore) {
  const latest = store.readings[store.readings.length - 1];
  const latestCapture = store.captures[0];
  const activeAlerts = store.alerts.filter((a) => !a.acknowledged);
  const deviceOnline = store.deviceStatus.status === 'ONLINE';
  const summary = getSanctuaryHealthSummary(
    latest,
    latestCapture,
    store.alerts,
    store.thresholds,
    deviceOnline
  );

  return {
    site_name: 'Tawsan Mangrove Forest Ecopark',
    station_id: latest?.station_id ?? STATION_ID,
    species: 'Rhizophora apiculata',
    generated_at: new Date().toISOString(),
    device_status: store.deviceStatus,
    site_health_summary: summary,
    latest_hydrology: latest
      ? {
          timestamp: latest.timestamp,
          connection_type: latest.connection_type,
          power: latest.power,
          calibrated: latest.calibrated,
          raw: latest.raw,
          status_labels: {
            ph: getPlainMetricStatus('ph', latest.calibrated.ph, store.thresholds),
            salinity_ppt: getPlainMetricStatus(
              'salinity_ppt',
              latest.calibrated.salinity_ppt,
              store.thresholds
            ),
            water_temp_c: getPlainMetricStatus(
              'water_temp_c',
              latest.calibrated.water_temp_c,
              store.thresholds
            ),
            water_level_cm: getPlainMetricStatus(
              'water_level_cm',
              latest.calibrated.water_level_cm,
              store.thresholds
            ),
          },
        }
      : null,
    thresholds: store.thresholds,
    calibration: store.calibration,
    recent_captures: store.captures.slice(0, 5).map((cap) => ({
      id: cap.id,
      timestamp: cap.timestamp,
      status: cap.mangrove_status,
      friendly_status: formatHealthStatusLabel(cap.mangrove_status),
      confidence: cap.confidence,
      certainty: getCertaintyLabel(cap.confidence),
      human_detected: cap.human_detected,
      physical_damage_detected: cap.physical_damage_detected,
      detections: cap.detections,
      verification_status: cap.verification_status,
      recommended_action: getRecommendedAction(cap.mangrove_status),
      sensor_snapshot: cap.sensor_snapshot,
    })),
    active_alerts: activeAlerts.slice(0, 8),
    total_alerts: store.alerts.length,
  };
}

export function buildStructuredDiagnosticPrompt(
  store: ServerTelemetryStore,
  input: NormalizedAnalyzeInput
): string {
  const ctx = buildAgentContextPayload(store);
  const targetCapture = input.captureId
    ? store.captures.find((c) => c.id === input.captureId)
    : store.captures[0];
  const targetAlert = input.alertId
    ? store.alerts.find((a) => a.id === input.alertId)
    : store.alerts.find((a) => !a.acknowledged);

  return [
    'You are an estuarine mangrove conservation and edge-telemetry specialist assisting Bantay Dagat rangers and LGU MENRO staff monitoring Rhizophora apiculata at Tawsan Mangrove Forest Ecopark.',
    'STRICT DOMAIN RULES:',
    '- Describe AI vision outputs strictly as "visual indicator" or "visible indicators" — NEVER claim a biological or disease "diagnosis".',
    '- Human presence is logged strictly as a low-severity observation for ranger review, never an automatic threat or identity claim.',
    'Analyze the live ESP32 water telemetry and Raspberry Pi 5 AI vision sighting below and reply ONLY with valid JSON matching this exact schema:',
    '{',
    '  "summary": "1-2 plain-English sentences for field caretakers",',
    '  "visual_indicator_summary": "assessment of visible leaf/canopy/root indicators alongside water conditions (no disease diagnosis)",',
    '  "hydrology_correlation": "how pH, brackish salinity (ppt), temperature, and tide depth affect this observation",',
    '  "urgency_level": "normal" | "attention" | "urgent",',
    '  "recommended_actions": ["action 1", "action 2", "action 3"],',
    '  "lgu_dispatch_note": "concise message ready for MENRO / Bantay Dagat radio or SMS"',
    '}',
    '',
    input.question ? `Operator question: ${input.question}` : '',
    `Site context JSON: ${JSON.stringify({
      station_id: ctx.station_id,
      latest_hydrology: ctx.latest_hydrology,
      thresholds: ctx.thresholds,
      focus_capture: targetCapture
        ? {
            id: targetCapture.id,
            timestamp: targetCapture.timestamp,
            status: targetCapture.mangrove_status,
            model_version: targetCapture.model_version ?? 'rhizoguard-vis-v1.0-mock',
            confidence: targetCapture.confidence,
            detections: targetCapture.detections,
            verification_status: targetCapture.verification_status,
            sensor_snapshot: targetCapture.sensor_snapshot,
          }
        : null,
      focus_alert: targetAlert ?? null,
    })}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function parseStructuredAiJson(rawText: string): Partial<{
  summary: string;
  visual_indicator_summary: string;
  hydrology_correlation: string;
  urgency_level: 'normal' | 'attention' | 'urgent';
  recommended_actions: string[];
  lgu_dispatch_note: string;
}> | null {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate) as Record<string, unknown>;
    const urgency =
      parsed.urgency_level === 'urgent' ||
      parsed.urgency_level === 'attention' ||
      parsed.urgency_level === 'normal'
        ? parsed.urgency_level
        : 'attention';
    const indicatorText =
      typeof parsed.visual_indicator_summary === 'string'
        ? parsed.visual_indicator_summary
        : typeof parsed.ecological_diagnosis === 'string'
          ? parsed.ecological_diagnosis
          : undefined;
    return {
      summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
      visual_indicator_summary: indicatorText,
      hydrology_correlation:
        typeof parsed.hydrology_correlation === 'string' ? parsed.hydrology_correlation : undefined,
      urgency_level: urgency,
      recommended_actions: Array.isArray(parsed.recommended_actions)
        ? parsed.recommended_actions.filter((x): x is string => typeof x === 'string').slice(0, 6)
        : undefined,
      lgu_dispatch_note:
        typeof parsed.lgu_dispatch_note === 'string' ? parsed.lgu_dispatch_note : undefined,
    };
  } catch {
    return null;
  }
}

export function buildDeterministicSynthesis(
  store: ServerTelemetryStore,
  input: NormalizedAnalyzeInput,
  provider: 'gpt-astra' | 'claude-opus-5.5',
  model: string,
  integrationStatus: AiAnalysisResult['integration_status'],
  statusNote?: string
): AiAnalysisResult {
  const latest = store.readings[store.readings.length - 1];
  const targetCapture = input.captureId
    ? store.captures.find((c) => c.id === input.captureId)
    : store.captures[0];
  const targetAlert = input.alertId
    ? store.alerts.find((a) => a.id === input.alertId)
    : store.alerts.find((a) => !a.acknowledged);

  const phVal = (targetCapture?.sensor_snapshot.ph ?? latest?.calibrated.ph ?? 7.4).toFixed(2);
  const salVal = (
    targetCapture?.sensor_snapshot.salinity_ppt ??
    latest?.calibrated.salinity_ppt ??
    23.0
  ).toFixed(1);
  const tempVal = (
    targetCapture?.sensor_snapshot.water_temp_c ??
    latest?.calibrated.water_temp_c ??
    28.0
  ).toFixed(1);
  const tideVal = (
    targetCapture?.sensor_snapshot.water_level_cm ??
    latest?.calibrated.water_level_cm ??
    70.0
  ).toFixed(1);

  const isCritical = Boolean(
    targetCapture?.physical_damage_detected || targetAlert?.severity === 'critical'
  );
  const isAttention =
    !isCritical &&
    Boolean(
      (targetCapture && targetCapture.mangrove_status !== 'HEALTHY') || targetAlert
    );

  const urgencyLevel: AiAnalysisResult['urgency_level'] = isCritical
    ? 'urgent'
    : isAttention
      ? 'attention'
      : 'normal';

  const statusText = targetCapture
    ? formatHealthStatusLabel(targetCapture.mangrove_status)
    : 'Healthy Mangroves';

  const summary = isCritical
    ? `Urgent sanctuary check advised: ${statusText} flagged (${targetCapture ? getCertaintyLabel(targetCapture.confidence) : 'active alert'}) while estuary water reads pH ${phVal} and ${salVal} ppt salinity.`
    : isAttention
      ? `${statusText} visual indicator observed at ${STATION_ID}; brackish water conditions remain balanced (pH ${phVal}, ${salVal} ppt), pointing to localized foliage stress or human observation requiring ranger review.`
      : `Rhizophora apiculata sanctuary is healthy: canopy visual indicators are normal and water quality sits cleanly in the brackish safe zone (pH ${phVal}, ${salVal} ppt).`;

  const visualIndicatorSummary = targetCapture
    ? `Raspberry Pi 5 edge vision (${targetCapture.model_version ?? 'rhizoguard-vis-v1.0-mock'}) recorded visual indicator "${statusText}" across ${targetCapture.detections.length} highlighted region(s) (${Math.round(targetCapture.confidence * 100)}% confidence, current LGU status: ${targetCapture.verification_status}).`
    : 'No camera sighting selected; assessment reflects latest ESP32 coastal sensor array.';

  const hydrologyCorrelation = `At capture time, water pH measured ${phVal} (healthy ${store.thresholds.ph.min}–${store.thresholds.ph.max}), brackish salinity ${salVal} ppt (optimal ${store.thresholds.salinity_ppt.min}–${store.thresholds.salinity_ppt.max} ppt for Rhizophora apiculata), temperature ${tempVal} °C, and tide depth ${tideVal} cm.`;

  const recommendedActions = targetCapture
    ? [
        getRecommendedAction(targetCapture.mangrove_status),
        `Verify pH (${phVal}) and salinity (${salVal} ppt) probes remain submerged and clear of biofouling during patrol.`,
        'Record ranger ground-truth verification in Camera & Sightings to update LGU evaluation metrics.',
      ]
    : [
        'Continue routine scheduled camera and water telemetry checks.',
        'Inspect solar panel and JSN-SR04T ultrasonic mount during low tide.',
      ];

  const lguDispatchNote = `[RhizoGuard ${STATION_ID}] ${urgencyLevel.toUpperCase()}: ${statusText} | pH ${phVal} | Sal ${salVal} ppt | Temp ${tempVal}°C | Tide ${tideVal}cm`;

  return {
    ok: true,
    mode: 'preview_synthesis',
    provider,
    model,
    latency_ms: 14,
    integration_status: integrationStatus,
    status_note: statusNote,
    summary,
    visual_indicator_summary: visualIndicatorSummary,
    hydrology_correlation: hydrologyCorrelation,
    urgency_level: urgencyLevel,
    recommended_actions: recommendedActions,
    lgu_dispatch_note: lguDispatchNote,
    generated_at: new Date().toISOString(),
  };
}

export async function dispatchProviderInference(
  store: ServerTelemetryStore,
  input: NormalizedAnalyzeInput,
  env: Record<string, string | undefined>
): Promise<AiAnalysisResult> {
  const capabilities = getAiCapabilities(env);
  const provider = resolveEffectiveProvider(input.provider, capabilities);
  const providerMeta = capabilities.providers.find((p) => p.id === provider)!;
  const model = input.modelOverride || providerMeta.model;

  if (!providerMeta.configured) {
    const envKeyName = provider === 'gpt-astra' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY';
    return buildDeterministicSynthesis(
      store,
      input,
      provider,
      model,
      'server_key_required',
      `Built-in sanctuary synthesis active (no AI subscription needed yet). Add ${envKeyName} in Secrets whenever you are ready for live ${providerMeta.label} (${model}) inference.`
    );
  }

  const prompt = buildStructuredDiagnosticPrompt(store, input);
  const startedAt = Date.now();

  try {
    if (provider === 'gpt-astra') {
      const baseUrl = validateExternalBaseUrl(env.OPENAI_BASE_URL, 'https://api.openai.com/v1');
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are an estuarine mangrove conservation specialist. Return only valid JSON.',
            },
            { role: 'user', content: prompt },
          ],
        }),
      });

      const latencyMs = Math.max(1, Date.now() - startedAt);
      if (!res.ok) {
        return buildDeterministicSynthesis(
          store,
          input,
          provider,
          model,
          'upstream_error',
          `OpenAI endpoint returned HTTP ${res.status}; showing deterministic telemetry synthesis.`
        );
      }

      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const rawText = json.choices?.[0]?.message?.content ?? '';
      const parsed = parseStructuredAiJson(rawText);
      const fallback = buildDeterministicSynthesis(store, input, provider, model, 'connected');
      return {
        ...fallback,
        mode: 'live_ai',
        latency_ms: latencyMs,
        integration_status: 'connected',
        summary: parsed?.summary || rawText.slice(0, 280) || fallback.summary,
        visual_indicator_summary:
          parsed?.visual_indicator_summary || fallback.visual_indicator_summary,
        hydrology_correlation: parsed?.hydrology_correlation || fallback.hydrology_correlation,
        urgency_level: parsed?.urgency_level || fallback.urgency_level,
        recommended_actions:
          parsed?.recommended_actions && parsed.recommended_actions.length > 0
            ? parsed.recommended_actions
            : fallback.recommended_actions,
        lgu_dispatch_note: parsed?.lgu_dispatch_note || fallback.lgu_dispatch_note,
      };
    }

    // Claude Opus 5.5 (Anthropic Messages API)
    const baseUrl = validateExternalBaseUrl(
      env.ANTHROPIC_BASE_URL,
      'https://api.anthropic.com/v1'
    );
    const res = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY ?? '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 900,
        temperature: 0.2,
        system:
          'You are an estuarine mangrove conservation specialist. Return only valid JSON. Never claim disease diagnosis; use visual indicator terminology.',
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (!res.ok) {
      return buildDeterministicSynthesis(
        store,
        input,
        provider,
        model,
        'upstream_error',
        `Anthropic endpoint returned HTTP ${res.status}; showing deterministic telemetry synthesis.`
      );
    }

    const json = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const rawText =
      json.content?.find((c) => c.type === 'text' && typeof c.text === 'string')?.text ?? '';
    const parsed = parseStructuredAiJson(rawText);
    const fallback = buildDeterministicSynthesis(store, input, provider, model, 'connected');
    return {
      ...fallback,
      mode: 'live_ai',
      latency_ms: latencyMs,
      integration_status: 'connected',
      summary: parsed?.summary || rawText.slice(0, 280) || fallback.summary,
      visual_indicator_summary:
        parsed?.visual_indicator_summary || fallback.visual_indicator_summary,
      hydrology_correlation: parsed?.hydrology_correlation || fallback.hydrology_correlation,
      urgency_level: parsed?.urgency_level || fallback.urgency_level,
      recommended_actions:
        parsed?.recommended_actions && parsed.recommended_actions.length > 0
          ? parsed.recommended_actions
          : fallback.recommended_actions,
      lgu_dispatch_note: parsed?.lgu_dispatch_note || fallback.lgu_dispatch_note,
    };
  } catch (err) {
    return buildDeterministicSynthesis(
      store,
      input,
      provider,
      model,
      'upstream_error',
      err instanceof Error ? err.message : 'Unable to reach AI provider endpoint.'
    );
  }
}

export interface AgentToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const RHIZOGUARD_AGENT_TOOLS: AgentToolDefinition[] = [
  {
    name: 'get_sanctuary_status',
    description:
      'Retrieve current Rhizophora apiculata mangrove sanctuary health, calibrated ESP32 water quality (pH, salinity ppt, EC, water temp, tide depth), thresholds, and active alert count.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_vision_sightings',
    description:
      'List recent Raspberry Pi 5 camera detections including canopy health, leaf discoloration, human presence, and physical damage.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum sightings to return (1-20).' },
      },
    },
  },
  {
    name: 'list_incident_alerts',
    description:
      'List incident alerts triggered by water threshold violations or AI vision detections.',
    inputSchema: {
      type: 'object',
      properties: {
        only_unacknowledged: {
          type: 'boolean',
          description: 'When true, return only alerts waiting for ranger check.',
        },
      },
    },
  },
  {
    name: 'verify_vision_sighting',
    description:
      'Record LGU ground-truth verification status for a camera sighting (Confirmed Threat, False Positive, Resolved, or Unverified).',
    inputSchema: {
      type: 'object',
      properties: {
        capture_id: { type: 'string', description: 'Vision capture ID (e.g., cap-106).' },
        verification_status: {
          type: 'string',
          enum: ['Unverified', 'Confirmed Threat', 'False Positive', 'Resolved'],
        },
        notes: { type: 'string', description: 'Optional LGU field notes.' },
      },
      required: ['capture_id', 'verification_status'],
    },
  },
  {
    name: 'acknowledge_incident_alert',
    description: 'Mark an active incident alert as checked/acknowledged by an operator or agent.',
    inputSchema: {
      type: 'object',
      properties: {
        alert_id: { type: 'string', description: 'Alert ID to acknowledge.' },
      },
      required: ['alert_id'],
    },
  },
  {
    name: 'ingest_telemetry_packet',
    description:
      'Ingest a new ESP32 sensor reading (and optional Raspberry Pi 5 vision event) into RhizoGuard.',
    inputSchema: {
      type: 'object',
      properties: {
        station_id: { type: 'string' },
        ph: { type: 'number' },
        ec_ms_cm: { type: 'number' },
        salinity_ppt: { type: 'number' },
        water_temp_c: { type: 'number' },
        water_level_cm: { type: 'number' },
      },
      required: ['ph', 'salinity_ppt', 'water_temp_c', 'water_level_cm'],
    },
  },
];

export function buildOpenAiToolsSchema() {
  return RHIZOGUARD_AGENT_TOOLS.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
}

export function buildAnthropicToolsSchema() {
  return RHIZOGUARD_AGENT_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  }));
}

export function buildOpenApiSpec(serverOrigin: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'RhizoGuard Mangrove Telemetry & AI Bridge API',
      version: '1.0.0',
      description:
        'OpenAPI specification enabling GPT Astra Actions, Claude Opus 5.5 Tools/MCP, and hardware nodes to inspect mangrove health, hydrology telemetry, and LGU alerts.',
    },
    servers: [{ url: serverOrigin }],
    paths: {
      '/api/ai/context': {
        get: {
          operationId: 'getSanctuaryContext',
          summary: 'Get unified mangrove sanctuary telemetry & vision snapshot',
          responses: { '200': { description: 'Structured site telemetry context' } },
        },
      },
      '/api/ai/analyze': {
        post: {
          operationId: 'analyzeMangroveSite',
          summary: 'Run GPT Astra or Claude Opus 5.5 hydrology correlation & visual indicator review',
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    provider: {
                      type: 'string',
                      enum: ['auto', 'gpt-astra', 'claude-opus-5.5'],
                    },
                    captureId: { type: 'string' },
                    alertId: { type: 'string' },
                    question: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Structured ecological analysis JSON' } },
        },
      },
      '/api/telemetry/ingest': {
        post: {
          operationId: 'ingestTelemetryPacket',
          summary: 'Ingest ESP32 hydrology & RPi5 AI vision JSON payload',
          responses: { '200': { description: 'Calibrated reading and generated alerts' } },
        },
      },
      '/api/telemetry/captures/{captureId}/verify': {
        post: {
          operationId: 'verifyVisionCapture',
          summary: 'Update LGU verification status for a camera sighting',
          parameters: [
            { name: 'captureId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Updated vision capture record' } },
        },
      },
      '/api/telemetry/alerts/{alertId}/acknowledge': {
        post: {
          operationId: 'acknowledgeIncidentAlert',
          summary: 'Acknowledge an active incident alert',
          parameters: [
            { name: 'alertId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'Updated alert record' } },
        },
      },
    },
  };
}

export function ingestServerPacket(
  store: ServerTelemetryStore,
  rawPayload: unknown
): { ok: boolean; error?: string; reading?: SensorReading; capture?: VisionCapture; newAlerts?: IncidentAlert[] } {
  const validation = validateIngestionPayload(rawPayload);
  if (!validation.valid || !validation.payload) {
    return { ok: false, error: validation.error ?? 'Invalid ingestion payload.' };
  }
  const payload = validation.payload;
  const calibrated = applyCalibration(payload.esp32_sensors, store.calibration);
  const readingId = `srv-rd-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const reading: SensorReading = {
    id: readingId,
    station_id: payload.station_id,
    timestamp: payload.timestamp,
    connection_type: payload.connection_type,
    power: payload.power,
    raw: payload.esp32_sensors,
    calibrated,
    calibration_applied: { ...store.calibration },
  };
  store.seenReadingIds.add(readingId);
  store.readings = [...store.readings.slice(-95), reading];

  store.deviceStatus = {
    ...store.deviceStatus,
    device_id: payload.station_id,
    status: 'ONLINE',
    last_heartbeat_at: payload.timestamp,
  };

  const newAlerts: IncidentAlert[] = [];
  const violations = evaluateSensorThresholds(calibrated, store.thresholds);
  for (const v of violations) {
    if (
      shouldDebounceAlert(
        [...newAlerts, ...store.alerts],
        { metric_key: v.metric_key, source: 'ESP32_HYDROLOGY', title: v.title },
        payload.timestamp,
        10
      )
    ) {
      continue;
    }
    newAlerts.push({
      id: `srv-alt-${Date.now()}-${v.metric_key}`,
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
    });
  }

  let capture: VisionCapture | undefined;
  if (payload.rpi5_vision) {
    const v = payload.rpi5_vision;
    const fallbackImg =
      v.mangrove_status === 'HUMAN_PRESENCE'
        ? VISION_IMAGE_PATHS.HUMAN_PRESENCE
        : v.mangrove_status === 'PHYSICAL_DAMAGE'
          ? VISION_IMAGE_PATHS.PHYSICAL_DAMAGE
          : v.mangrove_status === 'LEAF_DISCOLORATION'
            ? VISION_IMAGE_PATHS.LEAF_DISCOLORATION
            : v.mangrove_status === 'LEAF_LOSS' || v.mangrove_status === 'CANOPY_CHANGE'
              ? VISION_IMAGE_PATHS.LEAF_LOSS
              : VISION_IMAGE_PATHS.HEALTHY;

    capture = {
      id: `srv-cap-${Date.now()}`,
      station_id: payload.station_id,
      timestamp: payload.timestamp,
      event_type: v.event_type,
      mangrove_status: v.mangrove_status,
      confidence: v.confidence,
      model_version: 'rhizoguard-vis-v1.0-mock',
      human_detected: v.human_detected,
      physical_damage_detected: v.physical_damage_detected,
      detections: v.detections,
      image_url: v.image_url && v.image_url.trim() ? v.image_url : fallbackImg,
      verification_status: 'Unverified',
      sensor_snapshot: calibrated,
    };
    store.captures = [capture, ...store.captures.slice(0, 59)];

    const threatEval = evaluateVisionThreat(v);
    if (
      threatEval.shouldAlert &&
      !shouldDebounceAlert(
        [...newAlerts, ...store.alerts],
        { source: 'RPI5_VISION', title: threatEval.title },
        payload.timestamp,
        10
      )
    ) {
      newAlerts.push({
        id: `srv-alt-${Date.now()}-vision`,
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
      });
    }
  }

  if (newAlerts.length > 0) {
    store.alerts = [...newAlerts, ...store.alerts.slice(0, 99)];
  }
  store.lastSyncedAt = new Date().toISOString();

  return { ok: true, reading, capture, newAlerts };
}

/**
 * Phase 2 Raspberry Pi 5 Gateway Batch Readings Ingestion (idempotent by reading id)
 */
export function ingestBatchReadings(
  store: ServerTelemetryStore,
  rawBody: unknown
): {
  ok: boolean;
  error?: string;
  ingestedCount: number;
  deduplicatedCount: number;
  flaggedFaults: number;
  readings: SensorReading[];
  newAlerts: IncidentAlert[];
} {
  if (!rawBody || typeof rawBody !== 'object') {
    return {
      ok: false,
      error: 'Body must be a JSON object.',
      ingestedCount: 0,
      deduplicatedCount: 0,
      flaggedFaults: 0,
      readings: [],
      newAlerts: [],
    };
  }
  const obj = rawBody as Record<string, unknown>;
  const stationId =
    typeof obj.station_id === 'string' && obj.station_id.trim()
      ? obj.station_id.trim()
      : STATION_ID;
  const items = Array.isArray(obj.readings) ? obj.readings : [obj];
  if (items.length === 0) {
    return {
      ok: false,
      error: 'No readings provided in batch.',
      ingestedCount: 0,
      deduplicatedCount: 0,
      flaggedFaults: 0,
      readings: [],
      newAlerts: [],
    };
  }

  const ingested: SensorReading[] = [];
  const newAlerts: IncidentAlert[] = [];
  let deduplicatedCount = 0;
  let flaggedFaults = 0;

  for (const item of items.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id =
      typeof row.id === 'string' && row.id.trim()
        ? row.id.trim()
        : `gw-rd-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    if (store.seenReadingIds.has(id)) {
      deduplicatedCount += 1;
      continue;
    }

    const timestamp =
      typeof row.timestamp === 'string' && !Number.isNaN(Date.parse(row.timestamp))
        ? row.timestamp
        : new Date().toISOString();
    const sensors = (row.esp32_sensors && typeof row.esp32_sensors === 'object'
      ? row.esp32_sensors
      : row) as Record<string, unknown>;

    const raw: RawSensorValues = {
      ph: Number(sensors.ph),
      ec_ms_cm: Number(sensors.ec_ms_cm ?? 38.4),
      salinity_ppt: Number(sensors.salinity_ppt),
      water_temp_c: Number(sensors.water_temp_c),
      water_level_cm: Number(sensors.water_level_cm),
    };

    if (
      !Number.isFinite(raw.ph) ||
      !Number.isFinite(raw.salinity_ppt) ||
      !Number.isFinite(raw.water_temp_c) ||
      !Number.isFinite(raw.water_level_cm)
    ) {
      flaggedFaults += 1;
      continue;
    }

    // Detect physically implausible probe values (open-circuit / sensor fault)
    const isSensorFault =
      raw.ph < 0 ||
      raw.ph > 14 ||
      raw.salinity_ppt < 0 ||
      raw.salinity_ppt > 70 ||
      raw.water_temp_c < -5 ||
      raw.water_temp_c > 60 ||
      raw.water_level_cm < 0 ||
      raw.water_level_cm > 500;

    if (isSensorFault) {
      flaggedFaults += 1;
      store.seenReadingIds.add(id);
      if (
        !shouldDebounceAlert(
          [...newAlerts, ...store.alerts],
          { source: 'ESP32_HYDROLOGY', title: 'Sensor Probe Fault Detected' },
          timestamp,
          10
        )
      ) {
        newAlerts.push({
          id: `gw-fault-${Date.now()}-${flaggedFaults}`,
          station_id: stationId,
          timestamp,
          source: 'ESP32_HYDROLOGY',
          severity: 'warning',
          title: 'Sensor Probe Fault Detected',
          description: `Gateway buffered reading ${id} contained out-of-physics value (pH ${raw.ph}, sal ${raw.salinity_ppt}, temp ${raw.water_temp_c}) and was quarantined.`,
          acknowledged: false,
          verification_status: 'Unverified',
          notifications: [],
        });
      }
      continue;
    }

    const calibrated = applyCalibration(raw, store.calibration);
    const reading: SensorReading = {
      id,
      station_id: stationId,
      timestamp,
      connection_type: row.connection_type === 'WIFI' ? 'WIFI' : '4G_LTE_SIM7600',
      power: {
        battery_voltage: Number((row.power as Record<string, unknown> | undefined)?.battery_voltage ?? 12.6),
        battery_percent: Number((row.power as Record<string, unknown> | undefined)?.battery_percent ?? 88),
        solar_charging: Boolean((row.power as Record<string, unknown> | undefined)?.solar_charging ?? true),
      },
      raw,
      calibrated,
      calibration_applied: { ...store.calibration },
    };

    store.seenReadingIds.add(id);
    store.readings = [...store.readings.slice(-95), reading];
    ingested.push(reading);

    for (const v of evaluateSensorThresholds(calibrated, store.thresholds)) {
      if (
        shouldDebounceAlert(
          [...newAlerts, ...store.alerts],
          { metric_key: v.metric_key, source: 'ESP32_HYDROLOGY', title: v.title },
          timestamp,
          10
        )
      ) {
        continue;
      }
      newAlerts.push({
        id: `gw-alt-${Date.now()}-${v.metric_key}`,
        station_id: stationId,
        timestamp,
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
      });
    }
  }

  if (newAlerts.length > 0) {
    store.alerts = [...newAlerts, ...store.alerts.slice(0, 99)];
  }
  store.deviceStatus = {
    ...store.deviceStatus,
    device_id: stationId,
    status: 'ONLINE',
    last_heartbeat_at: new Date().toISOString(),
  };
  store.lastSyncedAt = new Date().toISOString();

  return {
    ok: true,
    ingestedCount: ingested.length,
    deduplicatedCount,
    flaggedFaults,
    readings: ingested,
    newAlerts,
  };
}

export function registerCaptureStub(
  store: ServerTelemetryStore,
  rawBody: unknown
): { ok: boolean; error?: string; capture?: VisionCapture } {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, error: 'Invalid capture payload.' };
  }
  const b = rawBody as Record<string, unknown>;
  const status = (typeof b.mangrove_status === 'string'
    ? b.mangrove_status
    : 'HEALTHY') as MangroveHealthStatus;
  const latestReading = store.readings[store.readings.length - 1];
  const capture: VisionCapture = {
    id: typeof b.id === 'string' && b.id.trim() ? b.id.trim() : `gw-cap-${Date.now()}`,
    station_id: typeof b.station_id === 'string' && b.station_id ? b.station_id : STATION_ID,
    timestamp:
      typeof b.timestamp === 'string' && !Number.isNaN(Date.parse(b.timestamp))
        ? b.timestamp
        : new Date().toISOString(),
    event_type: typeof b.event_type === 'string' ? b.event_type : 'SCHEDULED_HEALTH_CHECK',
    mangrove_status: status,
    confidence: Number(b.confidence ?? 0.9),
    model_version:
      typeof b.model_version === 'string' ? b.model_version : 'rhizoguard-vis-v1.0-mock',
    human_detected: Boolean(b.human_detected),
    physical_damage_detected: Boolean(b.physical_damage_detected),
    detections: Array.isArray(b.detections) ? b.detections : [],
    image_url:
      typeof b.image_url === 'string' && b.image_url.trim()
        ? b.image_url
        : VISION_IMAGE_PATHS.HEALTHY,
    verification_status: 'Unverified',
    sensor_snapshot: latestReading?.calibrated ?? {
      ph: 7.4,
      ec_ms_cm: 38.4,
      salinity_ppt: 24.5,
      water_temp_c: 28.0,
      water_level_cm: 70.0,
    },
  };
  store.captures = [capture, ...store.captures.filter((c) => c.id !== capture.id).slice(0, 59)];
  store.lastSyncedAt = new Date().toISOString();
  return { ok: true, capture };
}

export function recordAiAssessment(
  store: ServerTelemetryStore,
  rawBody: unknown
): { ok: boolean; error?: string; capture?: VisionCapture } {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, error: 'Invalid assessment payload.' };
  }
  const b = rawBody as Record<string, unknown>;
  const captureId = typeof b.capture_id === 'string' ? b.capture_id : '';
  const target = store.captures.find((c) => c.id === captureId);
  if (!target) {
    return { ok: false, error: `Capture ${captureId} not found.` };
  }
  if (typeof b.model_version === 'string') target.model_version = b.model_version;
  if (typeof b.discoloration_score === 'number') target.discoloration_score = b.discoloration_score;
  if (typeof b.leaf_count === 'number') target.leaf_count = b.leaf_count;
  if (typeof b.canopy_coverage_pct === 'number') target.canopy_coverage_pct = b.canopy_coverage_pct;
  if (typeof b.confidence === 'number') target.confidence = b.confidence;
  store.lastSyncedAt = new Date().toISOString();
  return { ok: true, capture: target };
}

export function recordDetections(
  store: ServerTelemetryStore,
  rawBody: unknown
): { ok: boolean; error?: string; capture?: VisionCapture; alert?: IncidentAlert } {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, error: 'Invalid detection payload.' };
  }
  const b = rawBody as Record<string, unknown>;
  const captureId = typeof b.capture_id === 'string' ? b.capture_id : '';
  const target = store.captures.find((c) => c.id === captureId);
  if (!target) {
    return { ok: false, error: `Capture ${captureId} not found.` };
  }
  if (Array.isArray(b.detections)) {
    target.detections = b.detections;
  }
  if (typeof b.mangrove_status === 'string') {
    target.mangrove_status = b.mangrove_status as MangroveHealthStatus;
  }
  if (typeof b.human_detected === 'boolean') target.human_detected = b.human_detected;
  if (typeof b.physical_damage_detected === 'boolean') {
    target.physical_damage_detected = b.physical_damage_detected;
  }
  if (typeof b.confidence === 'number') target.confidence = b.confidence;

  const evalRes = evaluateVisionThreat(target);
  let createdAlert: IncidentAlert | undefined;
  if (
    evalRes.shouldAlert &&
    !shouldDebounceAlert(
      store.alerts,
      { source: 'RPI5_VISION', title: evalRes.title },
      target.timestamp,
      10
    )
  ) {
    createdAlert = {
      id: `gw-vis-alt-${Date.now()}`,
      station_id: target.station_id,
      timestamp: target.timestamp,
      source: 'RPI5_VISION',
      severity: evalRes.severity,
      title: evalRes.title,
      description: evalRes.description,
      capture_id: target.id,
      acknowledged: false,
      verification_status: 'Unverified',
      notifications: [],
    };
    store.alerts = [createdAlert, ...store.alerts.slice(0, 99)];
  }
  store.lastSyncedAt = new Date().toISOString();
  return { ok: true, capture: target, alert: createdAlert };
}

export function processHeartbeat(
  store: ServerTelemetryStore,
  rawBody: unknown
): { ok: boolean; deviceStatus: StationDeviceStatus } {
  const b = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>;
  const now = new Date().toISOString();
  store.deviceStatus = {
    ...store.deviceStatus,
    device_id: typeof b.device_id === 'string' && b.device_id ? b.device_id : store.deviceStatus.device_id,
    status: 'ONLINE',
    last_heartbeat_at: now,
    firmware_mode:
      b.firmware_mode === 'GATEWAY_READY' ? 'GATEWAY_READY' : store.deviceStatus.firmware_mode,
  };
  store.alerts = store.alerts.map((a) =>
    a.source === 'DEVICE_HEARTBEAT' && !a.acknowledged
      ? { ...a, acknowledged: true, verification_status: 'Resolved' }
      : a
  );
  store.lastSyncedAt = now;
  return { ok: true, deviceStatus: store.deviceStatus };
}

export function markDeviceOffline(
  store: ServerTelemetryStore,
  actorRole: UserRole,
  reason = 'Missed scheduled Raspberry Pi 5 gateway heartbeat'
): { ok: boolean; deviceStatus: StationDeviceStatus; alert?: IncidentAlert } {
  const now = new Date().toISOString();
  store.deviceStatus = {
    ...store.deviceStatus,
    status: 'OFFLINE',
  };
  let alert: IncidentAlert | undefined;
  if (
    !shouldDebounceAlert(
      store.alerts,
      { source: 'DEVICE_HEARTBEAT', title: 'Station Offline — Missed Gateway Heartbeat' },
      now,
      10
    )
  ) {
    alert = {
      id: `alt-offline-${Date.now()}`,
      station_id: store.deviceStatus.device_id,
      timestamp: now,
      source: 'DEVICE_HEARTBEAT',
      severity: 'critical',
      title: 'Station Offline — Missed Gateway Heartbeat',
      description: `${reason}. Raspberry Pi 5 offline SQLite buffer will replay queued ESP32 readings when connectivity returns.`,
      acknowledged: false,
      verification_status: 'Unverified',
      notifications: [],
    };
    store.alerts = [alert, ...store.alerts.slice(0, 99)];
  }
  appendAuditLog(store, actorRole, 'DEVICE_OFFLINE_DETECTED', store.deviceStatus.device_id, reason);
  store.lastSyncedAt = now;
  return { ok: true, deviceStatus: store.deviceStatus, alert };
}

export function updateThresholdsWithAudit(
  store: ServerTelemetryStore,
  actorRole: UserRole,
  rawThresholds: unknown
): { ok: boolean; error?: string; thresholds?: AlertThresholds } {
  if (!rawThresholds || typeof rawThresholds !== 'object') {
    return { ok: false, error: 'Invalid thresholds payload.' };
  }
  const t = rawThresholds as AlertThresholds;
  const keys: Array<keyof AlertThresholds> = ['ph', 'salinity_ppt', 'water_temp_c', 'water_level_cm'];
  for (const key of keys) {
    const item = t[key];
    if (
      !item ||
      !Number.isFinite(item.min) ||
      !Number.isFinite(item.max) ||
      item.min >= item.max ||
      typeof item.source !== 'string' ||
      item.source.trim().length < 3
    ) {
      return {
        ok: false,
        error: `Threshold ${key} requires min < max and a non-empty literature/expert source reference.`,
      };
    }
  }
  store.thresholds = {
    ph: { ...t.ph, updated_by: actorRole },
    salinity_ppt: { ...t.salinity_ppt, updated_by: actorRole },
    water_temp_c: { ...t.water_temp_c, updated_by: actorRole },
    water_level_cm: { ...t.water_level_cm, updated_by: actorRole },
  };
  appendAuditLog(
    store,
    actorRole,
    'UPDATE_THRESHOLDS',
    STATION_ID,
    `Updated mangrove telemetry thresholds with literature references.`
  );
  store.lastSyncedAt = new Date().toISOString();
  return { ok: true, thresholds: store.thresholds };
}

export function handleMcpJsonRpc(
  rawBody: unknown,
  store: ServerTelemetryStore
): { status: number; body: Record<string, unknown> } {
  if (!rawBody || typeof rawBody !== 'object') {
    return {
      status: 400,
      body: {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC request body.' },
      },
    };
  }
  const req = rawBody as Record<string, unknown>;
  const id = (req.id ?? null) as string | number | null;
  const method = typeof req.method === 'string' ? req.method : '';
  const params = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<
    string,
    unknown
  >;

  if (req.jsonrpc !== '2.0' || !method) {
    return {
      status: 400,
      body: {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Expected jsonrpc "2.0" and method.' },
      },
    };
  }

  if (method === 'initialize') {
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: 'rhizoguard-mcp',
            version: '1.0.0',
          },
        },
      },
    };
  }

  if (method === 'notifications/initialized') {
    return { status: 200, body: { jsonrpc: '2.0', id, result: {} } };
  }

  if (method === 'tools/list') {
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          tools: RHIZOGUARD_AGENT_TOOLS,
        },
      },
    };
  }

  if (method === 'resources/list') {
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: 'rhizoguard://telemetry/latest',
              name: 'Latest Mangrove Telemetry & Water Quality',
              mimeType: 'application/json',
            },
            {
              uri: 'rhizoguard://vision/captures',
              name: 'Recent AI Vision Sightings',
              mimeType: 'application/json',
            },
            {
              uri: 'rhizoguard://alerts/active',
              name: 'Active Sanctuary Alerts',
              mimeType: 'application/json',
            },
          ],
        },
      },
    };
  }

  if (method === 'resources/read') {
    const uri = typeof params.uri === 'string' ? params.uri : '';
    const ctx = buildAgentContextPayload(store);
    let payload: unknown;
    if (uri === 'rhizoguard://telemetry/latest') {
      payload = ctx.latest_hydrology;
    } else if (uri === 'rhizoguard://vision/captures') {
      payload = ctx.recent_captures;
    } else if (uri === 'rhizoguard://alerts/active') {
      payload = ctx.active_alerts;
    } else {
      return {
        status: 404,
        body: {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown resource URI: ${uri}` },
        },
      };
    }
    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(payload, null, 2),
            },
          ],
        },
      },
    };
  }

  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args = (
      params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
    ) as Record<string, unknown>;

    if (toolName === 'get_sanctuary_status') {
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(buildAgentContextPayload(store), null, 2),
              },
            ],
          },
        },
      };
    }

    if (toolName === 'list_vision_sightings') {
      const limit = Math.min(20, Math.max(1, Number(args.limit ?? 5) || 5));
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(store.captures.slice(0, limit), null, 2),
              },
            ],
          },
        },
      };
    }

    if (toolName === 'list_incident_alerts') {
      const onlyUnack = Boolean(args.only_unacknowledged);
      const list = onlyUnack ? store.alerts.filter((a) => !a.acknowledged) : store.alerts;
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(list.slice(0, 20), null, 2) }],
          },
        },
      };
    }

    if (toolName === 'verify_vision_sighting') {
      const captureId = typeof args.capture_id === 'string' ? args.capture_id : '';
      const status = args.verification_status as VerificationStatus;
      const validStatuses: VerificationStatus[] = [
        'Unverified',
        'Confirmed Threat',
        'False Positive',
        'Resolved',
      ];
      if (!captureId || !validStatuses.includes(status)) {
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: 'Invalid capture_id or verification_status.' }],
            },
          },
        };
      }
      const target = store.captures.find((c) => c.id === captureId);
      if (!target) {
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: `Capture ${captureId} not found.` }],
            },
          },
        };
      }
      target.verification_status = status;
      if (typeof args.notes === 'string') {
        target.verification_notes = args.notes.slice(0, 400);
      }
      store.alerts = store.alerts.map((a) =>
        a.capture_id === captureId
          ? {
              ...a,
              verification_status: status,
              acknowledged: status !== 'Unverified' ? true : a.acknowledged,
            }
          : a
      );
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(target, null, 2) }],
          },
        },
      };
    }

    if (toolName === 'acknowledge_incident_alert') {
      const alertId = typeof args.alert_id === 'string' ? args.alert_id : '';
      const target = store.alerts.find((a) => a.id === alertId);
      if (!target) {
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: `Alert ${alertId} not found.` }],
            },
          },
        };
      }
      target.acknowledged = true;
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(target, null, 2) }],
          },
        },
      };
    }

    if (toolName === 'ingest_telemetry_packet') {
      const ph = Number(args.ph);
      const salinityPpt = Number(args.salinity_ppt);
      const waterTempC = Number(args.water_temp_c);
      const waterLevelCm = Number(args.water_level_cm);
      const ecMsCm =
        typeof args.ec_ms_cm === 'number'
          ? args.ec_ms_cm
          : Number(((salinityPpt / 0.645) * (1 + 0.02 * (waterTempC - 25))).toFixed(2));
      const result = ingestServerPacket(store, {
        station_id: typeof args.station_id === 'string' && args.station_id ? args.station_id : STATION_ID,
        timestamp: new Date().toISOString(),
        connection_type: '4G_LTE_SIM7600',
        power: { battery_voltage: 12.6, battery_percent: 88, solar_charging: true },
        esp32_sensors: {
          ph,
          ec_ms_cm: ecMsCm,
          salinity_ppt: salinityPpt,
          water_temp_c: waterTempC,
          water_level_cm: waterLevelCm,
        },
      });
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            isError: !result.ok,
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          },
        },
      };
    }

    return {
      status: 200,
      body: {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      },
    };
  }

  return {
    status: 200,
    body: {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    },
  };
}

const ALLOWED_ASSET_IMAGES = new Set<string>([
  '/src/assets/images/mangrove_healthy_canopy_1796843616248.jpg',
  '/src/assets/images/mangrove_leaf_discoloration_1796843616295.jpg',
  '/src/assets/images/mangrove_human_intrusion_1796843617460.jpg',
  '/src/assets/images/mangrove_physical_damage_1796843616204.jpg',
  '/src/assets/images/mangrove_leaf_loss_1796843617040.jpg',
]);

export function sanitizeUploadedImageSource(rawUrl: unknown): {
  valid: boolean;
  imageUrl?: string;
  error?: string;
} {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, error: 'Please attach or select a Rhizophora apiculata photo.' };
  }
  const trimmed = rawUrl.trim();
  if (ALLOWED_ASSET_IMAGES.has(trimmed)) {
    return { valid: true, imageUrl: trimmed };
  }
  // Strictly allow raster data URLs (jpeg/png/webp) — block SVG, HTML, or arbitrary external URLs
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    if (trimmed.length > 1_900_000) {
      return {
        valid: false,
        error: 'Uploaded image is too large (max ~1.4 MB after compression). Please upload a smaller image.',
      };
    }
    return { valid: true, imageUrl: trimmed };
  }
  return {
    valid: false,
    error: 'Only JPEG, PNG, or WebP photos are supported.',
  };
}

function buildRehabilitationCareTips(
  status: MangroveHealthStatus,
  notes: string,
  ph: number,
  salinity: number,
  tempC: number,
  tideCm: number
): string[] {
  const tips: string[] = [];
  if (status === 'LEAF_DISCOLORATION') {
    tips.push(
      'Flush localized tidal pools around the seedling root zone if freshwater drainage appears blocked to prevent salt buildup on foliage.'
    );
    tips.push(
      'Remove heavily necrotic leaves cleanly above the node and inspect undersides for scale insects or fungal spots; avoid chemical sprays in the estuary.'
    );
    tips.push(
      'Check sediment aeration around lenticels on prop roots—gently clear compacted plastic litter or algal mats trapping stagnant water.'
    );
  } else if (status === 'LEAF_LOSS') {
    tips.push(
      'Check tidal elevation and wave exposure: install a biodegradable bamboo wave-break stake if strong currents are stripping young shoots.'
    );
    tips.push(
      'Inspect stilt roots and mud substrate for buried rope, drifting debris, or burrowing crab grazing around the bark collar.'
    );
    tips.push(
      'If >40% defoliation persists over 7 days, stake a healthy replacement propagule nearby from the Tawsan nursery.'
    );
  } else if (status === 'PHYSICAL_DAMAGE') {
    tips.push(
      'Cleanly trim splintered branch tips below the tear using sanitized pruners so rot does not spread down into the main stem.'
    );
    tips.push(
      'Brace tilted saplings with soft natural twine tied loosely in a figure-8 to a bamboo support pole set deep in firm mud.'
    );
    tips.push(
      'Install temporary perimeter markers or rope fencing to keep boats and foot traffic clear of regenerating prop roots.'
    );
  } else {
    tips.push(
      'Monitor canopy recovery weekly at low tide and clear trapped flotsam around root pneumatophores and lenticels.'
    );
    tips.push(
      'Compare new leaf flush in 5–7 days while checking nearby brackish water inflow remains clear.'
    );
  }

  if (salinity > 35 || salinity < 12) {
    tips.push(
      `Salinity is currently ${salinity.toFixed(1)} ppt (outside ideal 15–35 ppt brackish zone): check tidal creek culverts to restore balanced saltwater/freshwater exchange.`
    );
  } else if (ph < 6.5 || ph > 8.5) {
    tips.push(
      `Water pH is ${ph.toFixed(2)} (outside 6.5–8.5 normal zone): check nearby upland runoff channels for acidic or turbid discharge.`
    );
  } else {
    tips.push(
      `Live water parameters are favorable (pH ${ph.toFixed(2)}, ${salinity.toFixed(1)} ppt salinity, ${tempC.toFixed(1)} °C, ${tideCm.toFixed(1)} cm tide)—focus physical root & canopy care while tidal hydrology aids recovery.`
    );
  }

  if (notes.trim()) {
    tips.push(`Field observation logged ("${notes.trim().slice(0, 120)}"): re-photograph this tree in 7 days to track new shoot recovery.`);
  }
  return tips;
}

export async function registerUploadedPlantCapture(
  store: ServerTelemetryStore,
  rawBody: unknown,
  actorRole: UserRole,
  actorName: string,
  env: Record<string, string | undefined>
): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  capture?: VisionCapture;
  aiAnalysis?: AiAnalysisResult;
}> {
  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, status: 400, error: 'Upload payload must be JSON.' };
  }
  const b = rawBody as Record<string, unknown>;
  const imgCheck = sanitizeUploadedImageSource(b.imageDataUrl ?? b.image_url);
  if (!imgCheck.valid || !imgCheck.imageUrl) {
    return { ok: false, status: 400, error: imgCheck.error };
  }

  const plantCondition = b.plantCondition === 'UNHEALTHY' ? 'UNHEALTHY' : 'HEALTHY';
  const rawStatus = typeof b.mangroveStatus === 'string' ? b.mangroveStatus.trim().toUpperCase() : '';
  const mangroveStatus: MangroveHealthStatus =
    plantCondition === 'HEALTHY'
      ? 'HEALTHY'
      : rawStatus === 'LEAF_LOSS' || rawStatus === 'PHYSICAL_DAMAGE' || rawStatus === 'CANOPY_CHANGE'
        ? (rawStatus as MangroveHealthStatus)
        : 'LEAF_DISCOLORATION';

  const notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 400) : '';
  const provider: AiProviderTarget =
    b.provider === 'claude-opus-5.5' || b.provider === 'gpt-astra' ? b.provider : 'auto';

  const latestReading = store.readings[store.readings.length - 1];
  const snapshot: RawSensorValues = latestReading
    ? { ...latestReading.calibrated }
    : {
        ph: 7.4,
        ec_ms_cm: 36.2,
        salinity_ppt: 22.8,
        water_temp_c: 28.0,
        water_level_cm: 68.0,
      };

  const nowIso = new Date().toISOString();
  const captureId = `upl-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const isPhysicalDamage = mangroveStatus === 'PHYSICAL_DAMAGE';

  const capture: VisionCapture = {
    id: captureId,
    station_id: STATION_ID,
    timestamp: nowIso,
    event_type:
      plantCondition === 'HEALTHY' ? 'FIELD_UPLOAD_HEALTHY' : `FIELD_UPLOAD_${mangroveStatus}`,
    mangrove_status: mangroveStatus,
    confidence: 1.0,
    model_version:
      plantCondition === 'HEALTHY' ? 'field-caretaker-upload' : 'field-upload+ai-care-advisor',
    human_detected: false,
    physical_damage_detected: isPhysicalDamage,
    detections: [
      {
        label:
          plantCondition === 'HEALTHY'
            ? 'healthy_rhizophora_upload'
            : mangroveStatus.toLowerCase(),
        confidence: 1.0,
        bbox: [70, 55, 570, 425],
      },
    ],
    image_url: imgCheck.imageUrl,
    verification_status: plantCondition === 'HEALTHY' ? 'Resolved' : 'Unverified',
    verification_notes: notes || undefined,
    sensor_snapshot: snapshot,
    uploaded_by_role: actorRole,
    uploaded_by_name: actorName,
    plant_condition: plantCondition,
    upload_notes: notes || undefined,
  };

  store.captures = [capture, ...store.captures.slice(0, 59)];

  let aiAnalysis: AiAnalysisResult | undefined;
  if (plantCondition === 'UNHEALTHY') {
    const question = [
      `A ${actorRole === 'ADMIN' ? 'Site Admin' : 'Bantay Dagat Ranger'} (${actorName}) uploaded a photo of an UNHEALTHY Rhizophora apiculata mangrove (${formatHealthStatusLabel(mangroveStatus)}).`,
      notes ? `Field observation note: "${notes}".` : '',
      'Give clear, practical, step-by-step ecological care tips and rehabilitation actions to save this mangrove plant and restore healthy foliage, using visual indicator language (not medical disease diagnosis).',
    ]
      .filter(Boolean)
      .join(' ');

    aiAnalysis = await dispatchProviderInference(
      store,
      {
        provider,
        captureId,
        question,
      },
      env
    );

    // Enrich with tailored plant-rescue checklist when running built-in deterministic synthesis
    if (aiAnalysis.mode === 'preview_synthesis') {
      aiAnalysis = {
        ...aiAnalysis,
        summary: `Recovery Care Plan for Unhealthy Rhizophora apiculata (${formatHealthStatusLabel(mangroveStatus)}): immediate gentle root-zone clearing, stress pruning, and 7-day tidal monitoring can help stabilize and save this mangrove.`,
        recommended_actions: buildRehabilitationCareTips(
          mangroveStatus,
          notes,
          snapshot.ph,
          snapshot.salinity_ppt,
          snapshot.water_temp_c,
          snapshot.water_level_cm
        ),
      };
    }

    capture.ai_care_tips = aiAnalysis;
  }

  appendAuditLog(
    store,
    actorRole,
    'UPLOAD_PLANT_PHOTO',
    captureId,
    `${actorRole === 'ADMIN' ? 'Admin' : 'Ranger'} (${actorName}) uploaded a ${plantCondition === 'HEALTHY' ? 'Healthy Rhizophora (shared to Viewers)' : `Unhealthy Rhizophora (${formatHealthStatusLabel(mangroveStatus)} — AI care tips generated)`}.`,
    actorName
  );

  return {
    ok: true,
    status: 201,
    capture,
    aiAnalysis,
  };
}

