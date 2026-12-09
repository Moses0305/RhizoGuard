import crypto from 'node:crypto';
import type {
  AiAnalysisResult,
  AiCapabilities,
  AiProviderStatus,
  AiProviderTarget,
  AlertThresholds,
  CalibrationConfig,
  IncidentAlert,
  IngestionPayload,
  SensorReading,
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
  validateIngestionPayload,
} from '../utils/telemetryLogic.ts';
import {
  createSeedAlerts,
  createSeedSensorReadings,
  createSeedVisionCaptures,
  STATION_ID,
  VISION_IMAGE_PATHS,
} from '../services/seedData.ts';

export interface ServerTelemetryStore {
  readings: SensorReading[];
  captures: VisionCapture[];
  alerts: IncidentAlert[];
  calibration: CalibrationConfig;
  thresholds: AlertThresholds;
  lastSyncedAt: string;
}

export function createInitialServerStore(anchorIso = new Date().toISOString()): ServerTelemetryStore {
  return {
    readings: createSeedSensorReadings(anchorIso),
    captures: createSeedVisionCaptures(anchorIso),
    alerts: createSeedAlerts(anchorIso),
    calibration: { ...DEFAULT_CALIBRATION },
    thresholds: {
      ph: { ...DEFAULT_THRESHOLDS.ph },
      salinity_ppt: { ...DEFAULT_THRESHOLDS.salinity_ppt },
      water_temp_c: { ...DEFAULT_THRESHOLDS.water_temp_c },
      water_level_cm: { ...DEFAULT_THRESHOLDS.water_level_cm },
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
  const summary = getSanctuaryHealthSummary(latest, latestCapture, store.alerts, store.thresholds);

  return {
    site_name: 'Tawsan Mangrove Forest Ecopark',
    station_id: latest?.station_id ?? STATION_ID,
    species: 'Rhizophora apiculata',
    generated_at: new Date().toISOString(),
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
    'You are an estuarine mangrove conservation and edge-telemetry specialist assisting Bantay Dagat rangers and LGU MENRO staff monitoring a Rhizophora apiculata restoration site.',
    'Analyze the live ESP32 water telemetry and Raspberry Pi 5 AI vision sighting below and reply ONLY with valid JSON matching this exact schema:',
    '{',
    '  "summary": "1-2 plain-English sentences for field caretakers",',
    '  "ecological_diagnosis": "detailed assessment linking mangrove leaves/roots/threats to water conditions",',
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
  ecological_diagnosis: string;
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
    return {
      summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
      ecological_diagnosis:
        typeof parsed.ecological_diagnosis === 'string' ? parsed.ecological_diagnosis : undefined,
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
    targetCapture?.human_detected ||
      targetCapture?.physical_damage_detected ||
      targetAlert?.severity === 'critical'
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
      ? `${statusText} observed at ${STATION_ID}; brackish water conditions remain balanced (pH ${phVal}, ${salVal} ppt), pointing to localized foliage or early stress.`
      : `Rhizophora apiculata sanctuary is healthy: canopy sightings are normal and water quality sits cleanly in the brackish safe zone (pH ${phVal}, ${salVal} ppt).`;

  const ecologicalDiagnosis = targetCapture
    ? `Raspberry Pi 5 edge vision classified "${statusText}" across ${targetCapture.detections.length} highlighted region(s) (${Math.round(targetCapture.confidence * 100)}% confidence, current LGU status: ${targetCapture.verification_status}).`
    : 'No camera sighting selected; assessment reflects latest ESP32 coastal sensor array.';

  const hydrologyCorrelation = `At capture time, water pH measured ${phVal} (healthy 6.5–8.5), brackish salinity ${salVal} ppt (optimal 15–35 ppt for Rhizophora apiculata), temperature ${tempVal} °C, and tide depth ${tideVal} cm.`;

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
    ecological_diagnosis: ecologicalDiagnosis,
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
        ecological_diagnosis: parsed?.ecological_diagnosis || fallback.ecological_diagnosis,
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
          'You are an estuarine mangrove conservation specialist. Return only valid JSON.',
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
      ecological_diagnosis: parsed?.ecological_diagnosis || fallback.ecological_diagnosis,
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
          summary: 'Run GPT Astra or Claude Opus 5.5 ecological correlation & diagnosis',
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
  const reading: SensorReading = {
    id: `srv-rd-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    station_id: payload.station_id,
    timestamp: payload.timestamp,
    connection_type: payload.connection_type,
    power: payload.power,
    raw: payload.esp32_sensors,
    calibrated,
    calibration_applied: { ...store.calibration },
  };
  store.readings = [...store.readings.slice(-95), reading];

  const newAlerts: IncidentAlert[] = [];
  const violations = evaluateSensorThresholds(calibrated, store.thresholds);
  for (const v of violations) {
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
      human_detected: v.human_detected,
      physical_damage_detected: v.physical_damage_detected,
      detections: v.detections,
      image_url: v.image_url && v.image_url.trim() ? v.image_url : fallbackImg,
      verification_status: 'Unverified',
      sensor_snapshot: calibrated,
    };
    store.captures = [capture, ...store.captures.slice(0, 59)];

    const threatEval = evaluateVisionThreat(v);
    if (threatEval.shouldAlert) {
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
