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

export interface CreateAppOptions {
  isServerless?: boolean;
  port?: number;
  env?: Record<string, string | undefined>;
}

const SERVERLESS_STORE_PATH = path.join(os.tmpdir(), 'rhizoguard-store.json');

interface PersistedServerlessState {
  readings?: ServerTelemetryStore['readings'];
  captures?: ServerTelemetryStore['captures'];
  alerts?: ServerTelemetryStore['alerts'];
  calibration?: ServerTelemetryStore['calibration'];
  thresholds?: ServerTelemetryStore['thresholds'];
  auditLogs?: ServerTelemetryStore['auditLogs'];
  deviceStatus?: ServerTelemetryStore['deviceStatus'];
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
    }
    if (parsed.deviceStatus && typeof parsed.deviceStatus === 'object') {
      store.deviceStatus = parsed.deviceStatus;
    }
    if (parsed.auth && typeof parsed.auth === 'object') {
      const envSecret = (process.env.RHIZOGUARD_SESSION_SECRET ?? '').trim();
      store.auth = {
        users: Array.isArray(parsed.auth.users) ? parsed.auth.users : [],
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
      alerts: store.alerts,
      calibration: store.calibration,
      thresholds: store.thresholds,
      auditLogs: store.auditLogs,
      deviceStatus: store.deviceStatus,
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
} {
  const isServerless = Boolean(options.isServerless);
  const appEnv = options.env ?? process.env;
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

  const store = createInitialServerStore();
  if (isServerless) {
    hydrateServerlessStore(store);
  }

  const saveIfServerless = () => {
    if (isServerless) {
      persistServerlessStore(store);
    }
  };

  // SSE Connected Dashboard Clients
  const sseClients = new Set<Response>();

  function broadcastSseEvent(eventType: string, payload: unknown): void {
    if (isServerless) return;
    const data = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(data);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function requireAgentAuth(req: Request, res: Response, next: NextFunction): void {
    const configuredToken = process.env.RHIZOGUARD_AGENT_TOKEN;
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
    const configuredKey = process.env.RHIZOGUARD_DEVICE_API_KEY;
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

  function requireSessionRole(allowedRoles: UserRole[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
      const verified = verifySessionToken(req.headers.authorization, store.auth.sessionSecret);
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
      res.locals.actorRole = verified.role;
      res.locals.displayName = verified.displayName;
      next();
    };
  }

  function requireSessionOrAgent(allowedRoles: UserRole[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
      const verified = verifySessionToken(req.headers.authorization, store.auth.sessionSecret);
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

      const configuredAgentToken = (process.env.RHIZOGUARD_AGENT_TOKEN ?? '').trim();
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
  app.get('/api/events/stream', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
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

    sseClients.add(res);
    const keepAlive = setInterval(() => {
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
        gpt_astra: capabilities.providers.find((p) => p.id === 'gpt-astra')?.model ?? 'gpt-astra',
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
  app.get('/api/ai/context', (_req: Request, res: Response) => {
    res.json(buildAgentContextPayload(store));
  });

  // Run Ecological Analysis via GPT Astra (OpenAI) or Claude Opus 5.5 (Anthropic)
  app.post('/api/ai/analyze', async (req: Request, res: Response) => {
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
    saveIfServerless();
    res.status(status).json(body);
  });

  // Authentication & Role Hierarchy Endpoints
  app.get('/api/auth/status', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      ...getAuthStatus(store, appEnv),
    });
  });

  app.post('/api/auth/register', (req: Request, res: Response) => {
    const verified = verifySessionToken(req.headers.authorization, store.auth.sessionSecret);
    const actorRole = verified.valid && verified.role === 'ADMIN' ? 'ADMIN' : undefined;
    const result = registerUserAccount(store, req.body, appEnv, actorRole);
    if (result.ok) saveIfServerless();
    res.status(result.status).json(result);
  });

  app.post('/api/auth/setup', (req: Request, res: Response) => {
    const result = claimInitialPasscode(store, req.body, appEnv);
    if (result.ok) saveIfServerless();
    res.status(result.status).json(result);
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    if (typeof body.username === 'string' && body.username.trim().length > 0) {
      const result = authenticateAccountLogin(store, body);
      if (result.ok) saveIfServerless();
      res.status(result.status).json(result);
      return;
    }
    const result = authenticateRoleLogin(store, body, appEnv);
    if (result.ok) saveIfServerless();
    res.status(result.status).json(result);
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const result = recordLogoutAudit(store, req.headers.authorization);
    if (result.logged) {
      saveIfServerless();
      broadcastSseEvent('audit_updated', { entry: result.entry });
    }
    res.json({ ok: true, logged: result.logged, auditLogs: store.auditLogs });
  });

  app.get('/api/auth/accounts', requireSessionRole(['ADMIN']), (_req: Request, res: Response) => {
    res.json({ ok: true, accounts: listRegisteredAccounts(store) });
  });

  app.patch('/api/auth/accounts/:accountId/role', requireSessionRole(['ADMIN']), (req: Request, res: Response) => {
    const accountId = String(req.params.accountId ?? '');
    const result = updateAccountRoleByAdmin(store, accountId, req.body);
    if (result.ok) saveIfServerless();
    res.status(result.status).json(result);
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const verified = verifySessionToken(req.headers.authorization, store.auth.sessionSecret);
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
    const result = updateRangerPasscodeByAdmin(store, req.body, appEnv);
    if (result.ok) saveIfServerless();
    res.status(result.status).json(result);
  });

  // Telemetry State Read & Client Snapshot Sync
  app.get('/api/telemetry/state', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      readings: store.readings,
      captures: store.captures,
      alerts: store.alerts,
      calibration: store.calibration,
      thresholds: store.thresholds,
      auditLogs: store.auditLogs,
      deviceStatus: store.deviceStatus,
      lastSyncedAt: store.lastSyncedAt,
    });
  });

  app.get('/api/telemetry/audit', (_req: Request, res: Response) => {
    res.json({ ok: true, auditLogs: store.auditLogs });
  });

  app.post('/api/telemetry/sync', requireSessionRole(['ADMIN']), (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ ok: false, error: 'Invalid telemetry sync payload.' });
      return;
    }
    if (Array.isArray(body.readings) && body.readings.length > 0) {
      store.readings = body.readings.slice(-96) as typeof store.readings;
    }
    if (Array.isArray(body.captures) && body.captures.length > 0) {
      const incoming = body.captures as typeof store.captures;
      const seen = new Set(incoming.map((c) => c.id));
      const serverOnlyUploads = store.captures.filter(
        (c) => !seen.has(c.id) && Boolean(c.uploaded_by_role)
      );
      store.captures = [...serverOnlyUploads, ...incoming]
        .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
        .slice(0, 60);
    }
    if (Array.isArray(body.alerts)) {
      store.alerts = body.alerts.slice(0, 100) as typeof store.alerts;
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
    if (body.deviceStatus && typeof body.deviceStatus === 'object') {
      store.deviceStatus = body.deviceStatus as typeof store.deviceStatus;
    }
    store.lastSyncedAt = new Date().toISOString();
    saveIfServerless();
    res.json({ ok: true, lastSyncedAt: store.lastSyncedAt });
  });

  // Automatic AI Photo Health Prediction Preview (ADMIN & PERSONNEL Rangers only)
  app.post(
    '/api/captures/analyze-photo',
    requireSessionRole(['ADMIN', 'PERSONNEL']),
    async (req: Request, res: Response) => {
      const result = await predictMangrovePhotoWithAi(store, req.body, appEnv);
      res.status(result.status).json(result);
    }
  );

  // Rhizophora Photo Management: Add (Auto-Predict) / Edit / Remove (ADMIN & PERSONNEL Rangers only)
  app.post(
    '/api/captures/upload',
    requireSessionRole(['ADMIN', 'PERSONNEL']),
    async (req: Request, res: Response) => {
      const actorRole = (res.locals.actorRole as UserRole) ?? 'PERSONNEL';
      const actorName =
        typeof res.locals.displayName === 'string' && res.locals.displayName.trim()
          ? res.locals.displayName.trim()
          : actorRole === 'ADMIN'
            ? 'Site Admin'
            : 'Field Ranger';
      const result = await registerUploadedPlantCapture(store, req.body, actorRole, actorName, appEnv);
      if (!result.ok) {
        res.status(result.status).json(result);
        return;
      }
      saveIfServerless();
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
      saveIfServerless();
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
      const actorRole = (res.locals.actorRole as UserRole) ?? 'PERSONNEL';
      const actorName =
        typeof res.locals.displayName === 'string' && res.locals.displayName.trim()
          ? res.locals.displayName.trim()
          : actorRole === 'ADMIN'
            ? 'Site Admin'
            : 'Field Ranger';
      const result = deleteUploadedPlantCapture(store, captureId, actorRole, actorName);
      if (!result.ok) {
        res.status(result.status).json(result);
        return;
      }
      saveIfServerless();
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
    saveIfServerless();
    broadcastSseEvent('thresholds_updated', { thresholds: result.thresholds });
    res.json({ ok: true, thresholds: result.thresholds, auditLogs: store.auditLogs });
  });

  // Phase 2 Hardware Gateway Ingestion Endpoints (Raspberry Pi 5 -> HTTPS API)
  app.post('/api/ingest/readings', requireDeviceKey, (req: Request, res: Response) => {
    const result = ingestBatchReadings(store, req.body);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    saveIfServerless();
    broadcastSseEvent('readings_ingested', {
      ingestedCount: result.ingestedCount,
      deviceStatus: store.deviceStatus,
      newAlertsCount: result.newAlerts.length,
    });
    res.json(result);
  });

  app.post('/api/ingest/captures', requireDeviceKey, (req: Request, res: Response) => {
    const result = registerCaptureStub(store, req.body);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    saveIfServerless();
    broadcastSseEvent('capture_registered', { capture: result.capture });
    res.json(result);
  });

  app.post('/api/ingest/assessments', requireDeviceKey, (req: Request, res: Response) => {
    const result = recordAiAssessment(store, req.body);
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    saveIfServerless();
    broadcastSseEvent('assessment_recorded', { capture: result.capture });
    res.json(result);
  });

  app.post('/api/ingest/detections', requireDeviceKey, (req: Request, res: Response) => {
    const result = recordDetections(store, req.body);
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    saveIfServerless();
    broadcastSseEvent('detection_recorded', { capture: result.capture, alert: result.alert });
    res.json(result);
  });

  app.post('/api/devices/heartbeat', requireDeviceKey, (req: Request, res: Response) => {
    const result = processHeartbeat(store, req.body);
    saveIfServerless();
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
    saveIfServerless();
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
    saveIfServerless();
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
      saveIfServerless();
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
      saveIfServerless();
      broadcastSseEvent('capture_verified', { captureId, status });
      res.json({ ok: true, capture: target });
    }
  );

  return { app, store, broadcastSseEvent };
}
