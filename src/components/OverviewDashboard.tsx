import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BatteryCharging,
  BatteryMedium,
  CheckCircle2,
  Droplets,
  Eye,
  EyeOff,
  Radio,
  ShieldAlert,
  Sprout,
  Sun,
  Thermometer,
  TrendingDown,
  TrendingUp,
  Waves,
  Wifi,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DashboardViewMode } from '../services/dataService';
import type {
  AlertThresholds,
  CalibrationConfig,
  CloudIntegrationConfig,
  IncidentAlert,
  SensorReading,
  StationDeviceStatus,
  UserRole,
  VisionCapture,
} from '../types/telemetry';
import {
  formatFullTimestamp,
  formatHealthStatusLabel,
  formatManilaTime,
  getCertaintyLabel,
  getPlainMetricStatus,
  getPlainVerificationLabel,
  getRecommendedAction,
  getSanctuaryHealthSummary,
  roundTo,
} from '../utils/telemetryLogic';
import { VisionBoundingBoxOverlay } from './VisionBoundingBoxOverlay';

interface OverviewDashboardProps {
  readings: SensorReading[];
  captures?: VisionCapture[];
  latestCapture: VisionCapture | undefined;
  alerts: IncidentAlert[];
  calibration: CalibrationConfig;
  thresholds: AlertThresholds;
  cloudConfig: CloudIntegrationConfig;
  deviceStatus: StationDeviceStatus;
  sseConnected?: boolean;
  viewMode: DashboardViewMode;
  userRole?: UserRole;
  onInspectCapture: (capture: VisionCapture) => void;
  onNavigateToVision: () => void;
  onNavigateToAlerts: () => void;
  onNavigateToSimulator: () => void;
}

type ChartMetricKey = 'salinity_ppt' | 'water_level_cm' | 'ph' | 'water_temp_c';

const METRIC_META: Record<
  ChartMetricKey,
  {
    fieldLabel: string;
    engineerLabel: string;
    unit: string;
    color: string;
    thresholdKey: keyof AlertThresholds;
  }
> = {
  salinity_ppt: {
    fieldLabel: 'Water Saltiness',
    engineerLabel: 'Salinity (ppt)',
    unit: 'ppt',
    color: '#06B6D4',
    thresholdKey: 'salinity_ppt',
  },
  water_level_cm: {
    fieldLabel: 'Tide Depth',
    engineerLabel: 'Water Level (cm)',
    unit: 'cm',
    color: '#38BDF8',
    thresholdKey: 'water_level_cm',
  },
  ph: {
    fieldLabel: 'Acidity (pH)',
    engineerLabel: 'Water pH',
    unit: 'pH',
    color: '#10B981',
    thresholdKey: 'ph',
  },
  water_temp_c: {
    fieldLabel: 'Temperature',
    engineerLabel: 'Water Temp (°C)',
    unit: '°C',
    color: '#F59E0B',
    thresholdKey: 'water_temp_c',
  },
};

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  readings,
  captures = [],
  latestCapture,
  alerts,
  calibration,
  thresholds,
  cloudConfig,
  deviceStatus,
  sseConnected = false,
  viewMode,
  userRole = 'VIEWER',
  onInspectCapture,
  onNavigateToVision,
  onNavigateToAlerts,
  onNavigateToSimulator,
}) => {
  const [selectedChartMetrics, setSelectedChartMetrics] = useState<ChartMetricKey[]>([
    'water_level_cm',
    'salinity_ppt',
  ]);
  const [primaryThresholdMetric, setPrimaryThresholdMetric] =
    useState<ChartMetricKey>('salinity_ppt');
  const [showBoundingBoxes, setShowBoundingBoxes] = useState(userRole !== 'VIEWER');
  const [heartbeatSeconds, setHeartbeatSeconds] = useState(4);

  const isViewer = userRole === 'VIEWER';
  const isEngineer = !isViewer && viewMode === 'engineer';
  const latest = readings[readings.length - 1];
  const previous = readings.length >= 2 ? readings[readings.length - 2] : latest;

  // Viewers only see healthy Rhizophora photos uploaded by a Ranger or Admin
  const viewerUploadedPhoto = useMemo(
    () =>
      captures.find(
        (c) =>
          (c.uploaded_by_role === 'ADMIN' || c.uploaded_by_role === 'PERSONNEL') &&
          c.plant_condition !== 'UNHEALTHY'
      ),
    [captures]
  );
  const displayedPhoto = isViewer ? viewerUploadedPhoto : latestCapture;

  useEffect(() => {
    setHeartbeatSeconds(1);
  }, [latest?.id]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setHeartbeatSeconds((prev) => (prev >= 30 ? 1 : prev + 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const chartData = useMemo(() => {
    return readings.slice(-48).map((r) => ({
      time: formatManilaTime(r.timestamp),
      fullTime: formatFullTimestamp(r.timestamp),
      ph: r.calibrated.ph,
      salinity_ppt: r.calibrated.salinity_ppt,
      water_temp_c: r.calibrated.water_temp_c,
      water_level_cm: r.calibrated.water_level_cm,
    }));
  }, [readings]);

  const toggleChartMetric = (key: ChartMetricKey) => {
    setSelectedChartMetrics((prev) => {
      if (prev.includes(key)) {
        if (prev.length === 1) return prev;
        const next = prev.filter((k) => k !== key);
        if (primaryThresholdMetric === key) {
          setPrimaryThresholdMetric(next[0]);
        }
        return next;
      }
      setPrimaryThresholdMetric(key);
      return [...prev, key];
    });
  };

  if (!latest) {
    return (
      <div className="rounded-2xl estuarine-glass p-10 text-center">
        <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
          No station readings received yet
        </p>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {userRole === 'ADMIN'
            ? 'Run a test check in Device & Setup or connect your coastal station.'
            : 'Waiting for coastal telemetry updates from Tawsan Mangrove Forest Ecopark.'}
        </p>
        {userRole === 'ADMIN' && (
          <button
            type="button"
            onClick={onNavigateToSimulator}
            className="mt-4 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 transition-colors"
          >
            Open Device &amp; Setup
          </button>
        )}
      </div>
    );
  }

  const deviceOnline = deviceStatus.status === 'ONLINE';
  const healthSummary = getSanctuaryHealthSummary(
    latest,
    latestCapture,
    alerts,
    thresholds,
    deviceOnline
  );
  const phStatus = getPlainMetricStatus('ph', latest.calibrated.ph, thresholds);
  const salStatus = getPlainMetricStatus('salinity_ppt', latest.calibrated.salinity_ppt, thresholds);
  const tempStatus = getPlainMetricStatus('water_temp_c', latest.calibrated.water_temp_c, thresholds);
  const levelStatus = getPlainMetricStatus('water_level_cm', latest.calibrated.water_level_cm, thresholds);

  const phDelta = roundTo(latest.calibrated.ph - previous.calibrated.ph, 2);
  const salDelta = roundTo(latest.calibrated.salinity_ppt - previous.calibrated.salinity_ppt, 2);
  const tempDelta = roundTo(latest.calibrated.water_temp_c - previous.calibrated.water_temp_c, 2);
  const levelDelta = roundTo(latest.calibrated.water_level_cm - previous.calibrated.water_level_cm, 1);

  const phPct = Math.min(97, Math.max(3, (latest.calibrated.ph / 14) * 100));
  const salPct = Math.min(97, Math.max(3, (latest.calibrated.salinity_ppt / 45) * 100));
  const tempPct = Math.min(97, Math.max(3, ((latest.calibrated.water_temp_c - 15) / 27) * 100));
  const tideWavePct = Math.min(82, Math.max(16, (latest.calibrated.water_level_cm / 160) * 100));

  const thresholdMeta = METRIC_META[primaryThresholdMetric];
  const activeThreshold = thresholds[thresholdMeta.thresholdKey];

  const viewerAllWaterHealthy =
    phStatus.tone === 'healthy' &&
    salStatus.tone === 'healthy' &&
    tempStatus.tone === 'healthy' &&
    levelStatus.tone === 'healthy';

  const heroStyles = isViewer
    ? viewerAllWaterHealthy
      ? 'bg-gradient-to-br from-emerald-800 via-teal-900 to-[#0A2228] text-white border-emerald-400/30'
      : 'bg-gradient-to-br from-amber-900 via-teal-950 to-[#0B2228] text-white border-amber-400/30'
    : healthSummary.tone === 'critical'
      ? 'bg-gradient-to-br from-rose-950 via-red-900 to-slate-900 text-white border-red-400/30'
      : healthSummary.tone === 'attention'
        ? 'bg-gradient-to-br from-amber-900 via-teal-950 to-[#0B2228] text-white border-amber-400/30'
        : 'bg-gradient-to-br from-emerald-800 via-teal-900 to-[#0A2228] text-white border-emerald-400/30';

  const statusPillClass = (tone: 'healthy' | 'warning' | 'critical') =>
    tone === 'critical'
      ? 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300 border border-rose-300/70 dark:border-rose-400/30'
      : tone === 'warning'
        ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-300/70 dark:border-amber-400/30'
        : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300 border border-emerald-300/70 dark:border-emerald-400/30';

  const handleHeroAction = () => {
    if (isViewer) {
      onNavigateToVision();
      return;
    }
    if (healthSummary.primaryActionTarget === 'vision' && latestCapture) {
      onInspectCapture(latestCapture);
    } else if (healthSummary.primaryActionTarget === 'vision') {
      onNavigateToVision();
    } else {
      onNavigateToAlerts();
    }
  };

  return (
    <div className="space-y-6">
      {/* Hierarchical Role Workspace Strip */}
      <div className="rounded-2xl estuarine-glass px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-emerald-600/15 text-emerald-800 dark:text-emerald-300 px-2.5 py-0.5 font-bold">
            {userRole === 'ADMIN'
              ? 'Admin Command Console'
              : userRole === 'PERSONNEL'
                ? 'Ranger Patrol Workspace'
                : 'Public Sanctuary Monitor (Read-Only)'}
          </span>
          <span className="text-slate-600 dark:text-slate-300">
            {userRole === 'ADMIN'
              ? 'Full calibration, threshold governance, gateway simulator, and LGU exports enabled.'
              : userRole === 'PERSONNEL'
                ? 'Verify camera sightings, upload Rhizophora photos, and dispatch LGU field notifications.'
                : 'Viewing live water conditions and healthy Rhizophora apiculata photos uploaded by Rangers & Admins.'}
          </span>
        </div>
        {userRole === 'PERSONNEL' && (
          <button
            type="button"
            onClick={onNavigateToAlerts}
            className="font-semibold text-emerald-700 dark:text-teal-300 hover:underline whitespace-nowrap"
          >
            Go to Patrol Queue →
          </button>
        )}
        {userRole === 'ADMIN' && (
          <button
            type="button"
            onClick={onNavigateToSimulator}
            className="font-semibold text-emerald-700 dark:text-teal-300 hover:underline whitespace-nowrap"
          >
            Open Device &amp; Setup →
          </button>
        )}
      </div>

      {/* Sanctuary Health Hero Banner */}
      <section
        aria-label="Sanctuary Health Summary"
        className={`relative overflow-hidden rounded-2xl border p-5 sm:p-6 shadow-lg ${heroStyles}`}
      >
        {/* Subtle Decorative Coastal Wave Silhouette */}
        <svg
          aria-hidden="true"
          viewBox="0 0 1200 180"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-24 w-full opacity-20"
        >
          <path
            d="M0,120 C240,55 420,175 680,105 C920,40 1060,130 1200,85 L1200,180 L0,180 Z"
            fill="#2DD4BF"
          />
        </svg>

        <div className="relative flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
          <div className="space-y-3 max-w-3xl">
            {/* Friendly Status Pills */}
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
              <span className="inline-flex items-center gap-2 rounded-full bg-white/12 px-3 py-1 backdrop-blur-xs border border-white/15">
                <span className="relative flex h-2 w-2">
                  {deviceOnline ? (
                    <>
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
                    </>
                  ) : (
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-400" />
                  )}
                </span>
                {isEngineer
                  ? deviceOnline
                    ? `${latest.station_id} · Heartbeat ${heartbeatSeconds}s ago`
                    : `${latest.station_id} · OFFLINE (Missed Heartbeat)`
                  : deviceOnline
                    ? 'Station Online (Updated just now)'
                    : 'Station Offline (Missed Heartbeat)'}
              </span>

              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/12 px-3 py-1 backdrop-blur-xs border border-white/15">
                {latest.power.solar_charging ? (
                  <BatteryCharging className="h-3.5 w-3.5 text-emerald-300" />
                ) : (
                  <BatteryMedium className="h-3.5 w-3.5 text-amber-300" />
                )}
                <span>
                  {isEngineer
                    ? `${latest.power.battery_percent}% · ${latest.power.battery_voltage.toFixed(2)}V`
                    : `Battery Healthy (${latest.power.battery_percent}%)`}
                </span>
              </span>

              {isEngineer && (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 font-mono border border-white/15">
                    {latest.connection_type === 'WIFI' ? (
                      <Wifi className="h-3.5 w-3.5 text-cyan-300" />
                    ) : (
                      <Radio className="h-3.5 w-3.5 text-emerald-300" />
                    )}
                    {latest.connection_type === 'WIFI' ? 'Wi-Fi Uplink' : '4G LTE SIM7600'}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/20 px-3 py-1 font-mono text-cyan-200 border border-cyan-400/30">
                    {cloudConfig.mode === 'LIVE_CLOUD'
                      ? 'LIVE GATEWAY'
                      : 'MOCK PRESENTATION · GATEWAY READY'}
                  </span>
                  {sseConnected && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-1 font-mono text-emerald-200 border border-emerald-400/30">
                      SSE Live
                    </span>
                  )}
                </>
              )}
            </div>

            <div className="flex items-start gap-3">
              <div className="mt-1 hidden sm:flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 border border-white/20">
                {isViewer ? (
                  <Sprout className="h-5 w-5 text-emerald-200" />
                ) : healthSummary.tone === 'critical' ? (
                  <ShieldAlert className="h-5 w-5 text-rose-200" />
                ) : healthSummary.tone === 'attention' ? (
                  <AlertTriangle className="h-5 w-5 text-amber-200" />
                ) : (
                  <Sprout className="h-5 w-5 text-emerald-200" />
                )}
              </div>
              <div>
                <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white text-balance">
                  {isViewer
                    ? viewerAllWaterHealthy
                      ? 'Estuary Water Conditions Are Balanced at Tawsan Ecopark'
                      : 'Water Conditions Shifting at Tawsan Mangrove Forest Ecopark'
                    : healthSummary.headline}
                </h2>
                <p className="mt-1 text-sm text-emerald-50/85 leading-relaxed">
                  {isViewer
                    ? `Water acidity (${latest.calibrated.ph.toFixed(2)} pH), brackish saltiness (${latest.calibrated.salinity_ppt.toFixed(1)} ppt), and tide depth (${latest.calibrated.water_level_cm.toFixed(1)} cm) update continuously alongside Ranger & Admin Rhizophora photos.`
                    : healthSummary.subtext}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleHeroAction}
              className="inline-flex items-center gap-2 rounded-xl bg-white text-slate-900 px-4 py-2.5 text-sm font-semibold shadow-sm hover:bg-emerald-50 transition-colors whitespace-nowrap min-h-[44px]"
            >
              <span>{isViewer ? 'Open Camera Gallery' : healthSummary.primaryActionLabel}</span>
              <ArrowRight className="h-4 w-4 shrink-0" />
            </button>
          </div>
        </div>
      </section>

      {/* 4 Expressive Environmental Cards */}
      <section aria-label="Water and Tide Conditions" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Card 1: Water Acidity (pH) */}
        <article className="rounded-2xl estuarine-glass p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {isEngineer ? 'Water pH' : 'Water Acidity (pH)'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isEngineer ? 'DFRobot Analog pH Probe' : 'Coastal water balance'}
                </p>
              </div>
              <Droplets className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            </div>

            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="text-3xl font-bold font-mono text-slate-900 dark:text-white">
                  {latest.calibrated.ph.toFixed(2)}
                </span>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">pH</span>
              </div>
              <span className={`mt-2 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${statusPillClass(phStatus.tone)}`}>
                {phStatus.tone === 'healthy' ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                ) : phStatus.tone === 'warning' ? (
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                ) : (
                  <ShieldAlert className="h-3 w-3 shrink-0" />
                )}
                {isEngineer ? (phStatus.tone === 'healthy' ? 'Nominal' : phStatus.tone === 'warning' ? 'Warning' : 'Critical') : phStatus.label}
              </span>
            </div>

            {isEngineer && (
              <p className="mt-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Raw {latest.raw.ph.toFixed(2)} · Offset {calibration.ph_offset >= 0 ? '+' : ''}
                {calibration.ph_offset.toFixed(2)} · Δ {phDelta >= 0 ? '+' : ''}
                {phDelta}
              </p>
            )}
          </div>

          {/* Color-gradient pH Spectrum Bar + Glowing Indicator Dot */}
          <div className="mt-5 pt-3 border-t border-slate-100 dark:border-teal-400/10">
            <div className="relative h-2.5 w-full rounded-full bg-gradient-to-r from-rose-500 via-emerald-500 to-sky-500">
              <span
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-4 w-4 rounded-full bg-white border-2 border-emerald-600 shadow-[0_0_10px_rgba(16,185,129,0.75)] transition-all duration-300"
                style={{ left: `${phPct}%` }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Healthy Zone ({thresholds.ph.min}–{thresholds.ph.max})</span>
              {!isEngineer && (
                <span className="inline-flex items-center gap-0.5 font-mono">
                  {phDelta >= 0 ? <TrendingUp className="h-3 w-3 text-emerald-500" /> : <TrendingDown className="h-3 w-3 text-cyan-500" />}
                  {phDelta >= 0 ? '+' : ''}{phDelta}
                </span>
              )}
            </div>
          </div>
        </article>

        {/* Card 2: Water Saltiness (Salinity) */}
        <article className="rounded-2xl estuarine-glass p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {isEngineer ? 'Salinity & EC' : 'Water Saltiness'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isEngineer
                    ? `Temp-Compensated · ${latest.calibrated.ec_ms_cm.toFixed(1)} mS/cm`
                    : 'Brackish estuary mix'}
                </p>
              </div>
              <Activity className="h-5 w-5 text-cyan-600 dark:text-cyan-400 shrink-0" />
            </div>

            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="text-3xl font-bold font-mono text-slate-900 dark:text-white">
                  {latest.calibrated.salinity_ppt.toFixed(1)}
                </span>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">ppt</span>
              </div>
              <span className={`mt-2 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${statusPillClass(salStatus.tone)}`}>
                {salStatus.tone === 'healthy' ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                ) : salStatus.tone === 'warning' ? (
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                ) : (
                  <ShieldAlert className="h-3 w-3 shrink-0" />
                )}
                {isEngineer ? (salStatus.tone === 'healthy' ? 'Nominal' : salStatus.tone === 'warning' ? 'Warning' : 'Critical') : salStatus.label}
              </span>
            </div>

            {isEngineer && (
              <p className="mt-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Raw {latest.raw.salinity_ppt.toFixed(1)} · Offset {calibration.salinity_offset_ppt >= 0 ? '+' : ''}
                {calibration.salinity_offset_ppt.toFixed(1)} · Δ {salDelta >= 0 ? '+' : ''}
                {salDelta}
              </p>
            )}
          </div>

          {/* Salinity Spectrum Bar */}
          <div className="mt-5 pt-3 border-t border-slate-100 dark:border-teal-400/10">
            <div className="relative h-2.5 w-full rounded-full bg-gradient-to-r from-sky-300 via-emerald-500 to-amber-500">
              <span
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-4 w-4 rounded-full bg-white border-2 border-cyan-600 shadow-[0_0_10px_rgba(6,182,212,0.75)] transition-all duration-300"
                style={{ left: `${salPct}%` }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Fresh</span>
              <span className="font-medium text-emerald-700 dark:text-emerald-300">Brackish Safe Zone</span>
              <span>Too Salty</span>
            </div>
          </div>
        </article>

        {/* Card 3: Water Temperature */}
        <article className="rounded-2xl estuarine-glass p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Water Temperature
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isEngineer ? 'DS18B20 Submerged Probe' : 'Submerged estuary warmth'}
                </p>
              </div>
              <Thermometer className="h-5 w-5 text-amber-500 shrink-0" />
            </div>

            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="text-3xl font-bold font-mono text-slate-900 dark:text-white">
                  {latest.calibrated.water_temp_c.toFixed(1)}
                </span>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">°C</span>
              </div>
              <span className={`mt-2 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${statusPillClass(tempStatus.tone)}`}>
                {tempStatus.tone === 'healthy' ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                ) : tempStatus.tone === 'warning' ? (
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                ) : (
                  <ShieldAlert className="h-3 w-3 shrink-0" />
                )}
                {isEngineer ? (tempStatus.tone === 'healthy' ? 'Nominal' : tempStatus.tone === 'warning' ? 'Warning' : 'Critical') : tempStatus.label}
              </span>
            </div>

            {isEngineer && (
              <p className="mt-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Digital 1-Wire · ±0.5 °C · Δ {tempDelta >= 0 ? '+' : ''}
                {tempDelta} °C
              </p>
            )}
          </div>

          {/* Cool-to-Warm Thermometer Gradient Bar */}
          <div className="mt-5 pt-3 border-t border-slate-100 dark:border-teal-400/10">
            <div className="relative h-2.5 w-full rounded-full bg-gradient-to-r from-cyan-400 via-emerald-400 to-rose-500">
              <span
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-4 w-4 rounded-full bg-white border-2 border-amber-500 shadow-[0_0_10px_rgba(245,158,11,0.75)] transition-all duration-300"
                style={{ left: `${tempPct}%` }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span>Safe Range ({thresholds.water_temp_c.min}–{thresholds.water_temp_c.max} °C)</span>
              <span className="inline-flex items-center gap-0.5 font-mono">
                {tempDelta >= 0 ? <TrendingUp className="h-3 w-3 text-amber-500" /> : <TrendingDown className="h-3 w-3 text-cyan-500" />}
                {tempDelta >= 0 ? '+' : ''}{tempDelta}
              </span>
            </div>
          </div>
        </article>

        {/* Card 4: Tide / Water Depth with Animated Translucent Wave Fill */}
        <article className="relative overflow-hidden rounded-2xl estuarine-glass p-5 flex flex-col justify-between">
          {/* Animated Water Wave Fill */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 overflow-hidden transition-all duration-700"
            style={{ height: `${Math.max(28, tideWavePct * 0.65)}%` }}
          >
            <svg
              viewBox="0 0 800 120"
              preserveAspectRatio="none"
              className="animate-tide-wave h-full w-[160%] text-sky-500/20 dark:text-cyan-400/22"
            >
              <path
                d="M0,28 C120,52 240,6 400,28 C560,50 680,10 800,28 L800,120 L0,120 Z"
                fill="currentColor"
              />
              <path
                d="M0,28 C120,52 240,6 400,28 C560,50 680,10 800,28"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeOpacity="0.65"
              />
            </svg>
          </div>

          <div className="relative">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {isEngineer ? 'Water Level / Tide' : 'Tide / Water Depth'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isEngineer ? 'JSN-SR04T Ultrasonic Sensor' : 'Rising & falling estuary tide'}
                </p>
              </div>
              <Waves className="h-5 w-5 text-sky-600 dark:text-sky-400 shrink-0" />
            </div>

            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="text-3xl font-bold font-mono text-slate-900 dark:text-white">
                  {latest.calibrated.water_level_cm.toFixed(1)}
                </span>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">cm</span>
              </div>
              <span className={`mt-2 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${statusPillClass(levelStatus.tone)}`}>
                {levelStatus.tone === 'healthy' ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                ) : levelStatus.tone === 'warning' ? (
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                ) : (
                  <ShieldAlert className="h-3 w-3 shrink-0" />
                )}
                {isEngineer ? (levelStatus.tone === 'healthy' ? 'Nominal' : levelStatus.tone === 'warning' ? 'Warning' : 'Critical') : levelStatus.label}
              </span>
            </div>

            {isEngineer && (
              <p className="mt-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Estuarine tidal datum · Δ {levelDelta >= 0 ? '+' : ''}
                {levelDelta} cm
              </p>
            )}
          </div>

          <div className="relative mt-5 pt-3 border-t border-slate-200/60 dark:border-teal-400/15 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300">
            <span>Safe Tide ({thresholds.water_level_cm.min}–{thresholds.water_level_cm.max} cm)</span>
            <span className="inline-flex items-center gap-0.5 font-mono">
              {levelDelta >= 0 ? <TrendingUp className="h-3 w-3 text-sky-500" /> : <TrendingDown className="h-3 w-3 text-cyan-500" />}
              {levelDelta >= 0 ? '+' : ''}{levelDelta} cm
            </span>
          </div>
        </article>
      </section>

      {/* Main Split: 24-Hour Water Trend Chart + Latest Camera Sighting */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* 24-Hour Water Trend Chart */}
        <section className="lg:col-span-7 xl:col-span-8 rounded-2xl estuarine-glass p-5 flex flex-col">
          <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3 mb-4">
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {isEngineer ? '24-Hour Hydrology & Sensor Telemetry' : '24-Hour Water & Tide Trends'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Shaded green band marks the healthy zone for {isEngineer ? thresholdMeta.engineerLabel : thresholdMeta.fieldLabel} ({activeThreshold.min}–{activeThreshold.max} {thresholdMeta.unit})
                {isEngineer && activeThreshold.source ? ` · Ref: ${activeThreshold.source}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 shrink-0" role="group" aria-label="Toggle chart lines">
              {(Object.keys(METRIC_META) as ChartMetricKey[]).map((key) => {
                const active = selectedChartMetrics.includes(key);
                const meta = METRIC_META[key];
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => toggleChartMetric(key)}
                    aria-pressed={active}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 border ${
                      active
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                        : 'bg-transparent text-slate-600 border-slate-300 hover:bg-slate-100 dark:text-slate-300 dark:border-teal-400/20 dark:hover:bg-white/5'
                    }`}
                  >
                    {isEngineer ? meta.engineerLabel : meta.fieldLabel}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="h-[300px] sm:h-[340px] w-full flex-1">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="gradPh" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10B981" stopOpacity={0.38} />
                    <stop offset="95%" stopColor="#10B981" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="gradSal" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#06B6D4" stopOpacity={0.38} />
                    <stop offset="95%" stopColor="#06B6D4" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="gradTemp" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#F59E0B" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#F59E0B" stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="gradLevel" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#38BDF8" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#38BDF8" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="currentColor"
                  className="text-slate-200 dark:text-teal-900/40"
                />
                <XAxis
                  dataKey="time"
                  tick={{ fontSize: 11, fill: '#94A3B8' }}
                  minTickGap={24}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#94A3B8' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0A1C24',
                    borderColor: 'rgba(45, 212, 191, 0.3)',
                    borderRadius: '0.75rem',
                    color: '#F1F5F9',
                    fontSize: '12px',
                  }}
                  labelFormatter={(_, payload) =>
                    payload?.[0]?.payload?.fullTime || ''
                  }
                />
                <ReferenceArea
                  y1={activeThreshold.min}
                  y2={activeThreshold.max}
                  fill="#10B981"
                  fillOpacity={0.09}
                  label={{
                    value: 'Safe Zone',
                    position: 'insideTopLeft',
                    fill: '#10B981',
                    fontSize: 11,
                  }}
                />
                {isEngineer && (
                  <>
                    <ReferenceLine y={activeThreshold.max} stroke="#F59E0B" strokeDasharray="5 5" />
                    <ReferenceLine y={activeThreshold.min} stroke="#F59E0B" strokeDasharray="5 5" />
                  </>
                )}
                {selectedChartMetrics.includes('water_level_cm') && (
                  <Area
                    type="monotone"
                    dataKey="water_level_cm"
                    name={isEngineer ? 'Water Level (cm)' : 'Tide Depth (cm)'}
                    stroke="#38BDF8"
                    strokeWidth={2.2}
                    fillOpacity={1}
                    fill="url(#gradLevel)"
                  />
                )}
                {selectedChartMetrics.includes('salinity_ppt') && (
                  <Area
                    type="monotone"
                    dataKey="salinity_ppt"
                    name={isEngineer ? 'Salinity (ppt)' : 'Water Saltiness (ppt)'}
                    stroke="#06B6D4"
                    strokeWidth={2.2}
                    fillOpacity={1}
                    fill="url(#gradSal)"
                  />
                )}
                {selectedChartMetrics.includes('water_temp_c') && (
                  <Area
                    type="monotone"
                    dataKey="water_temp_c"
                    name="Temperature (°C)"
                    stroke="#F59E0B"
                    strokeWidth={2.2}
                    fillOpacity={1}
                    fill="url(#gradTemp)"
                  />
                )}
                {selectedChartMetrics.includes('ph') && (
                  <Area
                    type="monotone"
                    dataKey="ph"
                    name={isEngineer ? 'Water pH' : 'Acidity (pH)'}
                    stroke="#10B981"
                    strokeWidth={2.4}
                    fillOpacity={1}
                    fill="url(#gradPh)"
                  />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Latest Camera Sighting / Viewer Uploaded Photo Card */}
        <section className="lg:col-span-5 xl:col-span-4 rounded-2xl estuarine-glass p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-start justify-between gap-2 mb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {isViewer
                    ? 'Latest Uploaded Rhizophora Photo'
                    : isEngineer
                      ? 'Latest AI Vision Capture'
                      : 'Latest Camera Sighting'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {isViewer
                    ? 'Shared by Rangers & Site Admins'
                    : isEngineer
                      ? 'Raspberry Pi 5 · Pi Camera Module 3'
                      : 'Automated shoreline mangrove check'}
                </p>
              </div>
              {!isViewer && (
                <button
                  type="button"
                  onClick={() => setShowBoundingBoxes((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-teal-400/25 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/50 transition-colors whitespace-nowrap shrink-0"
                >
                  {showBoundingBoxes ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5" />
                      Hide Highlights
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5" />
                      Show Highlights
                    </>
                  )}
                </button>
              )}
            </div>

            {displayedPhoto ? (
              <>
                <VisionBoundingBoxOverlay
                  imageUrl={displayedPhoto.image_url}
                  alt={`Latest mangrove sighting: ${formatHealthStatusLabel(displayedPhoto.mangrove_status)}`}
                  status={displayedPhoto.mangrove_status}
                  detections={displayedPhoto.detections}
                  showBoxes={!isViewer && showBoundingBoxes}
                />

                <div className="mt-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 text-sm font-bold ${
                        displayedPhoto.human_detected ||
                        displayedPhoto.physical_damage_detected ||
                        displayedPhoto.mangrove_status === 'HUMAN_PRESENCE' ||
                        displayedPhoto.mangrove_status === 'PHYSICAL_DAMAGE'
                          ? 'text-rose-600 dark:text-rose-400'
                          : displayedPhoto.mangrove_status === 'HEALTHY'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {isViewer ? 'Healthy Rhizophora apiculata' : formatHealthStatusLabel(displayedPhoto.mangrove_status)}
                    </span>
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      {isViewer
                        ? `Uploaded by ${displayedPhoto.uploaded_by_role === 'ADMIN' ? 'Admin' : 'Ranger'}`
                        : isEngineer
                          ? `${Math.round(displayedPhoto.confidence * 100)}% AI conf.`
                          : getCertaintyLabel(displayedPhoto.confidence)}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {isViewer
                      ? displayedPhoto.upload_notes ||
                        `Uploaded by ${displayedPhoto.uploaded_by_name ?? 'Patrol Team'} from Tawsan Mangrove Forest Ecopark.`
                      : getRecommendedAction(displayedPhoto.mangrove_status)}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>{formatFullTimestamp(displayedPhoto.timestamp)}</span>
                    {!isViewer && (
                      <>
                        <span>·</span>
                        <span>
                          {isEngineer
                            ? `${displayedPhoto.detections.length} bbox · LGU: ${displayedPhoto.verification_status}`
                            : getPlainVerificationLabel(displayedPhoto.verification_status)}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="aspect-[4/3] rounded-xl border border-dashed border-slate-300 dark:border-teal-400/20 flex items-center justify-center p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                {isViewer
                  ? 'No Rhizophora photos have been uploaded by a Ranger or Admin yet.'
                  : 'No camera photos recorded yet.'}
              </div>
            )}
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-teal-400/10 flex items-center gap-2">
            {displayedPhoto && (
              <button
                type="button"
                onClick={() => onInspectCapture(displayedPhoto)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap min-h-[40px]"
              >
                {isViewer ? 'View Photo' : 'Review Photo'}
              </button>
            )}
            <button
              type="button"
              onClick={onNavigateToVision}
              className="flex-1 inline-flex items-center justify-center rounded-xl border border-slate-300 dark:border-teal-400/25 px-3 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/60 transition-colors whitespace-nowrap min-h-[40px]"
            >
              {isViewer ? 'Camera Gallery' : 'All Sightings'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
