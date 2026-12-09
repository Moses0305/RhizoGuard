import type {
  AiAnalysisResult,
  AiCapabilities,
  AiProviderTarget,
  AlertThresholds,
  CalibrationConfig,
  IncidentAlert,
  SensorReading,
  VisionCapture,
} from '../types/telemetry';
import {
  formatHealthStatusLabel,
  getCertaintyLabel,
  getRecommendedAction,
} from '../utils/telemetryLogic';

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
  const isUrgent = Boolean(capture?.human_detected || capture?.physical_damage_detected);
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
    ecological_diagnosis: capture
      ? `On-device ecological summary for ${statusLabel} across ${capture.detections.length} highlighted region(s).`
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
      headers: { 'Content-Type': 'application/json' },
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
}): Promise<void> {
  try {
    await fetch('/api/telemetry/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });
  } catch {
    // Non-blocking background sync for AI agent parity
  }
}

export async function testMcpEndpoint(
  method: 'initialize' | 'tools/list' | 'tools/call',
  params?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const res = await fetch('/api/ai/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method,
      params: params ?? {},
    }),
  });
  return (await res.json()) as Record<string, unknown>;
}
