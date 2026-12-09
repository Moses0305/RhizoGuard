import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  buildAgentContextPayload,
  buildAnthropicToolsSchema,
  buildOpenAiToolsSchema,
  buildOpenApiSpec,
  createInitialServerStore,
  dispatchProviderInference,
  getAiCapabilities,
  handleMcpJsonRpc,
  ingestServerPacket,
  validateAnalyzeInput,
  verifyAgentBearerToken,
} from './src/server/aiBridge.ts';
import type { VerificationStatus } from './src/types/telemetry.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

const store = createInitialServerStore();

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
    station_id: store.readings[store.readings.length - 1]?.station_id ?? 'RHIZO-STN-01',
    last_synced_at: store.lastSyncedAt,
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

// Telemetry State Read & Client Snapshot Sync
app.get('/api/telemetry/state', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    readings: store.readings,
    captures: store.captures,
    alerts: store.alerts,
    calibration: store.calibration,
    thresholds: store.thresholds,
    lastSyncedAt: store.lastSyncedAt,
  });
});

app.post('/api/telemetry/sync', (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, error: 'Invalid telemetry sync payload.' });
    return;
  }
  if (Array.isArray(body.readings) && body.readings.length > 0) {
    store.readings = body.readings.slice(-96) as typeof store.readings;
  }
  if (Array.isArray(body.captures) && body.captures.length > 0) {
    store.captures = body.captures.slice(0, 60) as typeof store.captures;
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
  store.lastSyncedAt = new Date().toISOString();
  res.json({ ok: true, lastSyncedAt: store.lastSyncedAt });
});

// External Hardware / AI Agent Ingestion
app.post('/api/telemetry/ingest', requireAgentAuth, (req: Request, res: Response) => {
  const result = ingestServerPacket(store, req.body);
  if (!result.ok) {
    res.status(400).json({ ok: false, error: result.error });
    return;
  }
  res.json(result);
});

app.post('/api/telemetry/alerts/:alertId/acknowledge', requireAgentAuth, (req: Request, res: Response) => {
  const alertId = String(req.params.alertId ?? '');
  const target = store.alerts.find((a) => a.id === alertId);
  if (!target) {
    res.status(404).json({ ok: false, error: `Alert ${alertId} not found.` });
    return;
  }
  target.acknowledged = true;
  store.lastSyncedAt = new Date().toISOString();
  res.json({ ok: true, alert: target });
});

app.post('/api/telemetry/captures/:captureId/verify', requireAgentAuth, (req: Request, res: Response) => {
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
  store.lastSyncedAt = new Date().toISOString();
  res.json({ ok: true, capture: target });
});

async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RhizoGuard server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
