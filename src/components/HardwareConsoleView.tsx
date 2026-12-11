import React, { useEffect, useState } from 'react';
import {
  Bot,
  Camera,
  Check,
  Cloud,
  Copy,
  Database,
  KeyRound,
  Play,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sparkles,
  Terminal,
  UserPlus,
  Users,
  Zap,
} from 'lucide-react';
import type { DashboardViewMode } from '../services/dataService';
import {
  type AgentToolsResponse,
  fetchAgentToolsManifest,
  fetchAiCapabilities,
  fetchAuditLogs,
  fetchAuthStatus,
  fetchRegisteredAccounts,
  registerAccount,
  runAiAssessment,
  testMcpEndpoint,
  updateAccountRole,
  updateRangerPasscode,
} from '../services/aiClient';
import type {
  AiAnalysisResult,
  AiCapabilities,
  AiProviderTarget,
  AlertThresholds,
  AuditLogEntry,
  CalibrationConfig,
  CloudIntegrationConfig,
  ConnectionType,
  IngestionPayload,
  MangroveHealthStatus,
  RegisteredAccountSummary,
  StationDeviceStatus,
  UserRole,
} from '../types/telemetry';
import { VISION_IMAGE_PATHS } from '../services/seedData';
import {
  calculateTemperatureCompensatedSalinity,
  formatFullTimestamp,
  formatManilaDateTime,
} from '../utils/telemetryLogic';

interface HardwareConsoleViewProps {
  calibration: CalibrationConfig;
  thresholds: AlertThresholds;
  cloudConfig: CloudIntegrationConfig;
  deviceStatus: StationDeviceStatus;
  auditLogs?: AuditLogEntry[];
  viewMode?: DashboardViewMode;
  userRole: UserRole;
  onUpdateCalibration: (next: CalibrationConfig) => void;
  onUpdateThresholds: (next: AlertThresholds) => void;
  onUpdateCloudConfig: (next: CloudIntegrationConfig) => void;
  onInjectPayload: (payload: IngestionPayload) => Promise<void>;
  onSimulateOffline: () => void;
  onRestoreHeartbeat: () => void;
  onSyncSupabase: () => Promise<void>;
  onResetDemoData: () => void;
  onRefreshAuditLogs?: () => Promise<void> | void;
  onNotifyToast: (title: string, message: string) => void;
}

const SQL_SCHEMA = `-- RhizoGuard Supabase PostgreSQL Schema
create table if not exists public.sensor_readings (
  id uuid primary key default gen_random_uuid(),
  station_id text not null,
  timestamp timestamptz not null default now(),
  connection_type text not null,
  battery_voltage numeric(5,2),
  battery_percent integer,
  solar_charging boolean default true,
  raw_ph numeric(4,2),
  calibrated_ph numeric(4,2),
  ec_ms_cm numeric(6,2),
  salinity_ppt numeric(5,2),
  water_temp_c numeric(5,2),
  water_level_cm numeric(6,1)
);

create table if not exists public.ai_detections (
  id uuid primary key default gen_random_uuid(),
  station_id text not null,
  timestamp timestamptz not null default now(),
  event_type text not null,
  mangrove_status text not null,
  confidence numeric(4,3) not null,
  human_detected boolean default false,
  physical_damage_detected boolean default false,
  detections jsonb default '[]'::jsonb,
  image_url text,
  verification_status text default 'Unverified',
  snapshot_ph numeric(4,2),
  snapshot_salinity_ppt numeric(5,2),
  snapshot_water_temp_c numeric(5,2),
  snapshot_water_level_cm numeric(6,1)
);

create table if not exists public.incident_alerts (
  id uuid primary key default gen_random_uuid(),
  station_id text not null,
  timestamp timestamptz not null default now(),
  source text not null,
  severity text not null,
  title text not null,
  description text,
  acknowledged boolean default false,
  verification_status text default 'Unverified',
  notifications jsonb default '[]'::jsonb
);

-- Enable Row Level Security & allow anon telemetry ingestion/reads for field nodes
alter table public.sensor_readings enable row level security;
alter table public.ai_detections enable row level security;
alter table public.incident_alerts enable row level security;

create policy "Allow anon read/write sensor_readings" on public.sensor_readings for all using (true) with check (true);
create policy "Allow anon read/write ai_detections" on public.ai_detections for all using (true) with check (true);
create policy "Allow anon read/write incident_alerts" on public.incident_alerts for all using (true) with check (true);`;

const SAMPLE_PAYLOAD_JSON = `{
  "station_id": "RHIZO-STN-01",
  "timestamp": "2026-12-10T03:15:00Z",
  "connection_type": "4G_LTE_SIM7600",
  "power": { "battery_voltage": 12.6, "battery_percent": 88, "solar_charging": true },
  "esp32_sensors": { "ph": 7.42, "ec_ms_cm": 38.4, "salinity_ppt": 24.5, "water_temp_c": 28.3, "water_level_cm": 64.2 },
  "rpi5_vision": {
    "event_type": "SCHEDULED_HEALTH_CHECK",
    "mangrove_status": "LEAF_DISCOLORATION",
    "confidence": 0.91,
    "human_detected": false,
    "physical_damage_detected": false,
    "detections": [{ "label": "leaf_discoloration", "confidence": 0.91, "bbox": [120, 85, 340, 290] }],
    "image_url": ""
  }
}`;

export const HardwareConsoleView: React.FC<HardwareConsoleViewProps> = ({
  calibration,
  thresholds,
  cloudConfig,
  deviceStatus,
  auditLogs: propAuditLogs,
  viewMode = 'field',
  userRole,
  onUpdateCalibration,
  onUpdateThresholds,
  onUpdateCloudConfig,
  onInjectPayload,
  onSimulateOffline,
  onRestoreHeartbeat,
  onSyncSupabase,
  onResetDemoData,
  onRefreshAuditLogs,
  onNotifyToast,
}) => {
  const isAdmin = userRole === 'ADMIN';
  // Simulator Sliders State
  const [simPh, setSimPh] = useState(7.38);
  const [simEc, setSimEc] = useState(38.6);
  const [simTemp, setSimTemp] = useState(28.4);
  const [simLevel, setSimLevel] = useState(72.5);
  const [simConn, setSimConn] = useState<ConnectionType>('4G_LTE_SIM7600');
  const [simSolar, setSimSolar] = useState(true);
  const [injecting, setInjecting] = useState(false);

  // Local editable drafts for Calibration & Thresholds
  const [calDraft, setCalDraft] = useState<CalibrationConfig>(calibration);
  const [threshDraft, setThreshDraft] = useState<AlertThresholds>(thresholds);
  const [cloudDraft, setCloudDraft] = useState<CloudIntegrationConfig>(cloudConfig);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [firmwareTab, setFirmwareTab] = useState<'json' | 'esp32' | 'rpi5'>('json');

  // GPT Astra & Claude Opus 5.5 AI Bridge State
  const [aiCaps, setAiCaps] = useState<AiCapabilities | null>(null);
  const [agentManifest, setAgentManifest] = useState<AgentToolsResponse | null>(null);
  const [selectedAiProvider, setSelectedAiProvider] = useState<AiProviderTarget>('gpt-astra');
  const [aiTab, setAiTab] = useState<'gpt-astra' | 'claude-opus' | 'openapi'>('gpt-astra');
  const [aiRunning, setAiRunning] = useState(false);
  const [aiReport, setAiReport] = useState<AiAnalysisResult | null>(null);
  const [mcpPreview, setMcpPreview] = useState<string | null>(null);
  const [rangerPasscodeDraft, setRangerPasscodeDraft] = useState('');
  const [rangerEnvLocked, setRangerEnvLocked] = useState(false);
  const [rangerConfigured, setRangerConfigured] = useState(false);
  const [savingRangerPasscode, setSavingRangerPasscode] = useState(false);
  const [accounts, setAccounts] = useState<RegisteredAccountSummary[]>([]);
  const [newAccName, setNewAccName] = useState('');
  const [newAccUser, setNewAccUser] = useState('');
  const [newAccPass, setNewAccPass] = useState('');
  const [newAccRole, setNewAccRole] = useState<UserRole>('PERSONNEL');
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [updatingRoleId, setUpdatingRoleId] = useState<string | null>(null);
  const [localAuditLogs, setLocalAuditLogs] = useState<AuditLogEntry[]>([]);
  const [authAuditFilter, setAuthAuditFilter] = useState<'ALL' | 'LOGINS' | 'LOGOUTS'>('ALL');
  const [refreshingAudit, setRefreshingAudit] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([
      fetchAiCapabilities(),
      fetchAgentToolsManifest(),
      fetchAuthStatus(),
      isAdmin ? fetchRegisteredAccounts() : Promise.resolve([]),
      isAdmin ? fetchAuditLogs() : Promise.resolve([]),
    ]).then(([caps, manifest, authStatus, loadedAccounts, loadedAudits]) => {
      if (!active) return;
      if (caps) setAiCaps(caps);
      if (manifest) setAgentManifest(manifest);
      setRangerEnvLocked(authStatus.rangerViaEnv);
      setRangerConfigured(authStatus.rangerConfigured);
      setAccounts(loadedAccounts);
      setLocalAuditLogs(loadedAudits);
    });
    return () => {
      active = false;
    };
  }, [isAdmin]);

  const handleRefreshSessionAudits = async () => {
    setRefreshingAudit(true);
    try {
      const [loaded] = await Promise.all([
        fetchAuditLogs(),
        Promise.resolve(onRefreshAuditLogs?.()),
      ]);
      setLocalAuditLogs(loaded);
    } finally {
      setRefreshingAudit(false);
    }
  };

  const mergedAuditLogs = React.useMemo(() => {
    const byId = new Map<string, AuditLogEntry>();
    for (const item of propAuditLogs ?? []) byId.set(item.id, item);
    for (const item of localAuditLogs) byId.set(item.id, item);
    return Array.from(byId.values()).sort(
      (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)
    );
  }, [propAuditLogs, localAuditLogs]);

  const authSessionLogs = React.useMemo(() => {
    const AUTH_ACTIONS = new Set([
      'AUTH_LOGIN',
      'AUTH_REGISTER',
      'AUTH_LOGOUT',
    ]);
    return mergedAuditLogs.filter((entry) => {
      if (!AUTH_ACTIONS.has(entry.action)) return false;
      if (authAuditFilter === 'LOGINS') {
        return entry.action !== 'AUTH_LOGOUT';
      }
      if (authAuditFilter === 'LOGOUTS') {
        return entry.action === 'AUTH_LOGOUT';
      }
      return true;
    });
  }, [mergedAuditLogs, authAuditFilter]);

  const handleCreateTeamAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setCreatingAccount(true);
    try {
      const res = await registerAccount({
        displayName: newAccName.trim(),
        username: newAccUser.trim(),
        password: newAccPass,
        role: newAccRole,
      });
      if (!res.ok) {
        onNotifyToast('Unable to Create Account', res.error ?? 'Check form fields and try again.');
        return;
      }
      setNewAccName('');
      setNewAccUser('');
      setNewAccPass('');
      const refreshed = await fetchRegisteredAccounts();
      setAccounts(refreshed);
      onNotifyToast(
        'Team Account Created',
        `${res.account?.displayName ?? 'User'} (${res.account?.role ?? newAccRole}) can now log in.`
      );
    } finally {
      setCreatingAccount(false);
    }
  };

  const handleRoleChange = async (accountId: string, nextRole: UserRole) => {
    if (!isAdmin) return;
    setUpdatingRoleId(accountId);
    try {
      const res = await updateAccountRole(accountId, nextRole);
      if (!res.ok || !res.account) {
        onNotifyToast('Role Update Failed', res.error ?? 'Unable to update role.');
        return;
      }
      setAccounts((prev) => prev.map((a) => (a.id === accountId ? res.account! : a)));
      onNotifyToast('Role Updated', `${res.account.displayName} is now ${res.account.role}.`);
    } finally {
      setUpdatingRoleId(null);
    }
  };

  const handleSaveRangerPasscode = async () => {
    const trimmed = rangerPasscodeDraft.trim();
    if (trimmed.length < 6) {
      onNotifyToast('Invalid Passcode', 'Ranger passcode must be at least 6 characters.');
      return;
    }
    setSavingRangerPasscode(true);
    try {
      const res = await updateRangerPasscode(trimmed);
      if (!res.ok) {
        onNotifyToast('Unable to Update Passcode', res.error ?? 'Check your Admin session.');
        return;
      }
      setRangerPasscodeDraft('');
      setRangerConfigured(true);
      onNotifyToast('Ranger Passcode Saved', 'Bantay Dagat / MENRO Rangers can now sign in with the new passcode.');
    } finally {
      setSavingRangerPasscode(false);
    }
  };

  const handleRunSiteAssessment = async () => {
    setAiRunning(true);
    try {
      const res = await runAiAssessment({ provider: selectedAiProvider });
      setAiReport(res);
      const label =
        res.provider === 'gemini-4-hydrogen'
          ? 'Gemini 4 Hydrogen'
          : res.provider === 'claude-opus-5.5'
            ? 'Claude Opus 5.5'
            : 'GPT Astra';
      onNotifyToast(
        'AI Assessment Ready',
        `${label} (${res.model}) completed site synthesis.`
      );
    } catch (err) {
      onNotifyToast(
        'AI Assessment Error',
        err instanceof Error ? err.message : 'Unable to contact server AI bridge.'
      );
    } finally {
      setAiRunning(false);
    }
  };

  const handleTestMcpTools = async () => {
    try {
      const res = await testMcpEndpoint('tools/list');
      setMcpPreview(JSON.stringify(res, null, 2));
      onNotifyToast('MCP Endpoint Verified', 'JSON-RPC tools/list responded from /api/ai/mcp.');
    } catch {
      onNotifyToast('MCP Test Failed', 'Could not reach /api/ai/mcp.');
    }
  };

  const compSalinity = calculateTemperatureCompensatedSalinity(simEc, simTemp).salinityPpt;

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
      onNotifyToast('Copied to Clipboard', 'Schema or payload snippet copied.');
    } catch {
      onNotifyToast('Clipboard Unavailable', 'Please select and copy the text manually.');
    }
  };

  const triggerSensorPacket = async (overrides?: {
    ph?: number;
    ec?: number;
    temp?: number;
    level?: number;
  }) => {
    setInjecting(true);
    const ph = overrides?.ph ?? simPh;
    const ec = overrides?.ec ?? simEc;
    const temp = overrides?.temp ?? simTemp;
    const level = overrides?.level ?? simLevel;
    const sal = calculateTemperatureCompensatedSalinity(ec, temp).salinityPpt;

    await onInjectPayload({
      station_id: 'RHIZO-STN-01',
      timestamp: new Date().toISOString(),
      connection_type: simConn,
      power: {
        battery_voltage: simSolar ? 12.74 : 12.18,
        battery_percent: simSolar ? 91 : 76,
        solar_charging: simSolar,
      },
      esp32_sensors: {
        ph,
        ec_ms_cm: ec,
        salinity_ppt: sal,
        water_temp_c: temp,
        water_level_cm: level,
      },
    });
    setInjecting(false);
  };

  const triggerVisionEvent = async (status: MangroveHealthStatus) => {
    setInjecting(true);
    const baseSensors = {
      ph: simPh,
      ec_ms_cm: simEc,
      salinity_ppt: compSalinity,
      water_temp_c: simTemp,
      water_level_cm: simLevel,
    };

    const configs: Record<
      MangroveHealthStatus,
      NonNullable<IngestionPayload['rpi5_vision']>
    > = {
      HEALTHY: {
        event_type: 'SCHEDULED_HEALTH_CHECK',
        mangrove_status: 'HEALTHY',
        confidence: 0.96,
        human_detected: false,
        physical_damage_detected: false,
        detections: [
          { label: 'healthy_canopy', confidence: 0.96, bbox: [200, 10, 630, 265] },
          { label: 'prop_root_network', confidence: 0.92, bbox: [185, 220, 630, 465] },
        ],
        image_url: VISION_IMAGE_PATHS.HEALTHY,
      },
      LEAF_DISCOLORATION: {
        event_type: 'SCHEDULED_HEALTH_CHECK',
        mangrove_status: 'LEAF_DISCOLORATION',
        confidence: 0.91,
        human_detected: false,
        physical_damage_detected: false,
        detections: [
          { label: 'leaf_discoloration', confidence: 0.91, bbox: [175, 125, 475, 360] },
        ],
        image_url: VISION_IMAGE_PATHS.LEAF_DISCOLORATION,
      },
      HUMAN_PRESENCE: {
        event_type: 'MOTION_TRIGGER_INTRUSION',
        mangrove_status: 'HUMAN_PRESENCE',
        confidence: 0.95,
        human_detected: true,
        physical_damage_detected: false,
        detections: [
          { label: 'human_presence', confidence: 0.95, bbox: [190, 140, 300, 315] },
          { label: 'cutting_tool_detected', confidence: 0.86, bbox: [255, 222, 308, 296] },
        ],
        image_url: VISION_IMAGE_PATHS.HUMAN_PRESENCE,
      },
      PHYSICAL_DAMAGE: {
        event_type: 'STRUCTURAL_ANOMALY_SCAN',
        mangrove_status: 'PHYSICAL_DAMAGE',
        confidence: 0.9,
        human_detected: false,
        physical_damage_detected: true,
        detections: [
          { label: 'broken_branch', confidence: 0.9, bbox: [270, 130, 465, 260] },
          { label: 'damaged_prop_root', confidence: 0.85, bbox: [160, 240, 505, 405] },
        ],
        image_url: VISION_IMAGE_PATHS.PHYSICAL_DAMAGE,
      },
      LEAF_LOSS: {
        event_type: 'CANOPY_DENSITY_SURVEY',
        mangrove_status: 'LEAF_LOSS',
        confidence: 0.87,
        human_detected: false,
        physical_damage_detected: false,
        detections: [{ label: 'leaf_loss', confidence: 0.87, bbox: [140, 30, 580, 355] }],
        image_url: VISION_IMAGE_PATHS.LEAF_LOSS,
      },
      CANOPY_CHANGE: {
        event_type: 'CANOPY_DENSITY_SURVEY',
        mangrove_status: 'CANOPY_CHANGE',
        confidence: 0.86,
        human_detected: false,
        physical_damage_detected: false,
        detections: [{ label: 'canopy_change', confidence: 0.86, bbox: [140, 30, 580, 355] }],
        image_url: VISION_IMAGE_PATHS.LEAF_LOSS,
      },
    };

    await onInjectPayload({
      station_id: 'RHIZO-STN-01',
      timestamp: new Date().toISOString(),
      connection_type: simConn,
      power: {
        battery_voltage: simSolar ? 12.74 : 12.18,
        battery_percent: simSolar ? 91 : 76,
        solar_charging: simSolar,
      },
      esp32_sensors: baseSensors,
      rpi5_vision: configs[status],
    });
    setInjecting(false);
  };

  const esp32Snippet = `// ESP32 DevKit V1 -> Local MQTT Broker on Raspberry Pi 5 (Never talks to cloud directly)
// Pin Map: DS18B20 -> GPIO 4 (4.7k pull-up) | JSN-SR04T -> TRIG GPIO 18 / ECHO GPIO 19 (3.3V divider)
// Analog pH & TDS/EC -> ADS1115 I2C (SDA GPIO 21 / SCL GPIO 22) for 5V sensor safety
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>

void publishToPiGateway(PubSubClient& mqtt, float ph, float ec, float salinity, float tempC, float levelCm) {
  StaticJsonDocument<320> doc;
  doc["station_id"] = "RHIZO-STN-01";
  doc["ph"] = ph;
  doc["ec_ms_cm"] = ec;
  doc["salinity_ppt"] = salinity;
  doc["water_temp_c"] = tempC;
  doc["water_level_cm"] = levelCm;
  char payload[320];
  serializeJson(doc, payload);
  mqtt.publish("rhizoguard/station01/sensors", payload);
}`;

  const rpi5Snippet = `# Raspberry Pi 5 Gateway (Python) — MQTT Subscriber + SQLite Offline Queue + HTTPS Batch Upload
import sqlite3, json, requests, uuid

API_BASE = "${typeof window !== 'undefined' ? window.location.origin : 'https://rhizoguard.example.com'}"
DEVICE_KEY = "YOUR_RHIZOGUARD_DEVICE_API_KEY"

def flush_sqlite_queue(conn):
    rows = conn.execute("SELECT id, payload_json FROM pending_readings ORDER BY id LIMIT 50").fetchall()
    if not rows:
        return
    batch = [json.loads(r[1]) for r in rows]
    res = requests.post(
        f"{API_BASE}/api/ingest/readings",
        json={"station_id": "RHIZO-STN-01", "readings": batch},
        headers={"x-device-api-key": DEVICE_KEY},
        timeout=10,
    )
    if res.ok:
        conn.executemany("DELETE FROM pending_readings WHERE id = ?", [(r[0],) for r in rows])
        conn.commit()`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
            {viewMode === 'engineer'
              ? 'Device & Setup — Mock Simulator, Calibration & Gateway Console'
              : 'Device & Setup'}
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {viewMode === 'engineer'
              ? 'Mock presentation mode (no hardware attached yet). Test ESP32 + RPi 5 gateway contracts, literature-backed thresholds, and AI bridges.'
              : 'Run scripted mangrove scenarios, adjust sensor calibration, or prepare your station gateway.'}
          </p>
        </div>

        <button
          type="button"
          disabled={!isAdmin}
          onClick={onResetDemoData}
          className="inline-flex items-center gap-2 rounded-xl border border-emerald-900/15 dark:border-teal-400/25 bg-white/80 dark:bg-[#0E262E]/80 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-teal-950/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors self-start sm:self-auto whitespace-nowrap"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset Baseline Telemetry
        </button>
      </div>

      {/* Presentation Mode + Role Lock Banner */}
      <div className="rounded-2xl estuarine-glass p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 px-2.5 py-0.5 text-[11px] font-mono font-semibold text-cyan-700 dark:text-cyan-300">
              MOCK PRESENTATION MODE (NO HARDWARE CONNECTED)
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-mono font-semibold border ${
                deviceStatus.status === 'ONLINE'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
              }`}
            >
              Gateway: {deviceStatus.status}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Architecture ready for future hardware: <strong>ESP32 Sensors → Local MQTT → Raspberry Pi 5 Gateway (Offline SQLite + AI) → HTTPS API</strong> · Last heartbeat {formatFullTimestamp(deviceStatus.last_heartbeat_at)} (Asia/Manila)
          </p>
        </div>

        {!isAdmin && (
          <span className="rounded-xl bg-amber-500/15 border border-amber-500/30 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-200 shrink-0">
            Role: {userRole} (Admin required to edit settings or inject scenarios)
          </span>
        )}
      </div>

      {/* Top Row: Simulator & Calibration/Thresholds */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Interactive Hardware Simulator */}
        <section className="xl:col-span-6 rounded-2xl estuarine-glass p-5 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Zap className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Interactive Hardware Simulator
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Simulate ESP32 packets & RPi 5 AI events for increment testing
                </p>
              </div>
            </div>
          </div>

          {/* Sliders */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="sim-ph" className="font-medium text-slate-700 dark:text-slate-300">
                  Raw Water pH
                </label>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {simPh.toFixed(2)} pH
                </span>
              </div>
              <input
                id="sim-ph"
                type="range"
                disabled={!isAdmin}
                min="4.0"
                max="10.0"
                step="0.05"
                value={simPh}
                onChange={(e) => setSimPh(Number(e.target.value))}
                className="w-full accent-emerald-500 disabled:opacity-50"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="sim-ec" className="font-medium text-slate-700 dark:text-slate-300">
                  EC (Comp. {compSalinity.toFixed(1)} ppt)
                </label>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {simEc.toFixed(1)} mS/cm
                </span>
              </div>
              <input
                id="sim-ec"
                type="range"
                disabled={!isAdmin}
                min="5.0"
                max="65.0"
                step="0.5"
                value={simEc}
                onChange={(e) => setSimEc(Number(e.target.value))}
                className="w-full accent-cyan-500 disabled:opacity-50"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="sim-temp" className="font-medium text-slate-700 dark:text-slate-300">
                  Water Temp (DS18B20)
                </label>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {simTemp.toFixed(1)} °C
                </span>
              </div>
              <input
                id="sim-temp"
                type="range"
                disabled={!isAdmin}
                min="18.0"
                max="38.0"
                step="0.2"
                value={simTemp}
                onChange={(e) => setSimTemp(Number(e.target.value))}
                className="w-full accent-amber-500 disabled:opacity-50"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <label htmlFor="sim-level" className="font-medium text-slate-700 dark:text-slate-300">
                  Water Level (JSN-SR04T)
                </label>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {simLevel.toFixed(1)} cm
                </span>
              </div>
              <input
                id="sim-level"
                type="range"
                disabled={!isAdmin}
                min="10"
                max="170"
                step="1"
                value={simLevel}
                onChange={(e) => setSimLevel(Number(e.target.value))}
                className="w-full accent-sky-500 disabled:opacity-50"
              />
            </div>
          </div>

          {/* Uplink & Solar Options + Inject Button */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200/80 dark:border-teal-400/10">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                <span>Uplink:</span>
                <select
                  disabled={!isAdmin}
                  value={simConn}
                  onChange={(e) => setSimConn(e.target.value as ConnectionType)}
                  className="rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-2 py-1 font-mono text-xs disabled:opacity-60"
                >
                  <option value="4G_LTE_SIM7600">4G LTE SIM7600</option>
                  <option value="WIFI">Wi-Fi</option>
                </select>
              </label>

              <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={simSolar}
                  onChange={(e) => setSimSolar(e.target.checked)}
                  className="rounded accent-emerald-500 disabled:opacity-50"
                />
                <span>Solar Charging</span>
              </label>
            </div>

            <button
              type="button"
              disabled={injecting || !isAdmin}
              onClick={() => void triggerSensorPacket()}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <Play className="h-3.5 w-3.5" />
              Inject ESP32 Packet
            </button>
          </div>

          {/* Quick Scenario Triggers */}
          <div className="space-y-3 pt-2 border-t border-slate-200/80 dark:border-teal-400/10">
            <div>
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-2">
                Scripted Demo Scenarios — Water &amp; Device Heartbeat
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() =>
                    void triggerSensorPacket({ ph: 7.45, ec: 38.2, temp: 28.1, level: 74.0 })
                  }
                  className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 transition-colors"
                >
                  Normal Tide
                </button>
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() =>
                    void triggerSensorPacket({ ph: 5.45, ec: 34.0, temp: 27.9, level: 61.5 })
                  }
                  className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 transition-colors"
                >
                  pH Drops (5.45)
                </button>
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() =>
                    void triggerSensorPacket({ ph: 7.62, ec: 63.5, temp: 31.2, level: 108.0 })
                  }
                  className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-50 transition-colors"
                >
                  Salinity Spike (&gt;38 ppt)
                </button>
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={onSimulateOffline}
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 transition-colors"
                >
                  Device Goes Offline
                </button>
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={onRestoreHeartbeat}
                  className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 transition-colors"
                >
                  Restore Heartbeat
                </button>
              </div>
            </div>

            <div>
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-2">
                Scripted Demo Scenarios — RPi 5 Visual Indicators
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => void triggerVisionEvent('HEALTHY')}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 transition-colors"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Healthy Canopy
                </button>
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => void triggerVisionEvent('LEAF_DISCOLORATION')}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 transition-colors"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Leaf Discoloration (Indicator)
                </button>
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => void triggerVisionEvent('HUMAN_PRESENCE')}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-xs font-medium text-cyan-800 dark:text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 transition-colors"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Person Enters (Observation)
                </button>
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => void triggerVisionEvent('PHYSICAL_DAMAGE')}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-50 transition-colors"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Broken Branch / Root Damage
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Calibration Offsets & Alert Thresholds */}
        <section className="xl:col-span-6 rounded-2xl estuarine-glass p-5 space-y-5">
          <div className="flex items-center gap-2.5">
            <Sliders className="h-5 w-5 text-cyan-600 dark:text-cyan-400" />
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Probe Calibration & Alert Thresholds
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Offsets recalculate live KPI & chart values immediately (persisted in localStorage)
              </p>
            </div>
          </div>

          {/* Calibration Offsets */}
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">
              Sensor Calibration Offsets (+ / -)
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="cal-ph"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  pH Probe Offset
                </label>
                <input
                  id="cal-ph"
                  type="number"
                  disabled={!isAdmin}
                  step="0.05"
                  min="-3"
                  max="3"
                  value={calDraft.ph_offset}
                  onChange={(e) =>
                    setCalDraft({ ...calDraft, ph_offset: Number(e.target.value) || 0 })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="cal-sal"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Salinity Offset (ppt)
                </label>
                <input
                  id="cal-sal"
                  type="number"
                  disabled={!isAdmin}
                  step="0.1"
                  min="-15"
                  max="15"
                  value={calDraft.salinity_offset_ppt}
                  onChange={(e) =>
                    setCalDraft({
                      ...calDraft,
                      salinity_offset_ppt: Number(e.target.value) || 0,
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="cal-ec"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  EC Offset (mS/cm)
                </label>
                <input
                  id="cal-ec"
                  type="number"
                  disabled={!isAdmin}
                  step="0.2"
                  min="-20"
                  max="20"
                  value={calDraft.ec_offset_ms_cm}
                  onChange={(e) =>
                    setCalDraft({
                      ...calDraft,
                      ec_offset_ms_cm: Number(e.target.value) || 0,
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60"
                />
              </div>
            </div>
          </div>

          {/* Min/Max Alert Thresholds + Literature/Expert Sources */}
          <div className="pt-3 border-t border-slate-200/80 dark:border-teal-400/10">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">
              Automated Alert Thresholds (Min / Max &amp; Literature Source)
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {(
                [
                  { key: 'ph', label: 'Water pH', step: '0.1' },
                  { key: 'salinity_ppt', label: 'Salinity (ppt)', step: '0.5' },
                  { key: 'water_temp_c', label: 'Water Temp (°C)', step: '0.5' },
                  { key: 'water_level_cm', label: 'Water Level (cm)', step: '1' },
                ] as const
              ).map((item) => (
                <div
                  key={item.key}
                  className="rounded-xl border border-slate-200 dark:border-teal-400/15 p-3 space-y-2"
                >
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 block">
                    {item.label}
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] font-mono text-slate-500 dark:text-slate-400 mb-0.5">
                        Min
                      </label>
                      <input
                        type="number"
                        disabled={!isAdmin}
                        step={item.step}
                        value={threshDraft[item.key].min}
                        onChange={(e) =>
                          setThreshDraft({
                            ...threshDraft,
                            [item.key]: {
                              ...threshDraft[item.key],
                              min: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-2.5 py-1.5 font-mono text-xs disabled:opacity-60"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-mono text-slate-500 dark:text-slate-400 mb-0.5">
                        Max
                      </label>
                      <input
                        type="number"
                        disabled={!isAdmin}
                        step={item.step}
                        value={threshDraft[item.key].max}
                        onChange={(e) =>
                          setThreshDraft({
                            ...threshDraft,
                            [item.key]: {
                              ...threshDraft[item.key],
                              max: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-2.5 py-1.5 font-mono text-xs disabled:opacity-60"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono text-slate-500 dark:text-slate-400 mb-0.5">
                      Literature / Expert Reference
                    </label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={threshDraft[item.key].source}
                      onChange={(e) =>
                        setThreshDraft({
                          ...threshDraft,
                          [item.key]: {
                            ...threshDraft[item.key],
                            source: e.target.value,
                          },
                        })
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-2.5 py-1.5 text-[11px] disabled:opacity-60"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={!isAdmin}
              onClick={() => {
                onUpdateCalibration(calDraft);
                onUpdateThresholds(threshDraft);
                onNotifyToast(
                  'Calibration Applied',
                  `Offsets (pH ${calDraft.ph_offset >= 0 ? '+' : ''}${calDraft.ph_offset}, Sal ${calDraft.salinity_offset_ppt >= 0 ? '+' : ''}${calDraft.salinity_offset_ppt} ppt) and literature-backed thresholds saved.`
                );
              }}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              Apply Calibration &amp; Thresholds
            </button>
          </div>
        </section>
      </div>

      {/* Cloud Backend Integration & Firmware Schemas */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <section className="xl:col-span-5 rounded-2xl estuarine-glass p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <Cloud className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Supabase & LGU Webhook Integration
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Switch from Simulation Mode to Live Cloud Hardware Telemetry
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label
                htmlFor="sb-url"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Supabase Project URL
              </label>
              <input
                id="sb-url"
                type="url"
                disabled={!isAdmin}
                value={cloudDraft.supabaseUrl}
                onChange={(e) =>
                  setCloudDraft({ ...cloudDraft, supabaseUrl: e.target.value })
                }
                placeholder="https://xyzcompany.supabase.co"
                className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor="sb-key"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Supabase Anon Key
              </label>
              <input
                id="sb-key"
                type="password"
                disabled={!isAdmin}
                value={cloudDraft.supabaseAnonKey}
                onChange={(e) =>
                  setCloudDraft({ ...cloudDraft, supabaseAnonKey: e.target.value })
                }
                placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor="lgu-webhook"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                LGU Webhook URL (SMS / Email / Discord / Slack Bridge)
              </label>
              <input
                id="lgu-webhook"
                type="url"
                disabled={!isAdmin}
                value={cloudDraft.lguWebhookUrl}
                onChange={(e) =>
                  setCloudDraft({ ...cloudDraft, lguWebhookUrl: e.target.value })
                }
                placeholder="https://hooks.example.org/lgu-menro-alert"
                className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor="lgu-desk"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Designated LGU Personnel / Desk
              </label>
              <input
                id="lgu-desk"
                type="text"
                disabled={!isAdmin}
                value={cloudDraft.lguRecipientLabel}
                onChange={(e) =>
                  setCloudDraft({ ...cloudDraft, lguRecipientLabel: e.target.value })
                }
                className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60"
              />
            </div>

            <div className="pt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!isAdmin}
                onClick={() => {
                  const hasSb =
                    cloudDraft.supabaseUrl.trim().startsWith('https://') &&
                    cloudDraft.supabaseAnonKey.trim().length >= 20;
                  const nextMode = hasSb ? 'LIVE_CLOUD' : 'SIMULATION';
                  const updated = { ...cloudDraft, mode: nextMode as 'SIMULATION' | 'LIVE_CLOUD' };
                  setCloudDraft(updated);
                  onUpdateCloudConfig(updated);
                  onNotifyToast(
                    hasSb ? 'Live Cloud Mode Enabled' : 'Configuration Saved',
                    hasSb
                      ? 'Supabase endpoint active. Telemetry syncs automatically.'
                      : 'Saved LGU settings in Simulation Mode (enter Supabase URL & Key for Live Cloud).'
                  );
                }}
                className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Save & Activate Mode
              </button>

              <button
                type="button"
                disabled={!isAdmin}
                onClick={() => void onSyncSupabase()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-teal-400/25 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Pull Live Telemetry
              </button>

              {cloudConfig.mode === 'LIVE_CLOUD' && (
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => {
                    const reverted = { ...cloudDraft, mode: 'SIMULATION' as const };
                    setCloudDraft(reverted);
                    onUpdateCloudConfig(reverted);
                    onNotifyToast('Simulation Mode Active', 'Switched back to local coastal telemetry.');
                  }}
                  className="text-xs font-medium text-amber-600 dark:text-amber-400 underline ml-1 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Revert to Simulation
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Copy-Ready SQL Schema & JSON Payload / Firmware Reference */}
        <section className="xl:col-span-7 rounded-2xl estuarine-glass p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Database className="h-5 w-5 text-cyan-600 dark:text-cyan-400" />
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Database SQL & Firmware Payload Schemas
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Run the SQL schema in Supabase SQL Editor, then flash ESP32 & RPi 5 scripts
                </p>
              </div>
            </div>

            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 dark:bg-[#061217] p-1 border border-slate-300/80 dark:border-teal-400/15">
              {(
                [
                  { id: 'json', label: 'JSON Schema' },
                  { id: 'esp32', label: 'ESP32 C++' },
                  { id: 'rpi5', label: 'RPi 5 Python' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setFirmwareTab(t.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    firmwareTab === t.id
                      ? 'bg-white dark:bg-emerald-600 text-slate-900 dark:text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* SQL Schema Block */}
            <div className="rounded-xl border border-slate-200 dark:border-teal-400/15 bg-slate-950 text-slate-100 overflow-hidden flex flex-col">
              <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-800 bg-slate-900/90">
                <span className="text-xs font-mono text-teal-300 flex items-center gap-1.5">
                  <Database className="h-3.5 w-3.5" />
                  supabase_schema.sql
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy('sql', SQL_SCHEMA)}
                  className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white"
                >
                  {copiedId === 'sql' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy SQL
                </button>
              </div>
              <pre className="p-3.5 text-[11px] font-mono leading-relaxed overflow-x-auto max-h-[240px]">
                {SQL_SCHEMA}
              </pre>
            </div>

            {/* Firmware / JSON Block */}
            <div className="rounded-xl border border-slate-200 dark:border-teal-400/15 bg-slate-950 text-slate-100 overflow-hidden flex flex-col">
              <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-800 bg-slate-900/90">
                <span className="text-xs font-mono text-cyan-300 flex items-center gap-1.5">
                  <Terminal className="h-3.5 w-3.5" />
                  {firmwareTab === 'json'
                    ? 'ingestion_payload.json'
                    : firmwareTab === 'esp32'
                      ? 'esp32_telemetry.ino'
                      : 'rpi5_vision_agent.py'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void handleCopy(
                      'fw',
                      firmwareTab === 'json'
                        ? SAMPLE_PAYLOAD_JSON
                        : firmwareTab === 'esp32'
                          ? esp32Snippet
                          : rpi5Snippet
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white"
                >
                  {copiedId === 'fw' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy Code
                </button>
              </div>
              <pre className="p-3.5 text-[11px] font-mono leading-relaxed overflow-x-auto max-h-[240px]">
                {firmwareTab === 'json'
                  ? SAMPLE_PAYLOAD_JSON
                  : firmwareTab === 'esp32'
                    ? esp32Snippet
                    : rpi5Snippet}
              </pre>
            </div>
          </div>
        </section>
      </div>

      {/* AI Agent & Model Integration Bridge (GPT Astra & Claude Opus 5.5) */}
      <section className="rounded-2xl estuarine-glass p-5 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                AI Model &amp; Agent Integration (GPT Astra &amp; Claude Opus 5.5)
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Connect external AI models via server-side API proxy, OpenAPI 3.1 Actions, or Model Context Protocol (MCP). Configure <code className="font-mono">OPENAI_API_KEY</code> or <code className="font-mono">ANTHROPIC_API_KEY</code> in server environment Secrets.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {(aiCaps?.providers ?? [
              { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', model: 'gemini-4-hydrogen', configured: false },
              { id: 'gpt-astra', label: 'GPT Astra', model: 'gpt-astra', configured: false },
              { id: 'claude-opus-5.5', label: 'Claude Opus 5.5', model: 'claude-opus-5-5', configured: false },
            ]).map((prov) => (
              <span
                key={prov.id}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold border whitespace-nowrap ${
                  prov.configured
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : 'bg-teal-500/10 text-teal-800 dark:text-teal-200 border-teal-500/25'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    prov.configured ? 'bg-emerald-500' : 'bg-teal-400'
                  }`}
                />
                {prov.label}: {prov.configured ? 'Env Connected' : 'Ready (Standby)'}
              </span>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left: Live Site Assessment Runner */}
          <div className="xl:col-span-5 rounded-xl border border-emerald-900/10 dark:border-teal-400/15 bg-white/70 dark:bg-[#07171C]/80 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Test Live Diagnostic Proxy
              </span>
              <div
                role="group"
                aria-label="Target AI model"
                className="inline-flex items-center rounded-lg border border-slate-300 dark:border-teal-400/20 bg-white dark:bg-[#0E262E] p-0.5"
              >
                {(
                  [
                    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
                    { id: 'gpt-astra', label: 'GPT Astra' },
                    { id: 'claude-opus-5.5', label: 'Claude Opus 5.5' },
                    { id: 'auto', label: 'Auto' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedAiProvider(item.id)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      selectedAiProvider === item.id
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={aiRunning}
                onClick={() => void handleRunSiteAssessment()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60 transition-colors whitespace-nowrap"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                {aiRunning ? 'Running Assessment...' : 'Run Site Assessment'}
              </button>

              <button
                type="button"
                onClick={() => void handleTestMcpTools()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-teal-400/25 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/60 transition-colors whitespace-nowrap"
              >
                <Terminal className="h-3.5 w-3.5 shrink-0" />
                Test MCP tools/list
              </button>
            </div>

            {aiReport ? (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                    {aiReport.provider === 'gemini-4-hydrogen'
                      ? 'Gemini 4 Hydrogen'
                      : aiReport.provider === 'claude-opus-5.5'
                        ? 'Claude Opus 5.5'
                        : 'GPT Astra'}{' '}
                    · {aiReport.model}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {aiReport.mode === 'live_ai' ? `Live · ${aiReport.latency_ms} ms` : 'Built-in Synthesis'}
                  </span>
                </div>
                <p className="font-medium text-slate-900 dark:text-slate-100 leading-relaxed">
                  {aiReport.summary}
                </p>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  {aiReport.visual_indicator_summary}
                </p>
                <ul className="list-disc pl-4 space-y-1 text-slate-700 dark:text-slate-200">
                  {aiReport.recommended_actions.map((act, idx) => (
                    <li key={idx}>{act}</li>
                  ))}
                </ul>
                {aiReport.status_note && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                    {aiReport.status_note}
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-teal-400/20 p-3.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Click <strong>Run Site Assessment</strong> to inspect the live hydrology &amp; vision synthesis from <code className="font-mono">/api/ai/analyze</code>, or click <strong>Test MCP tools/list</strong> to verify Claude Opus 5.5 &amp; GPT Astra tool definitions.
              </div>
            )}

            {mcpPreview && (
              <pre className="rounded-xl bg-slate-950 text-emerald-300 p-3 text-[11px] font-mono overflow-x-auto max-h-44">
                {mcpPreview}
              </pre>
            )}
          </div>

          {/* Right: Copy-Ready Agent Integration Manifests */}
          <div className="xl:col-span-7 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 dark:bg-[#061217] p-1 border border-slate-300/80 dark:border-teal-400/15">
                {(
                  [
                    { id: 'gpt-astra', label: 'GPT Astra Tools' },
                    { id: 'claude-opus', label: 'Claude Opus 5.5 / MCP' },
                    { id: 'openapi', label: 'OpenAPI 3.1' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setAiTab(t.id)}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      aiTab === t.id
                        ? 'bg-white dark:bg-emerald-600 text-slate-900 dark:text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  const snippet =
                    aiTab === 'gpt-astra'
                      ? JSON.stringify(
                          {
                            model: agentManifest?.models.gpt_astra ?? 'gpt-astra',
                            tools: agentManifest?.openai_tools ?? [],
                          },
                          null,
                          2
                        )
                      : aiTab === 'claude-opus'
                        ? JSON.stringify(
                            {
                              model: agentManifest?.models.claude_opus_5_5 ?? 'claude-opus-5-5',
                              mcp: agentManifest?.mcp ?? { endpoint: '/api/ai/mcp' },
                              tools: agentManifest?.anthropic_tools ?? [],
                            },
                            null,
                            2
                          )
                        : `${window.location.origin}/api/openapi.json`;
                  void handleCopy('ai-manifest', snippet);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-teal-400/25 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/60 whitespace-nowrap"
              >
                {copiedId === 'ai-manifest' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                Copy Integration Config
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-teal-400/15 bg-slate-950 text-slate-100 overflow-hidden">
              <div className="flex items-center justify-between px-3.5 py-2 border-b border-slate-800 bg-slate-900/90 text-xs font-mono text-emerald-300">
                <span>
                  {aiTab === 'gpt-astra'
                    ? 'openai_gpt_astra_tools.json'
                    : aiTab === 'claude-opus'
                      ? 'claude_opus_5_5_mcp_and_tools.json'
                      : 'openapi_endpoints.txt'}
                </span>
                <span className="text-slate-400">6 Agent Tools · 3 MCP Resources</span>
              </div>
              <pre className="p-3.5 text-[11px] font-mono leading-relaxed overflow-x-auto max-h-[260px]">
                {aiTab === 'gpt-astra'
                  ? JSON.stringify(
                      {
                        model: agentManifest?.models.gpt_astra ?? 'gpt-astra',
                        endpoint: '/api/ai/analyze',
                        tools: agentManifest?.openai_tools ?? [],
                      },
                      null,
                      2
                    )
                  : aiTab === 'claude-opus'
                    ? JSON.stringify(
                        {
                          model: agentManifest?.models.claude_opus_5_5 ?? 'claude-opus-5-5',
                          mcp: agentManifest?.mcp ?? {
                            protocol_version: '2024-11-05',
                            endpoint: '/api/ai/mcp',
                          },
                          tools: agentManifest?.anthropic_tools ?? [],
                        },
                        null,
                        2
                      )
                    : `# OpenAPI 3.1 Spec (Import into GPT Astra Actions)\nGET ${typeof window !== 'undefined' ? window.location.origin : ''}/api/openapi.json\n\n# Model Context Protocol (MCP JSON-RPC 2.0 for Claude Opus 5.5)\nPOST ${typeof window !== 'undefined' ? window.location.origin : ''}/api/ai/mcp\n\n# Unified Site Context Snapshot\nGET ${typeof window !== 'undefined' ? window.location.origin : ''}/api/ai/context\n\n# AI Diagnostic Synthesis Proxy (GPT Astra / Claude Opus 5.5)\nPOST ${typeof window !== 'undefined' ? window.location.origin : ''}/api/ai/analyze`}
              </pre>
            </div>
          </div>
        </div>
      </section>

      {/* Admin Access Control: Registered Accounts, Role Hierarchy & Passcode Management */}
      <section className="rounded-2xl estuarine-glass p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Registered Accounts &amp; Role Hierarchy
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Manage LGU Admin and Ranger (<code className="font-mono">PERSONNEL</code>) accounts for Tawsan Mangrove Forest Ecopark conservation &amp; patrol operations.
              </p>
            </div>
          </div>
          <span className="self-start sm:self-auto rounded-full px-3 py-1 text-xs font-semibold border bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30">
            {accounts.length} Registered {accounts.length === 1 ? 'Account' : 'Accounts'}
          </span>
        </div>

        {/* Account Directory */}
        {accounts.length > 0 ? (
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-teal-400/20">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-[#07171C] text-slate-500 dark:text-slate-400 uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="px-3.5 py-2.5">Name</th>
                  <th className="px-3.5 py-2.5">Email / Username</th>
                  <th className="px-3.5 py-2.5">Created</th>
                  <th className="px-3.5 py-2.5">Access Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-teal-400/15 bg-white/70 dark:bg-[#0B2027]/60">
                {accounts.map((acc) => (
                  <tr key={acc.id}>
                    <td className="px-3.5 py-2.5 font-semibold text-slate-900 dark:text-slate-100">
                      {acc.displayName}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-slate-600 dark:text-slate-300">
                      {acc.username}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-500 dark:text-slate-400">
                      {formatFullTimestamp(acc.createdAt)}
                    </td>
                    <td className="px-3.5 py-2.5">
                      <select
                        value={acc.role}
                        disabled={!isAdmin || updatingRoleId === acc.id}
                        aria-label={`Role for ${acc.displayName}`}
                        onChange={(e) => void handleRoleChange(acc.id, e.target.value as UserRole)}
                        className="rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      >
                        <option value="ADMIN">Admin (Full Console)</option>
                        <option value="PERSONNEL">Ranger (Patrol Queue)</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-teal-400/20 px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
            No individual accounts registered yet. Rangers and Admins can click <strong>Create new account</strong> on the login screen, or you can add a team account below.
          </div>
        )}

        {/* Admin: Create Team Account (Admin & Ranger only) */}
        <form
          onSubmit={(e) => void handleCreateTeamAccount(e)}
          className="rounded-xl border border-slate-200 dark:border-teal-400/20 bg-slate-50/70 dark:bg-[#07171C]/60 p-3.5 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
            <UserPlus className="h-4 w-4 text-emerald-500" />
            Add Team Account (Admin &amp; Ranger Provisioning)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <input
              type="text"
              required
              value={newAccName}
              onChange={(e) => setNewAccName(e.target.value)}
              disabled={!isAdmin || creatingAccount}
              placeholder="Full name (e.g. Ranger Cruz)"
              aria-label="New account full name"
              className="rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#0B2027] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <input
              type="text"
              required
              value={newAccUser}
              onChange={(e) => setNewAccUser(e.target.value)}
              disabled={!isAdmin || creatingAccount}
              placeholder="Email or username"
              aria-label="New account email or username"
              className="rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#0B2027] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <input
              type="password"
              required
              value={newAccPass}
              onChange={(e) => setNewAccPass(e.target.value)}
              disabled={!isAdmin || creatingAccount}
              placeholder="Password (6+ chars)"
              aria-label="New account password"
              className="rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#0B2027] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <div className="flex gap-2">
              <select
                value={newAccRole}
                onChange={(e) => setNewAccRole(e.target.value as UserRole)}
                disabled={!isAdmin || creatingAccount}
                aria-label="New account role"
                className="flex-1 rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#0B2027] px-2.5 py-2 text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                <option value="PERSONNEL">Ranger</option>
                <option value="ADMIN">Admin</option>
              </select>
              <button
                type="submit"
                disabled={!isAdmin || creatingAccount}
                className="inline-flex items-center justify-center rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap"
              >
                {creatingAccount ? 'Adding...' : 'Add'}
              </button>
            </div>
          </div>
        </form>

        {/* Optional Station Ranger Passcode */}
        <div className="pt-3 border-t border-slate-200 dark:border-teal-400/15 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
              <KeyRound className="h-4 w-4 text-cyan-500" />
              Optional Station Ranger Invite / Shared Passcode
            </div>
            <span
              className={`self-start sm:self-auto rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
                rangerEnvLocked
                  ? 'bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 border-cyan-500/30'
                  : rangerConfigured
                    ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30'
                    : 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-400/30'
              }`}
            >
              {rangerEnvLocked
                ? 'Managed via RHIZOGUARD_RANGER_PASSCODE'
                : rangerConfigured
                  ? 'Station Ranger Passcode Active'
                  : 'Optional'}
            </span>
          </div>

          {rangerEnvLocked ? (
            <p className="text-xs text-slate-600 dark:text-slate-300">
              The server secret <code className="font-mono">RHIZOGUARD_RANGER_PASSCODE</code> is configured in environment variables for shared Ranger access; individual Ranger accounts can still sign up anytime on the login screen.
            </p>
          ) : (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <input
                type="password"
                value={rangerPasscodeDraft}
                onChange={(e) => setRangerPasscodeDraft(e.target.value)}
                disabled={!isAdmin || savingRangerPasscode}
                placeholder="Set optional station Ranger passcode (6+ characters)"
                aria-label="New Ranger passcode"
                className="flex-1 rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3.5 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-60"
              />
              <button
                type="button"
                disabled={!isAdmin || savingRangerPasscode}
                onClick={() => void handleSaveRangerPasscode()}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-800 dark:bg-teal-900/70 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-700 dark:hover:bg-teal-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {savingRangerPasscode ? 'Saving...' : rangerConfigured ? 'Rotate Passcode' : 'Save Passcode'}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Admin Session Access Audit Logs (Log Ins & Log Outs with Date + Timestamp) */}
      <section
        aria-label="Session Access Audit Logs"
        className="rounded-2xl estuarine-glass p-5 space-y-4"
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Session Access Audit Logs (Log Ins &amp; Log Outs)
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Complete Asia/Manila date and timestamp history of every Admin and Ranger log in, account signup, and log out.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {(
              [
                { id: 'ALL', label: 'All Sessions' },
                { id: 'LOGINS', label: 'Log Ins' },
                { id: 'LOGOUTS', label: 'Log Outs' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setAuthAuditFilter(tab.id)}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold border transition-colors whitespace-nowrap ${
                  authAuditFilter === tab.id
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white dark:bg-[#07171C] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-teal-400/20 hover:bg-slate-50 dark:hover:bg-teal-950/40'
                }`}
              >
                {tab.label}
              </button>
            ))}
            <button
              type="button"
              disabled={refreshingAudit}
              onClick={() => void handleRefreshSessionAudits()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-teal-400/20 bg-white dark:bg-[#07171C] px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-teal-950/40 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingAudit ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {authSessionLogs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-teal-400/20 px-4 py-5 text-center text-xs text-slate-600 dark:text-slate-400">
            No {authAuditFilter === 'LOGINS' ? 'log in' : authAuditFilter === 'LOGOUTS' ? 'log out' : 'session'} events recorded yet. Events appear automatically whenever an Admin or Ranger signs in or out.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-teal-400/20">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-[#07171C] text-slate-500 dark:text-slate-400 uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="px-3.5 py-2.5">Date (PHT)</th>
                  <th className="px-3.5 py-2.5">Timestamp (PHT)</th>
                  <th className="px-3.5 py-2.5">Event</th>
                  <th className="px-3.5 py-2.5">User</th>
                  <th className="px-3.5 py-2.5">Role</th>
                  <th className="px-3.5 py-2.5">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-teal-400/15 bg-white/70 dark:bg-[#0B2027]/60">
                {authSessionLogs.map((entry) => {
                  const dt = formatManilaDateTime(entry.timestamp);
                  const isLogout = entry.action === 'AUTH_LOGOUT';
                  const isRegister = entry.action === 'AUTH_REGISTER';
                  const eventLabel = isLogout
                    ? 'Log Out'
                    : isRegister
                      ? 'Account Created'
                      : 'Log In';
                  const roleLabel =
                    entry.actor_role === 'ADMIN' ? 'Admin' : 'Ranger';
                  return (
                    <tr key={entry.id}>
                      <td className="px-3.5 py-2.5 font-mono whitespace-nowrap text-slate-700 dark:text-slate-200">
                        {dt.date}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono whitespace-nowrap text-slate-600 dark:text-slate-300">
                        {dt.time}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
                            isLogout
                              ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
                              : isRegister
                                ? 'bg-cyan-500/12 text-cyan-700 dark:text-cyan-300 border-cyan-500/30'
                                : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                          }`}
                        >
                          {eventLabel}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-900 dark:text-slate-100">
                        <span className="font-semibold">{entry.actor_name || roleLabel}</span>
                        {entry.actor_username && (
                          <span className="ml-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            ({entry.actor_username})
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <span className="rounded-md bg-slate-100 dark:bg-[#07171C] px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                          {roleLabel}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-600 dark:text-slate-300">
                        {entry.details}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
