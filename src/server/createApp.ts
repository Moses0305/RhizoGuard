import { ALERT_CHANNELS, createAlertDelivery, sendAlertChannel } from './alertDelivery.ts';
import { validateAccountContacts } from '../utils/accountContacts.ts';
import { stationContactRevision, validateStationContacts } from './stationContacts.ts';
import { getStationId, type StationId } from '../utils/stations.ts';
import { createHash } from 'node:crypto';
import type { IncidentAlert, LguNotificationRecord } from '../types/telemetry.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  appendAuditLog,
  authenticateAccountLogin,
  authenticateRoleLogin,
  buildAgentContextPayload,
  buildAnthropicToolsSchema,
  buildOpenAiToolsSchema,
  buildOpenApiSpec,
  claimInitialPasscode,
  createInitialServerStore,
  deleteUploadedPlantCapture,
  dispatchProviderInference,
  getAiCapabilities,
  getAuthStatus,
  handleMcpJsonRpc,
  ingestBatchReadings,
  ingestServerPacket,
  listRegisteredAccounts,
  markDeviceOffline,
  predictMangrovePhotoWithAi,
  processHeartbeat,
  recordAiAssessment,
  recordDetections,
  recordLogoutAudit,
  registerCaptureStub,
  sanitizeUploadedImageSource,
  registerUploadedPlantCapture,
  registerUserAccount,
  type ServerTelemetryStore,
  updateAccountRoleByAdmin,
  updateRangerPasscodeByAdmin,
  updateThresholdsWithAudit,
  updateUploadedPlantCapture,
  validateAnalyzeInput,
  verifyAgentBearerToken,
  verifyDeviceApiKey,
  verifySessionToken,
} from './aiBridge.ts';
import type { UserRole, VerificationStatus } from '../types/telemetry.ts';
import type { openAuthDatabase } from './authDatabase.ts';
import type { openCaptureDeletions } from './captureDeletions.ts';

import { DAY_MS, stationDayStart } from '../utils/recordDates.ts';
import type { ArchiveKind, openResearchArchive } from './researchArchive.ts';

export interface CreateAppOptions {
  isServerless?: boolean;
  port?: number;
  env?: Record<string, string | undefined>;
  researchArchive?: ReturnType<typeof openResearchArchive>;
  authDatabase?: ReturnType<typeof openAuthDatabase>;
  captureDeletions?: ReturnType<typeof openCaptureDeletions>;
}

const SERVERLESS_STORE_PATH = path.join(os.tmpdir(), 'rhizoguard-store.json');

interface PersistedServerlessState {
  readings?: ServerTelemetryStore['readings'];
  captures?: ServerTelemetryStore['captures'];
  deletedCaptureIds?: string[];
  alerts?: ServerTelemetryStore['alerts'];
  calibration?: ServerTelemetryStore['calibration'];
  thresholds?: ServerTelemetryStore['thresholds'];
  auditLogs?: ServerTelemetryStore['auditLogs'];
  deviceStatus?: ServerTelemetryStore['deviceStatus'];
  stationDevices?: ServerTelemetryStore['stationDevices'];
  auth?: ServerTelemetryStore['auth'];
  lastSyncedAt?: string;
}

function hydrateServerlessStore(store: ServerTelemetryStore): void {
  try {
    if (!fs.existsSync(SERVERLESS_STORE_PATH)) return;
    const raw = fs.readFileSync(SERVERLESS_STORE_PATH, 'utf8');
    if (!raw) return;
    const parsed = JSON.parse(raw) as PersistedServerlessState;
    if (Array.isArray(parsed.readings) && parsed.readings.length > 0) {
      store.readings = parsed.readings;
      store.seenReadingIds = new Set(parsed.readings.map((r) => r.id));
    }
    if (Array.isArray(parsed.captures)) {
      store.captures = parsed.captures;
    }
    if (Array.isArray(parsed.deletedCaptureIds)) {
      store.deletedCaptureIds = new Set(parsed.deletedCaptureIds.filter((id) => typeof id === 'string'));
    }
    if (Array.isArray(parsed.alerts)) {
      store.alerts = parsed.alerts;
    }
    if (parsed.calibration && typeof parsed.calibration === 'object') {
      store.calibration = parsed.calibration;
    }
    if (parsed.thresholds && typeof parsed.thresholds === 'object') {
      store.thresholds = parsed.thresholds;
    }
    if (Array.isArray(parsed.auditLogs)) {
      store.auditLogs = parsed.auditLogs;
      for (const entry of parsed.auditLogs) {
        if (entry.action === 'DELETE_PLANT_PHOTO' && typeof entry.target === 'string') {
          store.deletedCaptureIds.add(entry.target);
        }
      }
    }
    if (parsed.deviceStatus && typeof parsed.deviceStatus === 'object') {
      store.deviceStatus = parsed.deviceStatus;
    }
    if (parsed.stationDevices) store.stationDevices = parsed.stationDevices;
    if (parsed.auth && typeof parsed.auth === 'object') {
      const envSecret = (process.env.RHIZOGUARD_SESSION_SECRET ?? '').trim();
      store.auth = {
        users: Array.isArray(parsed.auth.users) ? parsed.auth.users : [],
        stationContacts: parsed.auth.stationContacts,
        adminPasscodeHash: parsed.auth.adminPasscodeHash,
        rangerPasscodeHash: parsed.auth.rangerPasscodeHash,
        sessionSecret: envSecret || parsed.auth.sessionSecret || store.auth.sessionSecret,
      };
    }
    if (typeof parsed.lastSyncedAt === 'string') {
      store.lastSyncedAt = parsed.lastSyncedAt;
    }
  } catch {
    // Fallback cleanly to initial seed store if /tmp snapshot is unreadable
  }
}

function persistServerlessStore(store: ServerTelemetryStore): void {
  try {
    const payload: PersistedServerlessState = {
      readings: store.readings,
      captures: store.captures,
      deletedCaptureIds: [...store.deletedCaptureIds],
      alerts: store.alerts,
      calibration: store.calibration,
      thresholds: store.thresholds,
      auditLogs: store.auditLogs,
      deviceStatus: store.deviceStatus,
      stationDevices: store.stationDevices,
      auth: store.auth,
      lastSyncedAt: store.lastSyncedAt,
    };
    const tmpWrite = `${SERVERLESS_STORE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpWrite, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmpWrite, SERVERLESS_STORE_PATH);
  } catch {
    // Non-fatal if ephemeral /tmp write fails
  }
}

function parseConfiguredCorsOrigins(): Set<string> {
  const allowed = new Set<string>();
  const rawList = [process.env.CORS_ALLOWED_ORIGINS, process.env.APP_URL]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(',');
  for (const candidate of rawList.split(',')) {
    const trimmed = candidate.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed.includes('MY_APP_URL')) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin values
    }
  }
  return allowed;
}

export function createRhizoGuardApp(options: CreateAppOptions = {}): {
  app: Express;
  store: ServerTelemetryStore;
  broadcastSseEvent: (eventType: string, payload: unknown) => void;
  saveMonitoringState: () => void;
} {
  const isServerless = Boolean(options.isServerless);
  const appEnv = options.env ?? process.env;
  const fieldMode = appEnv.RHIZOGUARD_FIELD_MODE === 'true';
  const { authDatabase, captureDeletions, researchArchive } = options;
  const port = options.port ?? (Number(appEnv.PORT) || 3000);

  const app = express();
  app.set('trust proxy', 1);

  // Preserve pre-parsed bodies when running inside Vercel @vercel/node serverless runtime
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const reqWithBodyFlag = req as Request & { _body?: boolean };
    if (req.body !== undefined && !reqWithBodyFlag._body) {
      reqWithBodyFlag._body = true;
    }
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  // Strict origin allowlist CORS (never wildcard * on authenticated routes)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (origin) {
      const allowedOrigins = parseConfiguredCorsOrigins();
      const hostHeader = req.get('host');
      const requestOrigin = hostHeader ? `${req.protocol || 'https'}://${hostHeader}` : '';
      if (origin === requestOrigin || allowedOrigins.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-device-api-key');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const store = createInitialServerStore(undefined, appEnv);
  if (isServerless) {
    hydrateServerlessStore(store);
  }
  researchArchive?.restore(store);
  store.hasArchivedReading = researchArchive?.hasReading;
  for (const id of captureDeletions?.list() ?? []) store.deletedCaptureIds.add(id);
  store.captures = store.captures.filter((capture) => !store.deletedCaptureIds.has(capture.id));
  store.alerts = store.alerts.filter((alert) => !alert.capture_id || !store.deletedCaptureIds.has(alert.capture_id));
  const configuredSessionSecret = appEnv.RHIZOGUARD_SESSION_SECRET?.trim();
  if (authDatabase) {
    authDatabase.initialize(store.auth);
    store.auth = authDatabase.read();
    if (configuredSessionSecret) store.auth.sessionSecret = configuredSessionSecret;
  }

  const saveMonitoringState = (extra?: Parameters<NonNullable<CreateAppOptions['researchArchive']>['save']>[1]) => {
    researchArchive?.save(store, extra);
    if (isServerless) {
      persistServerlessStore(store);
    }
  };

  // SSE Connected Dashboard Clients
  const sseClients = new Map<Response, Request>();

  function broadcastSseEvent(eventType: string, _payload: unknown): void {
    if (isServerless) return;
    const data = `event: ${eventType}\ndata: {}\n\n`;
    for (const [client, request] of sseClients) {
      if (!verifyCurrentSession(request).valid) {
        client.end();
        sseClients.delete(client);
        continue;
      }
      try {
        client.write(data);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function requireAgentAuth(req: Request, res: Response, next: NextFunction): void {
    const configuredToken = appEnv.RHIZOGUARD_AGENT_TOKEN;
    if (!verifyAgentBearerToken(req.headers.authorization, configuredToken)) {
      res.status(401).json({
        ok: false,
        error: 'Unauthorized: valid Bearer RHIZOGUARD_AGENT_TOKEN required.',
      });
      return;
    }
    next();
  }

  function requireDeviceKey(req: Request, res: Response, next: NextFunction): void {
    const configuredKey = appEnv.RHIZOGUARD_DEVICE_API_KEY;
    const provided =
      typeof req.headers['x-device-api-key'] === 'string'
        ? req.headers['x-device-api-key']
        : undefined;
    if (!verifyDeviceApiKey(provided, configuredKey)) {
      res.status(401).json({
        ok: false,
        error: 'Unauthorized: valid x-device-api-key header required for hardware ingestion.',
      });
      return;
    }
    next();
  }

  const readRoles: UserRole[] = ['ADMIN', 'PERSONNEL', 'VIEWER'];

  function verifyCurrentSession(req: Request) {
    const session = verifySessionToken(req.headers.authorization, store.auth.sessionSecret);
    if (session.username && !store.auth.users.some((user) => user.username === session.username && user.role === session.role)) {
      return { ...session, valid: false };
    }
    return session;
  }

  function requireSessionRole(allowedRoles: UserRole[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
      const verified = verifyCurrentSession(req);
      if (!verified.valid || !verified.role) {
        res.status(401).json({
          ok: false,
          error: 'Authentication required. Sign in to access this operation.',
        });
        return;
      }
      if (!allowedRoles.includes(verified.role)) {
        res.status(403).json({
          ok: false,
          role: verified.role,
          error: `Forbidden: role ${verified.role} cannot access this resource (requires ${allowedRoles.join(' or ')}).`,
        });
        return;
      }
      if (req.method === 'GET') res.setHeader('Cache-Control', 'private, no-store');
      res.locals.actorRole = verified.role;
      res.locals.actorUsername = verified.username;
      res.locals.displayName = verified.displayName;
      next();
    };
  }

  function requireSessionOrAgent(allowedRoles: UserRole[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
      const verified = verifyCurrentSession(req);
      if (verified.valid && verified.role) {
        if (!allowedRoles.includes(verified.role)) {
          res.status(403).json({
            ok: false,
            role: verified.role,
            error: `Forbidden: role ${verified.role} cannot perform this action.`,
          });
          return;
        }
        res.locals.actorRole = verified.role;
        next();
        return;
      }

      const configuredAgentToken = (appEnv.RHIZOGUARD_AGENT_TOKEN ?? '').trim();
      if (configuredAgentToken && verifyAgentBearerToken(req.headers.authorization, configuredAgentToken)) {
        res.locals.actorRole = 'ADMIN';
        next();
        return;
      }

      res.status(401).json({
        ok: false,
        error: 'Unauthorized: sign in as Ranger or Admin (or supply RHIZOGUARD_AGENT_TOKEN).',
      });
    };
  }

  function resolveRequestOrigin(req: Request): string {
    const appUrl = (process.env.APP_URL ?? '').trim();
    if (appUrl && appUrl.startsWith('http') && !appUrl.includes('MY_APP_URL')) {
      return appUrl.replace(/\/+$/, '');
    }
    const proto = req.protocol || 'http';
    const host = req.get('host') || `localhost:${port}`;
    return `${proto}://${host}`;
  }

  // Health check
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'rhizoguard',
      runtime: isServerless ? 'serverless' : 'node',
      site: 'Tawsan Mangrove Forest Ecopark',
      station_id: store.deviceStatus.device_id,
      device_status: store.deviceStatus,
      last_synced_at: store.lastSyncedAt,
    });
  });

  // Server-Sent Events (SSE) Live Update Stream
  app.get('/api/events/stream', requireSessionRole(readRoles), (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'private, no-store, no-transform');
    if (!isServerless) {
      res.setHeader('Connection', 'keep-alive');
    }
    res.flushHeaders?.();

    res.write(
      `event: connected\ndata: ${JSON.stringify({
        station_id: store.deviceStatus.device_id,
        status: store.deviceStatus.status,
        timestamp: new Date().toISOString(),
      })}\n\n`
    );

    if (isServerless) {
      // Avoid hanging serverless function execution; client switches to periodic refresh
      res.end();
      return;
    }

    sseClients.set(res, req);
    const keepAlive = setInterval(() => {
      if (!verifyCurrentSession(req).valid) {
        res.end();
        return;
      }
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // AI provider capabilities (safe status only — never exposes secret values)
  app.get('/api/ai/capabilities', (_req: Request, res: Response) => {
    res.json(getAiCapabilities(appEnv));
  });

  // OpenAPI 3.1.0 Spec for GPT Astra Actions & OpenAI Agents SDK
  app.get('/api/openapi.json', (req: Request, res: Response) => {
    const origin = resolveRequestOrigin(req);
    res.json(buildOpenApiSpec(origin));
  });

  // Dual Tool Manifest for GPT Astra (OpenAI Tools) & Claude Opus 5.5 (Anthropic Tools + MCP)
  app.get('/api/ai/tools', (req: Request, res: Response) => {
    const origin = resolveRequestOrigin(req);
    const capabilities = getAiCapabilities(appEnv);
    res.json({
      models: {
        gemini_4_hydrogen:
          capabilities.providers.find((p) => p.id === 'gemini-4-hydrogen')?.model ??
          'gemini-4-hydrogen',
        gpt_astra: capabilities.providers.find((p) => p.id === 'gpt-astra')?.model,
        claude_opus_5_5:
          capabilities.providers.find((p) => p.id === 'claude-opus-5.5')?.model ?? 'claude-opus-5-5',
      },
      openai_tools: buildOpenAiToolsSchema(),
      anthropic_tools: buildAnthropicToolsSchema(),
      mcp: {
        protocol_version: '2024-11-05',
        endpoint: `${origin}/api/ai/mcp`,
        transport: 'http-json-rpc',
        claude_config_example: {
          mcpServers: {
            rhizoguard: {
              url: `${origin}/api/ai/mcp`,
            },
          },
        },
      },
    });
  });

  // Normalized LLM Context Snapshot
  app.get('/api/ai/context', requireSessionOrAgent(readRoles), (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(buildAgentContextPayload(store));
  });

  // Run Ecological Analysis via GPT Astra (OpenAI) or Claude Opus 5.5 (Anthropic)
  app.post('/api/ai/analyze', requireSessionOrAgent(['ADMIN', 'PERSONNEL']), async (req: Request, res: Response) => {
    const parsed = validateAnalyzeInput(req.body);
    if (!parsed.ok || !parsed.data) {
      res.status(400).json({ ok: false, error: parsed.error ?? 'Invalid analysis request.' });
      return;
    }
    const result = await dispatchProviderInference(store, parsed.data, appEnv);
    res.json(result);
  });

  // Model Context Protocol (MCP) JSON-RPC 2.0 Endpoint for Claude Opus 5.5 & MCP Clients
  app.post('/api/ai/mcp', requireAgentAuth, (req: Request, res: Response) => {
    const { status, body } = handleMcpJsonRpc(req.body, store);
    saveMonitoringState();
    res.status(status).json(body);
  });

  // Authentication & Role Hierarchy Endpoints
  function accountStorageError(res: Response, error: unknown): void {
    console.error('RhizoGuard account database error:', error);
    res.status(503).json({ ok: false, error: 'Account storage is unavailable. Please try again.' });
  }

  app.use('/api/auth', (_req: Request, res: Response, next: NextFunction) => {
    try {
      if (authDatabase) {
        store.auth = authDatabase.read();
        if (configuredSessionSecret) store.auth.sessionSecret = configuredSessionSecret;
      }
    } catch (error) {
      accountStorageError(res, error);
      return;
    }
    next();
  });

  function sendAuthChange(
    res: Response,
    change: () => { ok: boolean; status: number }
  ): void {
    const previousAuth = store.auth;
    const previousAuditLogs = store.auditLogs;
    try {
      const result = authDatabase
        ? authDatabase.write((state) => {
            store.auth = state;
            if (configuredSessionSecret) store.auth.sessionSecret = configuredSessionSecret;
            return change();
          })
        : change();
      if (result.ok) saveMonitoringState();
      res.status(result.status).json(result);
    } catch (error) {
      store.auth = previousAuth;
      store.auditLogs = previousAuditLogs;
      accountStorageError(res, error);
    }
  }


  function loadNotificationAccount(_req: Request, res: Response, next: NextFunction): void {
    try {
      const { actorUsername } = res.locals;
      const auth = authDatabase?.read() ?? store.auth;
      store.auth.stationContacts = auth.stationContacts;
      res.locals.notificationAccount = auth.users.find((account) => account.username === actorUsername);
      next();
    } catch (error) {
      accountStorageError(res, error);
    }
  }

  app.get('/api/auth/notification-profile', requireSessionRole(['ADMIN', 'PERSONNEL']), loadNotificationAccount, (_req, res) => {
    const account = res.locals.notificationAccount as ServerTelemetryStore['auth']['users'][number] | undefined;
    if (!account) {
      res.status(403).json({ ok: false, error: 'Sign in with an individual staff account to manage notification contacts.' });
      return;
    }
    res.json({ ok: true, contacts: account.contacts ?? null });
  });

  app.patch('/api/auth/notification-profile', requireSessionRole(['ADMIN', 'PERSONNEL']), (req, res) => {
    const contacts = validateAccountContacts(req.body ?? {});
    if (!contacts.ok) {
      res.status(400).json(contacts);
      return;
    }
    sendAuthChange(res, () => {
      const account = store.auth.users.find((user) => user.username === res.locals.actorUsername);
      if (!account) return { ok: false, status: 403, error: 'Sign in with an individual staff account.' };
      const assigned = getStationId(account.contacts?.stationId);
      if (assigned && assigned !== contacts.contacts.stationId) {
        return { ok: false, status: 403, error: 'Ask an Admin to change your assigned station.' };
      }
      account.contacts = contacts.contacts;
      return { ok: true, status: 200, contacts: account.contacts };
    });
  });

  app.get('/api/auth/status', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      ...getAuthStatus(store, appEnv),
    });
  });

  app.post('/api/auth/register', (req: Request, res: Response) => {
    sendAuthChange(res, () => {
      const verified = verifyCurrentSession(req);
      const actorRole = verified.valid && verified.role === 'ADMIN' ? 'ADMIN' : undefined;
      return registerUserAccount(store, req.body, appEnv, actorRole);
    });
  });

  app.post('/api/auth/setup', (req: Request, res: Response) => {
    sendAuthChange(res, () => claimInitialPasscode(store, req.body, appEnv));
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    if (typeof body.username === 'string' && body.username.trim().length > 0) {
      const result = authenticateAccountLogin(store, body);
      if (result.ok) saveMonitoringState();
      res.status(result.status).json(result);
      return;
    }
    const result = authenticateRoleLogin(store, body, appEnv);
    if (result.ok) saveMonitoringState();
    res.status(result.status).json(result);
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const result = recordLogoutAudit(store, req.headers.authorization);
    if (result.logged) {
      saveMonitoringState();
      broadcastSseEvent('audit_updated', { entry: result.entry });
    }
    res.json({ ok: true, logged: result.logged, auditLogs: store.auditLogs });
  });

  app.get('/api/auth/accounts', requireSessionRole(['ADMIN']), (_req: Request, res: Response) => {
    res.json({ ok: true, accounts: listRegisteredAccounts(store) });
  });

  function canManageStaffContacts(username: string | undefined): boolean {
    return username === undefined || store.auth.users.some((user) => user.username === username && user.role === 'ADMIN');
  }

  function readStationContacts(stationId: StationId) {
    return store.auth.stationContacts?.[stationId] ?? [];
  }

  app.get('/api/auth/stations/:stationId/contacts', requireSessionRole(['ADMIN']), (req, res) => {
    if (!canManageStaffContacts(res.locals.actorUsername)) {
      res.status(403).json({ ok: false, error: 'Admin access is required to manage station contacts.' });
      return;
    }
    const stationId = getStationId(req.params.stationId);
    if (!stationId) {
      res.status(404).json({ ok: false, error: 'Station not found.' });
      return;
    }
    const contacts = readStationContacts(stationId);
    res.json({ ok: true, contacts, revision: stationContactRevision(contacts) });
  });

  app.patch('/api/auth/stations/:stationId/contacts', requireSessionRole(['ADMIN']), (req, res) => {
    const stationId = getStationId(req.params.stationId);
    if (!stationId) {
      res.status(404).json({ ok: false, error: 'Station not found.' });
      return;
    }
    const parsed = validateStationContacts(req.body?.contacts);
    if (!parsed.ok) {
      res.status(400).json(parsed);
      return;
    }

    sendAuthChange(res, () => {
      if (!canManageStaffContacts(res.locals.actorUsername)) {
        return { ok: false, status: 403, error: 'Admin access is required to manage station contacts.' };
      }
      if (req.body?.revision !== stationContactRevision(readStationContacts(stationId))) {
        return { ok: false, status: 409, error: 'The station contacts changed. Reload the list before saving.' };
      }
      store.auth.stationContacts = { ...store.auth.stationContacts, [stationId]: parsed.contacts };
      appendAuditLog(store, 'ADMIN', 'UPDATE_STATION_CONTACTS', stationId,
        'Updated the station alert contact list.', res.locals.displayName, res.locals.actorUsername);
      return { ok: true, status: 200, contacts: parsed.contacts, revision: stationContactRevision(parsed.contacts) };
    });
  });

  app.get('/api/auth/accounts/:accountId/notification-profile', requireSessionRole(['ADMIN']), (req, res) => {
    if (!canManageStaffContacts(res.locals.actorUsername)) {
      res.status(403).json({ ok: false, error: 'Admin access is required to view staff contacts.' });
      return;
    }
    const account = store.auth.users.find((user) => user.id === req.params.accountId);
    if (!account) {
      res.status(404).json({ ok: false, error: 'Staff account not found.' });
      return;
    }
    res.json({ ok: true, contacts: account.contacts ?? null });
  });

  app.patch('/api/auth/accounts/:accountId/notification-profile', requireSessionRole(['ADMIN']), (req, res) => {
    const contacts = validateAccountContacts(req.body ?? {});
    if (!contacts.ok) {
      res.status(400).json(contacts);
      return;
    }
    sendAuthChange(res, () => {
      if (!canManageStaffContacts(res.locals.actorUsername)) {
        return { ok: false, status: 403, error: 'Admin access is required to edit staff contacts.' };
      }
      const account = store.auth.users.find((user) => user.id === req.params.accountId);
      if (!account) return { ok: false, status: 404, error: 'Staff account not found.' };
      account.contacts = contacts.contacts;
      appendAuditLog(store, 'ADMIN', 'AUTH_UPDATE_CONTACTS', account.id,
        'Updated notification contacts for ' + account.displayName + '.', res.locals.displayName, res.locals.actorUsername);
      return { ok: true, status: 200, contacts: account.contacts };
    });
  });

  app.patch('/api/auth/accounts/:accountId/role', requireSessionRole(['ADMIN']), (req: Request, res: Response) => {
    const accountId = String(req.params.accountId ?? '');
    sendAuthChange(res, () => updateAccountRoleByAdmin(store, accountId, req.body));
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const verified = verifyCurrentSession(req);
    if (!verified.valid || !verified.role) {
      res.status(401).json({ ok: false, error: 'Session expired or invalid.' });
      return;
    }
    res.json({
      ok: true,
      role: verified.role,
      displayName: verified.displayName,
      landingTab: verified.landingTab,
      expiresAt: verified.expiresAt,
    });
  });

  app.post('/api/auth/ranger-passcode', requireSessionRole(['ADMIN']), (req: Request, res: Response) => {
    sendAuthChange(res, () => updateRangerPasscodeByAdmin(store, req.body, appEnv));
  });

  // Telemetry State Read & Client Snapshot Sync
  app.get('/api/telemetry/state', requireSessionRole(readRoles), (_req: Request, res: Response) => {
    res.json({
      ok: true,
      readings: store.readings,
      captures: store.captures,
      deletedCaptureIds: [...store.deletedCaptureIds],
      alerts: store.alerts,
      calibration: store.calibration,
      thresholds: store.thresholds,
      auditLogs: res.locals.actorRole === 'ADMIN' ? store.auditLogs : [],
      deviceStatus: store.deviceStatus,
      stationDevices: store.stationDevices,
      fieldMode,
      lastSyncedAt: store.lastSyncedAt,
    });
  });


  app.get('/api/telemetry/archive/:kind', requireSessionRole(readRoles), (req, res) => {
    if (!researchArchive) {
      res.status(503).json({ ok: false, error: 'The research archive requires a Node deployment with persistent storage.' });
      return;
    }
    const { kind } = req.params;
    const { from, through, station, offset } = req.query;
    const at = from === undefined ? 0 : stationDayStart(String(from));
    const until = through === undefined ? 8.64e15 : stationDayStart(String(through)) + DAY_MS;
    const stationId = station === undefined ? '' : getStationId(station);
    const start = offset === undefined ? 0 : Number(offset);
    if (!['readings', 'captures', 'alerts'].includes(kind) || !Number.isFinite(at) ||
        !Number.isFinite(until) || at >= until || stationId === undefined || !Number.isSafeInteger(start) || start < 0) {
      res.status(400).json({ ok: false, error: 'Choose a valid record type, station and date range.' });
      return;
    }
    const limit = kind === 'captures' ? 8 : 40;
    const result = researchArchive.list(kind as ArchiveKind, at, until, stationId, start, limit);
    res.json({ ok: true, records: result.records, nextOffset: result.hasMore ? start + limit : null });
  });

  app.get('/api/telemetry/evidence/:captureId/:detail?', requireSessionRole(readRoles), (req, res) => {
    const id = req.params.captureId;
    const capture = store.deletedCaptureIds.has(id) ? undefined :
      store.captures.find((item) => item.id === id) ?? researchArchive?.find('captures', id);
    if (!capture) {
      res.status(404).json({ ok: false, error: 'This sighting is unavailable.' });
      return;
    }
    if (req.params.detail === 'water') {
      const end = Date.parse(capture.timestamp);
      const start = end - 3 * 60 * 60 * 1000;
      const archived = researchArchive?.list('readings', start, end + 1, capture.station_id, 0, 720).records ?? [];
      const recent = store.readings.filter((reading) => {
        const at = Date.parse(reading.timestamp);
        return reading.station_id === capture.station_id && at >= start && at <= end;
      });
      const readings = [...new Map([...archived, ...recent].map((reading) => [reading.id, reading])).values()];
      res.json({ ok: true, readings });
      return;
    }
    res.json({ ok: true, capture });
  });

  const recentDispatches = new Map<string, number>();
  const inFlightAlerts = new Set<string>();
  const acceptedContacts = new Map<string, { expiresAt: number; records: Map<string, LguNotificationRecord> }>();

  function deliveryKey(alert: IncidentAlert, channel: string, address: string) {
    return createHash('sha256').update(JSON.stringify([alert.station_id, alert.id, channel, address])).digest('hex');
  }

  async function dispatchNewGatewayAlerts(alerts: IncidentAlert[]) {
    if (appEnv.RHIZOGUARD_AUTO_NOTIFY !== 'true' || !researchArchive) return;
    for (const alert of alerts) {
      const station = getStationId(alert.station_id);
      const age = Date.now() - Date.parse(alert.timestamp);
      const eligible = alert.severity === 'critical' ||
        (appEnv.RHIZOGUARD_AUTO_NOTIFY_WARNINGS === 'true' && alert.severity === 'warning');
      if (!station || !eligible || !(age >= -60_000 && age <= 600_000)) continue;
      const alertKey = station + ':' + alert.id;
      if (inFlightAlerts.has(alertKey)) continue;
      inFlightAlerts.add(alertKey);
      try {
        const contacts = readStationContacts(station);
        const records = await Promise.all(contacts.flatMap((contact, index) => {
          const providers = createAlertDelivery(appEnv, alert, contact);
          return ALERT_CHANNELS.flatMap((channel) => {
            const request = providers[channel];
            const address = channel === 'Email' ? contact.gmail : contact.phone;
            const key = deliveryKey(alert, channel, address);
            if (!request || !researchArchive.claimDelivery(key)) return [];
            return [sendAlertChannel(alert.id, channel, request, 'Station contact ' + (index + 1)).then((record) => {
              researchArchive.completeDelivery(key, JSON.stringify(record));
              return record;
            })];
          });
        }));
        if (!records.length) continue;
        const currentAlert = store.alerts.find((item) => item.id === alert.id) ?? alert;
        currentAlert.notifications = [...records, ...currentAlert.notifications];
        appendAuditLog(store, 'ADMIN', 'AUTO_DISPATCH_LGU_CONTACTS', alert.id,
          records.map((record) => record.channel + ': ' + record.status).join(', '), 'Station gateway');
        saveMonitoringState({ alerts: [currentAlert] });
        broadcastSseEvent('alert_notification', { alertId: alert.id });
      } finally {
        inFlightAlerts.delete(alertKey);
      }
    }
  }

  function queueGatewayAlerts(alerts: IncidentAlert[]) {
    void dispatchNewGatewayAlerts(alerts).catch((error: unknown) => {
      console.error('RhizoGuard automatic notification could not finish:', error instanceof Error ? error.message : 'Unknown error');
    });
  }

  app.post('/api/telemetry/alerts/:alertId/notify', requireSessionRole(['ADMIN', 'PERSONNEL']), loadNotificationAccount, async (req, res) => {
    const account = res.locals.notificationAccount as ServerTelemetryStore['auth']['users'][number] | undefined;
    if (!account) {
      res.status(403).json({ ok: false, error: 'Sign in with an individual staff account to send alerts.' });
      return;
    }
    const alert = store.alerts.find((item) => item.id === req.params.alertId);
    if (!alert) {
      res.status(404).json({ ok: false, error: 'This alert is unavailable on the server. Refresh Alerts and try again.' });
      return;
    }
    const stationId = getStationId(alert.station_id);
    if (!stationId) {
      res.status(409).json({ ok: false, error: 'This alert has no fixed source station. Station alerts must come from Station 01 or Station 02.' });
      return;
    }
    const contacts = readStationContacts(stationId);
    if (!contacts.length) {
      res.status(409).json({ ok: false, missingStationContacts: stationId,
        error: 'Add a contact for ' + stationId + ' in Devices & setup → Station contacts before sending this alert.' });
      return;
    }

    const requestedChannel = req.body?.channel;
    const channels = ALERT_CHANNELS.filter((channel) => requestedChannel === undefined || channel === requestedChannel);
    if (!channels.length) {
      res.status(400).json({ ok: false, error: 'Choose Email or SMS.' });
      return;
    }
    const targets = contacts.flatMap((contact, index) => {
      const delivery = createAlertDelivery(appEnv, alert, contact, getStationId(account.contacts?.stationId));
      return channels.map((channel) => {
        const address = channel === 'Email' ? contact.gmail : contact.phone;
        return { key: channel + ':' + address, channel, address, name: contact.name,
          label: 'Station contact ' + (index + 1), request: delivery[channel] };
      });
    });
    const now = Date.now();
    for (const [key, expiresAt] of recentDispatches) {
      if (expiresAt <= now) recentDispatches.delete(key);
    }
    for (const [key, entry] of acceptedContacts) {
      if (entry.expiresAt <= now && !inFlightAlerts.has(key)) acceptedContacts.delete(key);
    }

    const alertKey = stationId + ':' + alert.id;
    const prior = acceptedContacts.get(alertKey)?.records ?? new Map<string, LguNotificationRecord>();
    for (const target of targets) {
      const saved = researchArchive?.deliveryOutcome(deliveryKey(alert, target.channel, target.address));
      if (typeof saved === 'string') {
        const record = JSON.parse(saved) as LguNotificationRecord;
        if (record.status === 'Sent') prior.set(target.key, record);
      }
    }
    const pending = targets.flatMap((target) => target.request && !prior.has(target.key) ? [{ ...target, request: target.request }] : []);
    if (inFlightAlerts.has(alertKey) || (pending.length && recentDispatches.has(account.id))) {
      res.status(429).json({ ok: false, error: 'A notification was just requested. Wait 30 seconds and try again.' });
      return;
    }

    inFlightAlerts.add(alertKey);
    if (pending.length) recentDispatches.set(account.id, now + 30_000);
    try {
      const attempts = await Promise.all(pending.map(async (target) => ({
        key: target.key,
        record: await sendAlertChannel(alert.id, target.channel, target.request, target.label),
      })));
      const records = attempts.map((attempt) => attempt.record);
      for (const { key, record } of attempts) {
        if (record.status === 'Sent') prior.set(key, record);
      }
      if (records.length) {
        acceptedContacts.set(alertKey, { expiresAt: now + 10 * 60_000, records: prior });
        const currentAlert = store.alerts.find((item) => item.id === alert.id);
        if (currentAlert) currentAlert.notifications = [...records, ...currentAlert.notifications];
        appendAuditLog(store, account.role, 'DISPATCH_LGU_CONTACTS', alert.id,
          records.map((record) => record.channel + ': ' + record.status).join(', '), account.displayName, account.username);
        store.lastSyncedAt = new Date().toISOString();
        saveMonitoringState();
        broadcastSseEvent('alert_notification', { alertId: alert.id });
      }
      const drafts = targets.filter((target) => !prior.has(target.key))
        .map(({ channel, address, name }) => ({ channel, address, name }));
      const accepted = targets.flatMap((target) => {
        const record = prior.get(target.key);
        return record ? [record] : [];
      });
      res.json({ ok: true, records: [...records.filter((record) => record.status === 'Failed'), ...accepted], drafts });
    } finally {
      inFlightAlerts.delete(alertKey);
    }
  });

  app.get('/api/telemetry/audit', requireSessionRole(['ADMIN']), (_req: Request, res: Response) => {
    res.json({ ok: true, auditLogs: store.auditLogs });
  });

  app.post('/api/telemetry/sync', requireSessionRole(['ADMIN']), (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ ok: false, error: 'Invalid telemetry sync payload.' });
      return;
    }
    const hasLiveGateway = fieldMode || Object.values(store.stationDevices).some((device) => device.firmware_mode === 'GATEWAY_READY');
    if (!hasLiveGateway && Array.isArray(body.readings) && body.readings.length > 0) {
      store.readings = body.readings.slice(-96) as typeof store.readings;
    }
    if (!hasLiveGateway && Array.isArray(body.captures) && body.captures.length > 0) {
      const incoming = (body.captures as typeof store.captures)
        .filter((capture) => !store.deletedCaptureIds.has(capture.id));
      if (incoming.length > 0) {
        const seen = new Set(incoming.map((capture) => capture.id));
        const serverOnlyUploads = store.captures.filter(
          (capture) => !seen.has(capture.id) && Boolean(capture.uploaded_by_role)
        );
        store.captures = [...serverOnlyUploads, ...incoming]
          .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
          .slice(0, 60);
      }
    }
    if (!hasLiveGateway && Array.isArray(body.alerts)) {
      const byId = new Map(store.alerts.map((alert) => [alert.id, alert]));
      store.alerts = (body.alerts as typeof store.alerts)
        .filter((alert) => !alert.capture_id || !store.deletedCaptureIds.has(alert.capture_id))
        .slice(0, 100)
        .map((alert) => {
          const incoming = Array.isArray(alert.notifications) ? alert.notifications : [];
          const serverRecords = byId.get(alert.id)?.notifications ?? [];
          const acknowledged = new Set(incoming.filter((record) => record.status === 'Acknowledged').map((record) => record.id));
          const contacts = serverRecords
            .filter((record) => record.channel === 'Email' || record.channel === 'SMS')
            .map((record) => record.status === 'Sent' && acknowledged.has(record.id)
              ? { ...record, status: 'Acknowledged' as const } : record);
          const other = incoming.filter((record) => record.channel !== 'Email' && record.channel !== 'SMS');
          return { ...alert, notifications: [...contacts, ...other] };
        });
    }
    if (body.calibration && typeof body.calibration === 'object') {
      store.calibration = body.calibration as typeof store.calibration;
    }
    if (body.thresholds && typeof body.thresholds === 'object') {
      store.thresholds = body.thresholds as typeof store.thresholds;
    }
    if (Array.isArray(body.auditLogs)) {
      const existingIds = new Set(store.auditLogs.map((a) => a.id));
      const incomingLogs = (body.auditLogs as typeof store.auditLogs).filter(
        (a) => a && typeof a.id === 'string' && !existingIds.has(a.id)
      );
      store.auditLogs = [...store.auditLogs, ...incomingLogs]
        .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
        .slice(0, 120);
    }
    if (!hasLiveGateway && body.deviceStatus && typeof body.deviceStatus === 'object') {
      store.deviceStatus = body.deviceStatus as typeof store.deviceStatus;
    }
    store.lastSyncedAt = new Date().toISOString();
    saveMonitoringState();
    res.json({ ok: true, lastSyncedAt: store.lastSyncedAt });
  });

  // Automatic AI Photo Health Prediction Preview (ADMIN & PERSONNEL Rangers only)
  app.post(
    '/api/captures/analyze-photo',
    requireSessionRole(['ADMIN', 'PERSONNEL']),
    loadNotificationAccount,
    async (req: Request, res: Response) => {
      const account = res.locals.notificationAccount as ServerTelemetryStore['auth']['users'][number] | undefined;
      const result = await predictMangrovePhotoWithAi(store, req.body, appEnv, undefined, getStationId(account?.contacts?.stationId));
      res.status(result.status).json(result);
    }
  );

  // Rhizophora Photo Management: Add (Auto-Predict) / Edit / Remove (ADMIN & PERSONNEL Rangers only)
  app.post(
    '/api/captures/upload',
    requireSessionRole(['ADMIN', 'PERSONNEL']),
    loadNotificationAccount,
    async (req: Request, res: Response) => {
      const actorRole = (res.locals.actorRole as UserRole) ?? 'PERSONNEL';
      const actorName =
        typeof res.locals.displayName === 'string' && res.locals.displayName.trim()
          ? res.locals.displayName.trim()
          : actorRole === 'ADMIN'
            ? 'Site Admin'
            : 'Field Ranger';
      const account = res.locals.notificationAccount as ServerTelemetryStore['auth']['users'][number] | undefined;
      const requestedStation = req.body?.stationId;
      const selectedStation = getStationId(requestedStation);
      if (requestedStation !== undefined && !selectedStation) {
        res.status(400).json({ ok: false, error: 'Choose Station 01 or Station 02 for this photo.' });
        return;
      }
      const stationId = selectedStation ?? getStationId(account?.contacts?.stationId);
      if (account && !stationId) {
        res.status(409).json({ ok: false, error: 'Choose the station where the photo was taken before saving the sighting.' });
        return;
      }
      const result = await registerUploadedPlantCapture(store, req.body, actorRole, actorName, appEnv, stationId);
      if (!result.ok) {
        res.status(result.status).json(result);
        return;
      }
      saveMonitoringState();
      broadcastSseEvent('capture_uploaded', { capture: result.capture });
      if (result.newAlert) {
        broadcastSseEvent('alert_created', { alert: result.newAlert });
      }
      broadcastSseEvent('audit_updated', {});
      res.status(result.status).json({
        ok: true,
        capture: result.capture,
        aiAnalysis: result.aiAnalysis,
        aiAssessment: result.aiAssessment,
        newAlert: result.newAlert,
        auditLogs: store.auditLogs,
      });
    }
  );

  app.patch(
    '/api/captures/:captureId',
    requireSessionRole(['ADMIN', 'PERSONNEL']),
    async (req: Request, res: Response) => {
      const captureId = String(req.params.captureId ?? '');
      const actorRole = (res.locals.actorRole as UserRole) ?? 'PERSONNEL';
      const actorName =
        typeof res.locals.displayName === 'string' && res.locals.displayName.trim()
          ? res.locals.displayName.trim()
          : actorRole === 'ADMIN'
            ? 'Site Admin'
            : 'Field Ranger';
      const result = await updateUploadedPlantCapture(
        store,
        captureId,
        req.body,
        actorRole,
        actorName,
        appEnv
      );
      if (!result.ok) {
        res.status(result.status).json(result);
        return;
      }
      saveMonitoringState();
      broadcastSseEvent('capture_updated', { capture: result.capture });
      broadcastSseEvent('audit_updated', {});
      res.status(result.status).json({
        ok: true,
        capture: result.capture,
        aiAnalysis: result.aiAnalysis,
        auditLogs: store.auditLogs,
      });
    }
  );

  app.delete(
    '/api/captures/:captureId',
    requireSessionRole(['ADMIN', 'PERSONNEL']),
    (req: Request, res: Response) => {
      const captureId = String(req.params.captureId ?? '');
      if (store.deletedCaptureIds.has(captureId)) {
        res.json({ ok: true, deletedId: captureId, auditLogs: store.auditLogs });
        return;
      }
      const actorRole = (res.locals.actorRole as UserRole) ?? 'PERSONNEL';
      const actorName =
        typeof res.locals.displayName === 'string' && res.locals.displayName.trim()
          ? res.locals.displayName.trim()
          : actorRole === 'ADMIN'
            ? 'Site Admin'
            : 'Field Ranger';
      if (captureDeletions && store.captures.some((capture) => capture.id === captureId)) {
        try {
          captureDeletions.record(captureId);
        } catch (error) {
          console.error('RhizoGuard could not save capture deletion:', error);
          res.status(503).json({ ok: false, error: 'The removal could not be saved. Please try again.' });
          return;
        }
      }
      const result = deleteUploadedPlantCapture(store, captureId, actorRole, actorName);
      if (!result.ok) {
        res.status(result.status).json(result);
        return;
      }
      saveMonitoringState();
      broadcastSseEvent('capture_deleted', { captureId: result.deletedId });
      broadcastSseEvent('audit_updated', {});
      res.status(result.status).json({
        ok: true,
        deletedId: result.deletedId,
        auditLogs: store.auditLogs,
      });
    }
  );

  // Thresholds Management (ADMIN only + Audit Log)
  app.post('/api/telemetry/thresholds', requireSessionRole(['ADMIN']), (req: Request, res: Response) => {
    const actorRole = (res.locals.actorRole as UserRole) ?? 'ADMIN';
    const result = updateThresholdsWithAudit(store, actorRole, req.body);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    saveMonitoringState();
    broadcastSseEvent('thresholds_updated', { thresholds: result.thresholds });
    res.json({ ok: true, thresholds: result.thresholds, auditLogs: store.auditLogs });
  });

  // Phase 2 Hardware Gateway Ingestion Endpoints (Raspberry Pi 5 -> HTTPS API)
  app.post('/api/ingest/readings', requireDeviceKey, (req: Request, res: Response) => {
    if (!getStationId(req.body?.station_id)) {
      res.status(400).json({ ok: false, error: 'Choose Station 01 or Station 02.' });
      return;
    }
    const result = ingestBatchReadings(store, req.body);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    saveMonitoringState({ readings: result.readings, alerts: result.newAlerts });
    queueGatewayAlerts(result.newAlerts);
    broadcastSseEvent('readings_ingested', {
      ingestedCount: result.ingestedCount,
      deviceStatus: store.deviceStatus,
      newAlertsCount: result.newAlerts.length,
    });
    res.json(result);
  });

  app.post('/api/ingest/captures', requireDeviceKey, (req: Request, res: Response) => {
    const stationId = getStationId(req.body?.station_id);
    const image = sanitizeUploadedImageSource(req.body?.image_url);
    if (!stationId || !image.valid) {
      res.status(400).json({ ok: false, error: 'A fixed station and a valid capture image are required.' });
      return;
    }
    if (typeof req.body.id === 'string' && store.deletedCaptureIds.has(req.body.id)) {
      res.status(410).json({ ok: false, error: 'This capture was already removed.' });
      return;
    }
    const existing = typeof req.body.id === 'string' ? researchArchive?.find('captures', req.body.id) : undefined;
    if (existing) {
      if (existing.station_id !== stationId) {
        res.status(409).json({ ok: false, error: 'This capture ID belongs to another station.' });
        return;
      }
      res.json({ ok: true, capture: existing });
      return;
    }
    const result = registerCaptureStub(store, { ...req.body, station_id: stationId, image_url: image.imageUrl });
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    saveMonitoringState();
    broadcastSseEvent('capture_registered', { capture: result.capture });
    res.json(result);
  });

  app.post('/api/ingest/assessments', requireDeviceKey, (req: Request, res: Response) => {
    const result = recordAiAssessment(store, req.body);
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    saveMonitoringState();
    broadcastSseEvent('assessment_recorded', { capture: result.capture });
    res.json(result);
  });

  app.post('/api/ingest/detections', requireDeviceKey, (req: Request, res: Response) => {
    const result = recordDetections(store, req.body);
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    saveMonitoringState();
    queueGatewayAlerts(result.alerts ?? []);
    broadcastSseEvent('detection_recorded', { capture: result.capture, alert: result.alert });
    res.json(result);
  });

  app.post('/api/devices/heartbeat', requireDeviceKey, (req: Request, res: Response) => {
    const result = processHeartbeat(store, req.body);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: 'Choose Station 01 or Station 02.' });
      return;
    }
    saveMonitoringState();
    broadcastSseEvent('device_heartbeat', result.deviceStatus);
    res.json(result);
  });

  app.post('/api/devices/offline', requireSessionRole(['ADMIN']), (req: Request, res: Response) => {
    const actorRole = (res.locals.actorRole as UserRole) ?? 'ADMIN';
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 200)
        : 'Simulated missed Raspberry Pi 5 gateway heartbeat';
    const result = markDeviceOffline(store, actorRole, reason);
    saveMonitoringState();
    broadcastSseEvent('device_offline', result);
    res.json(result);
  });

  // External Hardware / AI Agent Ingestion
  app.post('/api/telemetry/ingest', requireAgentAuth, (req: Request, res: Response) => {
    const result = ingestServerPacket(store, req.body);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    saveMonitoringState();
    if (getStationId(result.reading?.station_id)) queueGatewayAlerts(result.newAlerts ?? []);
    broadcastSseEvent('telemetry_ingested', {
      readingId: result.reading?.id,
      captureId: result.capture?.id,
      alertsCount: result.newAlerts?.length ?? 0,
    });
    res.json(result);
  });

  app.post(
    '/api/telemetry/alerts/:alertId/acknowledge',
    requireSessionOrAgent(['ADMIN', 'PERSONNEL']),
    (req: Request, res: Response) => {
      const actorRole = (res.locals.actorRole as UserRole) ?? 'PERSONNEL';
      const alertId = String(req.params.alertId ?? '');
      const target = store.alerts.find((a) => a.id === alertId);
      if (!target) {
        res.status(404).json({ ok: false, error: `Alert ${alertId} not found.` });
        return;
      }
      target.acknowledged = true;
      appendAuditLog(store, actorRole, 'ACKNOWLEDGE_ALERT', alertId, `Acknowledged "${target.title}".`);
      store.lastSyncedAt = new Date().toISOString();
      saveMonitoringState();
      broadcastSseEvent('alert_acknowledged', { alertId });
      res.json({ ok: true, alert: target });
    }
  );

  app.post(
    '/api/telemetry/captures/:captureId/verify',
    requireSessionOrAgent(['ADMIN', 'PERSONNEL']),
    (req: Request, res: Response) => {
      const actorRole = (res.locals.actorRole as UserRole) ?? 'PERSONNEL';
      const captureId = String(req.params.captureId ?? '');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const status = body.verification_status as VerificationStatus;
      const validStatuses: VerificationStatus[] = [
        'Unverified',
        'Confirmed Threat',
        'False Positive',
        'Resolved',
      ];
      if (!validStatuses.includes(status)) {
        res.status(400).json({ ok: false, error: 'Invalid verification_status value.' });
        return;
      }
      const target = store.captures.find((c) => c.id === captureId);
      if (!target) {
        res.status(404).json({ ok: false, error: `Capture ${captureId} not found.` });
        return;
      }
      target.verification_status = status;
      if (typeof body.notes === 'string') {
        target.verification_notes = body.notes.slice(0, 400);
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
      appendAuditLog(
        store,
        actorRole,
        'VERIFY_CAPTURE',
        captureId,
        `Marked capture ${captureId} as ${status}.`
      );
      store.lastSyncedAt = new Date().toISOString();
      saveMonitoringState();
      broadcastSseEvent('capture_verified', { captureId, status });
      res.json({ ok: true, capture: target });
    }
  );

  return { app, store, broadcastSseEvent, saveMonitoringState };
}
