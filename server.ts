import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  appendAuditLog,
  authenticateAccountLogin,
  authenticateRoleLogin,
  authenticateViewerLogin,
  buildAgentContextPayload,
  buildAnthropicToolsSchema,
  buildOpenAiToolsSchema,
  buildOpenApiSpec,
  claimInitialPasscode,
  createInitialServerStore,
  dispatchProviderInference,
  getAiCapabilities,
  getAuthStatus,
  handleMcpJsonRpc,
  ingestBatchReadings,
  ingestServerPacket,
  listRegisteredAccounts,
  markDeviceOffline,
  processHeartbeat,
  recordAiAssessment,
  recordDetections,
  recordLogoutAudit,
  registerCaptureStub,
  registerUploadedPlantCapture,
  registerUserAccount,
  updateAccountRoleByAdmin,
  updateRangerPasscodeByAdmin,
  updateThresholdsWithAudit,
  validateAnalyzeInput,
  verifyAgentBearerToken,
  verifyDeviceApiKey,
  verifySessionToken,
} from './src/server/aiBridge.ts';
import type { UserRole, VerificationStatus } from './src/types/telemetry.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

const store = createInitialServerStore();

// SSE Connected Dashboard Clients
const sseClients = new Set<Response>();

function broadcastSseEvent(eventType: string, payload: unknown): void {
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
  const host = req.get('host') || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: 'rhizoguard',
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
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(
    `event: connected\ndata: ${JSON.stringify({
      station_id: store.deviceStatus.device_id,
      status: store.deviceStatus.status,
      timestamp: new Date().toISOString(),
    })}\n\n`
  );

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
  res.json(getAiCapabilities(process.env));
});

// OpenAPI 3.1.0 Spec for GPT Astra Actions & OpenAI Agents SDK
app.get('/api/openapi.json', (req: Request, res: Response) => {
  const origin = resolveRequestOrigin(req);
  res.json(buildOpenApiSpec(origin));
});

// Dual Tool Manifest for GPT Astra (OpenAI Tools) & Claude Opus 5.5 (Anthropic Tools + MCP)
app.get('/api/ai/tools', (req: Request, res: Response) => {
  const origin = resolveRequestOrigin(req);
  const capabilities = getAiCapabilities(process.env);
  res.json({
    models: {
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
  const result = await dispatchProviderInference(store, parsed.data, process.env);
  res.json(result);
});

// Model Context Protocol (MCP) JSON-RPC 2.0 Endpoint for Claude Opus 5.5 & MCP Clients
app.post('/api/ai/mcp', requireAgentAuth, (req: Request, res: Response) => {
  const { status, body } = handleMcpJsonRpc(req.body, store);
  res.status(status).json(body);
});

// Authentication & Role Hierarchy Endpoints
app.get('/api/auth/status', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    ...getAuthStatus(store, process.env),
  });
});

app.post('/api/auth/register', (req: Request, res: Response) => {
  const verified = verifySessionToken(req.headers.authorization, store.auth.sessionSecret);
  const actorRole = verified.valid && verified.role === 'ADMIN' ? 'ADMIN' : undefined;
  const result = registerUserAccount(store, req.body, process.env, actorRole);
  res.status(result.status).json(result);
});

app.post('/api/auth/viewer', (req: Request, res: Response) => {
  const result = authenticateViewerLogin(store, req.body, process.env);
  res.status(result.status).json(result);
});

app.post('/api/auth/setup', (req: Request, res: Response) => {
  const result = claimInitialPasscode(store, req.body, process.env);
  res.status(result.status).json(result);
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  if (body.mode === 'viewer') {
    const result = authenticateViewerLogin(store, body, process.env);
    res.status(result.status).json(result);
    return;
  }
  if (typeof body.username === 'string' && body.username.trim().length > 0) {
    const result = authenticateAccountLogin(store, body);
    res.status(result.status).json(result);
    return;
  }
  const result = authenticateRoleLogin(store, body, process.env);
  res.status(result.status).json(result);
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const result = recordLogoutAudit(store, req.headers.authorization);
  if (result.logged) {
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
  const result = updateRangerPasscodeByAdmin(store, req.body, process.env);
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
    // Preserve server-authoritative auth & upload logs while merging client logs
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
  res.json({ ok: true, lastSyncedAt: store.lastSyncedAt });
});

// Rhizophora Photo Upload (ADMIN & PERSONNEL Rangers only; Healthy -> Viewers, Unhealthy -> AI Care Tips)
app.post('/api/captures/upload', requireSessionRole(['ADMIN', 'PERSONNEL']), async (req: Request, res: Response) => {
  const actorRole = (res.locals.actorRole as UserRole) ?? 'PERSONNEL';
  const actorName =
    typeof res.locals.displayName === 'string' && res.locals.displayName.trim()
      ? res.locals.displayName.trim()
      : actorRole === 'ADMIN'
        ? 'Site Admin'
        : 'Field Ranger';
  const result = await registerUploadedPlantCapture(store, req.body, actorRole, actorName, process.env);
  if (!result.ok) {
    res.status(result.status).json(result);
    return;
  }
  broadcastSseEvent('capture_uploaded', { capture: result.capture });
  broadcastSseEvent('audit_updated', {});
  res.status(result.status).json({
    ok: true,
    capture: result.capture,
    aiAnalysis: result.aiAnalysis,
    auditLogs: store.auditLogs,
  });
});

// Thresholds Management (ADMIN only + Audit Log)
app.post('/api/telemetry/thresholds', requireSessionRole(['ADMIN']), (req: Request, res: Response) => {
  const actorRole = (res.locals.actorRole as UserRole) ?? 'ADMIN';
  const result = updateThresholdsWithAudit(store, actorRole, req.body);
  if (!result.ok) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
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
  broadcastSseEvent('capture_registered', { capture: result.capture });
  res.json(result);
});

app.post('/api/ingest/assessments', requireDeviceKey, (req: Request, res: Response) => {
  const result = recordAiAssessment(store, req.body);
  if (!result.ok) {
    res.status(404).json(result);
    return;
  }
  broadcastSseEvent('assessment_recorded', { capture: result.capture });
  res.json(result);
});

app.post('/api/ingest/detections', requireDeviceKey, (req: Request, res: Response) => {
  const result = recordDetections(store, req.body);
  if (!result.ok) {
    res.status(404).json(result);
    return;
  }
  broadcastSseEvent('detection_recorded', { capture: result.capture, alert: result.alert });
  res.json(result);
});

app.post('/api/devices/heartbeat', requireDeviceKey, (req: Request, res: Response) => {
  const result = processHeartbeat(store, req.body);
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
    broadcastSseEvent('capture_verified', { captureId, status });
    res.json({ ok: true, capture: target });
  }
);

async function startServer() {
  if (!isProduction) {
    // HMR & Vite WebSockets are disabled in this hosted environment; serve a lightweight
    // client shim preserving CSS style helpers so @vite/client never opens a failing WebSocket.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style && style.parentNode) {
    style.parentNode.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay extends HTMLElement {}
`);
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  // Periodic missed-heartbeat watchdog when live hardware gateway mode is active
  setInterval(() => {
    if (store.deviceStatus.firmware_mode === 'GATEWAY_READY' && store.deviceStatus.status === 'ONLINE') {
      const elapsedSec = (Date.now() - Date.parse(store.deviceStatus.last_heartbeat_at)) / 1000;
      if (elapsedSec > store.deviceStatus.offline_threshold_seconds) {
        const res = markDeviceOffline(store, 'ADMIN', 'Raspberry Pi 5 gateway missed heartbeat window');
        broadcastSseEvent('device_offline', res);
      }
    }
  }, 15000);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RhizoGuard server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
