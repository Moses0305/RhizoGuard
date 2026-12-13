import React, { useEffect, useState } from 'react';
import { AccountContactFields } from './AccountContactFields';
import { NotificationContactsDialog } from './NotificationContactsDialog';
import { StationContactsPanel } from './StationContactsPanel';
import { EMPTY_ACCOUNT_CONTACTS } from '../utils/accountContacts';
import {
  Bot,
  CircleCheck,
  CircleOff,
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
import { checkSupabaseConnection, isHttpsWebhook, type DashboardViewMode } from '../services/dataService';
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
  SensorReading,
  StationDeviceStatus,
  UserRole,
} from '../types/telemetry';
import { VISION_IMAGE_PATHS } from '../services/seedData';
import { STATIONS, getStationId, type StationId } from '../utils/stations';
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
  stationDevices: Record<string, StationDeviceStatus>;
  latestReading?: SensorReading;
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
  onAccountStationChanged: (username: string, stationId: string) => void;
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
  stationDevices,
  latestReading,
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
  onAccountStationChanged,
  onNotifyToast,
}) => {
  const isAdmin = userRole === 'ADMIN';
  // Simulator Sliders State
  const [simPh, setSimPh] = useState(7.38);
  const [simEc, setSimEc] = useState(38.6);
  const [simTemp, setSimTemp] = useState(28.4);
  const [simLevel, setSimLevel] = useState(72.5);
  const [simStation, setSimStation] = useState<StationId>(getStationId(latestReading?.station_id) ?? STATIONS[0].id);
  const [simConn, setSimConn] = useState<ConnectionType>('4G_LTE_SIM7600');
  const [simSolar, setSimSolar] = useState(true);
  const [injecting, setInjecting] = useState(false);

  // Local editable drafts for Calibration & Thresholds
  const [calDraft, setCalDraft] = useState<CalibrationConfig>(calibration);
  const [threshDraft, setThreshDraft] = useState<AlertThresholds>(thresholds);
  const [cloudDraft, setCloudDraft] = useState<CloudIntegrationConfig>(cloudConfig);
  const [cloudError, setCloudError] = useState<string>();
  const [webhookError, setWebhookError] = useState<string>();
  const [checkingSupabase, setCheckingSupabase] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [firmwareTab, setFirmwareTab] = useState<'json' | 'esp32' | 'rpi5'>('json');

  // GPT Astra & Claude Opus 5.5 AI Bridge State
  const [aiCaps, setAiCaps] = useState<AiCapabilities | null>(null);
  const cloudProviders = aiCaps?.providers.filter((provider) => provider.configured) ?? [];
  const showCloudTools = Boolean(aiCaps && !aiCaps.localOnly);
  const [agentManifest, setAgentManifest] = useState<AgentToolsResponse | null>(null);
  const [selectedAiProvider, setSelectedAiProvider] = useState<AiProviderTarget>('local');
  const [aiTab, setAiTab] = useState<'gpt-astra' | 'claude-opus' | 'openapi'>('gpt-astra');
  const [aiRunning, setAiRunning] = useState(false);
  const [aiReport, setAiReport] = useState<AiAnalysisResult | null>(null);
  const [mcpPreview, setMcpPreview] = useState<string | null>(null);
  const [rangerPasscodeDraft, setRangerPasscodeDraft] = useState('');
  const [rangerEnvLocked, setRangerEnvLocked] = useState(false);
  const [rangerConfigured, setRangerConfigured] = useState(false);
  const [savingRangerPasscode, setSavingRangerPasscode] = useState(false);
  const [accounts, setAccounts] = useState<RegisteredAccountSummary[]>([]);
  const [editingContacts, setEditingContacts] = useState<RegisteredAccountSummary | null>(null);
  const [newAccName, setNewAccName] = useState('');
  const [newAccUser, setNewAccUser] = useState('');
  const [newAccPass, setNewAccPass] = useState('');
  const [newAccContacts, setNewAccContacts] = useState(EMPTY_ACCOUNT_CONTACTS);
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


  async function connectSupabase() {
    setCloudError(undefined);
    setCheckingSupabase(true);
    const config = {
      ...cloudConfig,
      supabaseUrl: cloudDraft.supabaseUrl.trim(),
      supabaseAnonKey: cloudDraft.supabaseAnonKey.trim(),
      mode: 'LIVE_CLOUD' as const,
    };
    try {
      const result = await checkSupabaseConnection(config);
      if (!result.ok) {
        setCloudError(result.error);
        return;
      }
      setCloudDraft((draft) => ({ ...draft, mode: config.mode }));
      onUpdateCloudConfig(config);
      onNotifyToast('Supabase connected', 'Use Pull Live Telemetry to load your project records.');
    } finally {
      setCheckingSupabase(false);
    }
  }

  function saveWebhook() {
    const url = cloudDraft.lguWebhookUrl.trim();
    if (url && !isHttpsWebhook(url)) {
      setWebhookError('Enter an HTTPS webhook URL supplied by the receiving service, or clear this field.');
      return;
    }
    setWebhookError(undefined);
    const updated = { ...cloudConfig, lguWebhookUrl: url, lguRecipientLabel: cloudDraft.lguRecipientLabel.trim() };
    setCloudDraft((draft) => ({ ...draft, lguWebhookUrl: url }));
    onUpdateCloudConfig(updated);
    onNotifyToast(url ? 'Webhook settings saved' : 'Webhook disabled', 'Notify LGU continues to use the account contacts.');
  }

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
        ...newAccContacts,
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
      setNewAccContacts(EMPTY_ACCOUNT_CONTACTS);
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
      station_id: simStation,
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

  const triggerVisionEvent = async (status: Exclude<MangroveHealthStatus, 'UNASSESSED'>) => {
    setInjecting(true);
    const baseSensors = {
      ph: simPh,
      ec_ms_cm: simEc,
      salinity_ppt: compSalinity,
      water_temp_c: simTemp,
      water_level_cm: simLevel,
    };

    const configs: Record<
      Exclude<MangroveHealthStatus, 'UNASSESSED'>,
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
      station_id: simStation,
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
          <h1 className="page-heading">
            {viewMode === 'engineer'
              ? 'Engineering console'
              : 'Devices & setup'}
          </h1>
          <p className="page-description mt-2">
            {viewMode === 'engineer'
              ? 'Monitor the station gateway, configure sensor thresholds, and review technical activity.'
              : 'Review station connectivity, check sensor configuration, and manage operational settings.'}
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

      <section className="estuarine-glass p-4 sm:p-5 space-y-4" aria-labelledby="gateway-overview">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="gateway-overview" className="section-heading">{deviceStatus.device_id}</h2>
            <p className="mt-1 text-xs text-[var(--muted)]">Tawsan Mangrove Forest Ecopark · {deviceStatus.gateway_type}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="status-tag inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold" data-tone={deviceStatus.status === 'ONLINE' ? undefined : 'offline'}>
              {deviceStatus.status === 'ONLINE' ? <CircleCheck className="h-4 w-4" /> : <CircleOff className="h-4 w-4" />}
              Gateway {deviceStatus.status === 'ONLINE' ? 'online' : 'offline'}
            </span>
            <span className="status-tag px-2.5 py-1 text-xs font-semibold" data-tone="technical">
              {cloudConfig.mode === 'LIVE_CLOUD' ? 'Live cloud mode' : 'Simulation mode'}
            </span>
          </div>
        </div>
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
          <div><dt className="text-xs text-[var(--muted)]">Last contact</dt><dd className="font-semibold">{formatFullTimestamp(deviceStatus.last_heartbeat_at)} PHT</dd></div>
          <div><dt className="text-xs text-[var(--muted)]">Uplink</dt><dd className="font-semibold">{latestReading ? latestReading.connection_type === 'WIFI' ? 'Wi-Fi' : '4G LTE' : 'No reading'}</dd></div>
          <div><dt className="text-xs text-[var(--muted)]">Battery</dt><dd className="font-semibold">{latestReading && latestReading.power.measured !== false ? `${latestReading.power.battery_percent}% · ${latestReading.power.battery_voltage.toFixed(2)} V` : 'No reading'}</dd></div>
          <div><dt className="text-xs text-[var(--muted)]">Firmware mode</dt><dd className="font-semibold">{deviceStatus.firmware_mode === 'GATEWAY_READY' ? 'Gateway ready' : 'Simulation'}</dd></div>
        </dl>
        <ul aria-label="Fixed station gateways" className="grid gap-2 sm:grid-cols-2">
          {STATIONS.map((station) => {
            const gateway = stationDevices[station.id];
            const online = gateway?.status === 'ONLINE';
            return <li key={station.id} className="rounded-xl border border-[var(--line)] p-3">
              <p className="text-sm font-semibold">{station.label} · {station.id}</p>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-[var(--muted)]">
                {online ? <CircleCheck className="h-4 w-4 text-emerald-600" /> : <CircleOff className="h-4 w-4" />}
                {gateway ? (online ? 'Online' : 'Offline') : 'Awaiting first heartbeat'}
                {gateway && <span>· {formatFullTimestamp(gateway.last_heartbeat_at)} PHT</span>}
              </p>
            </li>;
          })}
        </ul>
        <nav aria-label="Station tools" className="flex flex-wrap gap-2">
          <a href="#station-calibration" className="secondary-action px-3 text-xs font-semibold">Calibration</a>
          <a href="#station-assessment" className="secondary-action px-3 text-xs font-semibold">Site assessment</a>
          <a href="#station-contacts" className="secondary-action px-3 text-xs font-semibold">Station contacts</a>
          <a href="#staff-accounts" className="secondary-action px-3 text-xs font-semibold">Staff accounts</a>
        </nav>
      </section>

      {/* Top Row: Simulator & Calibration/Thresholds */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Interactive Hardware Simulator */}
        <section className="xl:col-span-6 rounded-2xl estuarine-glass p-4 sm:p-5 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Zap className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              <div>
                <h3 className="section-heading">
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
              <label className="inline-flex items-center gap-1.5">
                <span>Station</span>
                <select aria-label="Simulator station" value={simStation} disabled={!isAdmin}
                  onChange={(e) => setSimStation(getStationId(e.target.value) ?? STATIONS[0].id)}
                  className="rounded-lg border border-[var(--field-line)] bg-[var(--surface)] px-2 py-1 text-xs">
                  {STATIONS.map((station) => <option key={station.id} value={station.id}>{station.label}</option>)}
                </select>
              </label>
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
              className="primary-action inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-medium disabled:opacity-50 disabled:cursor-not-allowed"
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
        <section id="station-calibration" className="xl:col-span-6 rounded-2xl estuarine-glass p-4 sm:p-5 space-y-5">
          <div className="flex items-center gap-2.5">
            <Sliders className="h-5 w-5 text-cyan-600 dark:text-cyan-400" />
            <div>
              <h3 className="section-heading">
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
              className="primary-action rounded-xl px-4 py-2 text-xs font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Apply Calibration &amp; Thresholds
            </button>
          </div>
        </section>
      </div>

      {/* Cloud Backend Integration & Firmware Schemas */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <section className="xl:col-span-5 rounded-2xl estuarine-glass p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <Cloud className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <div>
              <h3 className="section-heading">
                Supabase telemetry
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Connect your Supabase project to pull station records. For a local demo, leave this in Simulation Mode.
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
                Supabase publishable key
              </label>
              <input
                id="sb-key"
                type="password"
                disabled={!isAdmin}
                value={cloudDraft.supabaseAnonKey}
                onChange={(e) =>
                  setCloudDraft({ ...cloudDraft, supabaseAnonKey: e.target.value })
                }
                autoComplete="off"
                placeholder="sb_publishable_…"
                aria-describedby="supabase-key-help"
                className="w-full rounded-lg border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#061217] px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60"
              />
            </div>

            <p id="supabase-key-help" className="text-xs text-[var(--muted)]">A legacy anon key also works. Use the project’s browser key.</p>
            {cloudError && <p role="alert" className="text-xs font-semibold text-[var(--critical)]">{cloudError}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={!isAdmin || checkingSupabase} onClick={() => void connectSupabase()}
                className="primary-action px-4 text-xs font-semibold">
                {checkingSupabase ? 'Checking connection…' : 'Connect Supabase'}
              </button>
              <button type="button" disabled={!isAdmin || checkingSupabase || cloudConfig.mode !== 'LIVE_CLOUD'}
                onClick={() => void onSyncSupabase()} className="secondary-action px-3 text-xs font-semibold">
                <RefreshCw className="h-3.5 w-3.5" /> Pull Live Telemetry
              </button>
              {cloudConfig.mode === 'LIVE_CLOUD' && (
                <button type="button" disabled={checkingSupabase}
                  className="secondary-action px-3 text-xs"
                  onClick={() => {
                    setCloudDraft((draft) => ({ ...draft, mode: 'SIMULATION' }));
                    onUpdateCloudConfig({ ...cloudConfig, mode: 'SIMULATION' });
                    setCloudError(undefined);
                  }}>
                  Use Simulation Mode
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2 border-t border-[var(--line)] pt-4">
            <h4 className="text-sm font-semibold">Notify LGU by email and SMS</h4>
            <p className="text-xs text-[var(--muted)]">Manage the recipients for each station under Station contacts. Email uses Gmail or Resend. SMS uses Twilio.</p>
            <a href="#station-contacts" className="secondary-action px-3 text-xs font-semibold">Open station contacts</a>
          </div>

          <details className="border-t border-[var(--line)] pt-4">
            <summary className="cursor-pointer text-sm font-semibold">Optional simulator webhook</summary>
            <div className="mt-3 space-y-3">
              <p id="lgu-webhook-help" className="text-xs text-[var(--muted)]">Use an HTTPS webhook from the receiving service if you want simulator alerts forwarded there. Gmail addresses for alert delivery belong in Station contacts.</p>
              <div>
                <label htmlFor="lgu-webhook" className="mb-1 block text-xs font-semibold">Webhook URL</label>
                <input id="lgu-webhook" type="url" disabled={!isAdmin} value={cloudDraft.lguWebhookUrl}
                  onChange={(event) => { setCloudDraft({ ...cloudDraft, lguWebhookUrl: event.target.value }); setWebhookError(undefined); }}
                  placeholder="https://hooks.example.org/lgu-alert" aria-describedby="lgu-webhook-help"
                  aria-invalid={Boolean(webhookError)}
                  className="w-full rounded-lg border border-[var(--field-line)] bg-[var(--surface)] px-3 py-2.5 text-sm" />
              </div>
              <div>
                <label htmlFor="lgu-desk" className="mb-1 block text-xs font-semibold">Receiving desk label</label>
                <input id="lgu-desk" type="text" disabled={!isAdmin} value={cloudDraft.lguRecipientLabel}
                  onChange={(event) => setCloudDraft({ ...cloudDraft, lguRecipientLabel: event.target.value })}
                  className="w-full rounded-lg border border-[var(--field-line)] bg-[var(--surface)] px-3 py-2.5 text-sm" />
              </div>
              {webhookError && <p role="alert" className="text-xs font-semibold text-[var(--critical)]">{webhookError}</p>}
              <button type="button" disabled={!isAdmin} className="secondary-action px-3 text-xs font-semibold" onClick={saveWebhook}>Save webhook settings</button>
            </div>
          </details>
        </section>

        {/* Copy-Ready SQL Schema & JSON Payload / Firmware Reference */}
        <section className="xl:col-span-7 rounded-2xl estuarine-glass p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Database className="h-5 w-5 text-cyan-600 dark:text-cyan-400" />
              <div>
                <h3 className="section-heading">
                  Demo SQL & gateway examples
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  The SQL below is for a demo database and grants public read and write access. The firmware examples send readings to the RhizoGuard gateway API.
                </p>
              </div>
            </div>

            <div className="segmented-control" role="group" aria-label="Firmware examples">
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
                  aria-pressed={firmwareTab === t.id}
                  className="control-option px-2.5 text-xs font-semibold"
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

      {/* Site assessment */}
      <section id="station-assessment" className="rounded-2xl estuarine-glass p-4 sm:p-5 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h3 className="section-heading">
                Site assessment
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Summarize recent water readings and recorded sightings with RhizoGuard’s built-in rules.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="status-tag inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold">
              <CircleCheck className="h-3.5 w-3.5" /> Built-in analysis available
            </span>
            {cloudProviders.map((prov) => (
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
          <div className={`rounded-xl border border-emerald-900/10 dark:border-teal-400/15 bg-white/70 dark:bg-[#07171C]/80 p-4 space-y-4 ${showCloudTools ? 'xl:col-span-5' : 'xl:col-span-12'}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Water conditions and sightings
              </span>
              {cloudProviders.length > 0 && (
              <div
                role="group"
                aria-label="Target AI model"
                className="segmented-control"
              >
                {[{ id: 'local', label: 'Built-in analysis' } as const, ...cloudProviders].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedAiProvider(item.id)}
                    aria-pressed={selectedAiProvider === item.id}
                    className="control-option px-2.5 text-xs font-semibold"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={aiRunning}
                onClick={() => void handleRunSiteAssessment()}
                className="primary-action inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-60 whitespace-nowrap"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                {aiRunning ? 'Running Assessment...' : 'Run Site Assessment'}
              </button>

              {showCloudTools && (
              <button
                type="button"
                onClick={() => void handleTestMcpTools()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-teal-400/25 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/60 transition-colors whitespace-nowrap"
              >
                <Terminal className="h-3.5 w-3.5 shrink-0" />
                Test MCP tools/list
              </button>
              )}
            </div>

            {aiReport ? (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                    {aiReport.provider === 'local' ? 'Built-in analysis' : aiReport.provider === 'gemini-4-hydrogen'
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
                Run a site assessment to review water readings, sightings, and suggested field checks.
              </div>
            )}

            {mcpPreview && (
              <pre className="rounded-xl bg-slate-950 text-emerald-300 p-3 text-[11px] font-mono overflow-x-auto max-h-44">
                {mcpPreview}
              </pre>
            )}
          </div>

          {showCloudTools && (
            <div className="xl:col-span-7 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="segmented-control" role="group" aria-label="API tool formats">
                  {(
                    [
                      { id: 'gpt-astra', label: 'OpenAI Tools' },
                      { id: 'claude-opus', label: 'Claude Opus 5.5 / MCP' },
                      { id: 'openapi', label: 'OpenAPI 3.1' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setAiTab(t.id)}
                      aria-pressed={aiTab === t.id}
                      className="control-option px-2.5 text-xs font-semibold"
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
                              model: agentManifest?.models.gpt_astra ?? 'gpt-6.1-terra',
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
                          model: agentManifest?.models.gpt_astra ?? 'gpt-6.1-terra',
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
          )}
        </div>
      </section>

      {isAdmin && <StationContactsPanel />}

      {/* Staff accounts and access */}
      <section id="staff-accounts" tabIndex={-1} className="rounded-2xl estuarine-glass p-4 sm:p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <h3 className="section-heading">
                Staff accounts &amp; access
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
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable staff accounts">
            <table className="field-table">
              <thead className="bg-slate-50 dark:bg-[#07171C] text-slate-500 dark:text-slate-400 uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="px-3.5 py-2.5">Name</th>
                  <th className="px-3.5 py-2.5">Email / Username</th>
                  <th className="px-3.5 py-2.5">Station ID</th>
                  <th className="px-3.5 py-2.5">Created</th>
                  <th className="px-3.5 py-2.5">Access Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-teal-400/15 bg-white/70 dark:bg-[#0B2027]/60">
                {accounts.map((acc) => (
                  <tr key={acc.id}>
                    <td className="px-3.5 py-2.5 font-semibold text-slate-900 dark:text-slate-100">
                      <p>{acc.displayName}</p>
                      <button type="button" className="secondary-action mt-1 px-2 text-xs" onClick={() => setEditingContacts(acc)} aria-label={'Edit contacts for ' + acc.displayName}>Edit contacts</button>
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-slate-600 dark:text-slate-300">
                      {acc.username}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono">{acc.stationId ?? 'Unassigned'}</td>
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
                        <option value="VIEWER">Viewer (read only)</option>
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

        {editingContacts && (
          <NotificationContactsDialog account={editingContacts} onClose={() => setEditingContacts(null)}
            onSaved={(stationId) => {
              setAccounts((current) => current.map((account) => account.id === editingContacts.id ? { ...account, stationId } : account));
              onAccountStationChanged(editingContacts.username, stationId);
              onNotifyToast('Contacts saved', 'Updated notification contacts for ' + editingContacts.displayName + '.');
              setEditingContacts(null);
            }} />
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
          <AccountContactFields value={newAccContacts} onChange={setNewAccContacts} disabled={!isAdmin || creatingAccount} />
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
                <option value="VIEWER">Viewer (read only)</option>
              </select>
              <button
                type="submit"
                disabled={!isAdmin || creatingAccount}
                className="primary-action inline-flex items-center justify-center rounded-lg px-3.5 py-2 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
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
              The server secret <code className="font-mono">RHIZOGUARD_RANGER_PASSCODE</code> is configured in environment variables for shared Ranger access; individual Rangers use the account sign-up form or are enrolled by an Admin.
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
        className="rounded-2xl estuarine-glass p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h3 className="section-heading">
              Session Access Audit Logs (Log Ins &amp; Log Outs)
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Complete Asia/Manila date and timestamp history of every staff log in, account signup, and log out.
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
            No {authAuditFilter === 'LOGINS' ? 'log in' : authAuditFilter === 'LOGOUTS' ? 'log out' : 'session'} events recorded yet. Events appear automatically whenever a staff member signs in or out.
          </div>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable station audit log">
            <table className="field-table">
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
                    entry.actor_role === 'VIEWER' ? 'Viewer' : entry.actor_role === 'ADMIN' ? 'Admin' : 'Ranger';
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
