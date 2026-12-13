import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BatteryCharging,
  BatteryMedium,
  Bell,
  Camera,
  Clock3,
  ClipboardCheck,
  CheckCircle2,
  Droplets,
  Eye,
  EyeOff,
  MapPin,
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
import { getStationId, STATIONS, type StationId } from '../utils/stations';
import { WaterConditionAssessment } from './WaterConditionAssessment';

interface OverviewDashboardProps {
  readings: SensorReading[];
  captures?: VisionCapture[];
  accountStationId?: string;
  stationDevices: Record<string, StationDeviceStatus>;
  simulation: boolean;
  alerts: IncidentAlert[];
  calibration: CalibrationConfig;
  thresholds: AlertThresholds;
  deviceStatus: StationDeviceStatus;
  sseConnected?: boolean;
  viewMode: DashboardViewMode;
  userRole?: UserRole;
  onInspectCapture: (capture: VisionCapture) => void;
  onNavigateToVision: () => void;
  onAddSighting: () => void;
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
    color: 'var(--chart-salinity)',
    thresholdKey: 'salinity_ppt',
  },
  water_level_cm: {
    fieldLabel: 'Tide Depth',
    engineerLabel: 'Water Level (cm)',
    unit: 'cm',
    color: 'var(--chart-tide)',
    thresholdKey: 'water_level_cm',
  },
  ph: {
    fieldLabel: 'Acidity (pH)',
    engineerLabel: 'Water pH',
    unit: 'pH',
    color: 'var(--chart-ph)',
    thresholdKey: 'ph',
  },
  water_temp_c: {
    fieldLabel: 'Temperature',
    engineerLabel: 'Water Temp (°C)',
    unit: '°C',
    color: 'var(--chart-temperature)',
    thresholdKey: 'water_temp_c',
  },
};

function SensorRange({ value, domain, threshold }: {
  value: number;
  domain: [number, number];
  threshold: { min: number; max: number };
}) {
  const [start, end] = domain;
  const toPercent = (reading: number) => Math.max(0, Math.min(100, 100 * (reading - start) / (end - start)));
  const safeStart = toPercent(threshold.min);
  const safeEnd = toPercent(threshold.max);

  return (
    <div aria-hidden="true" className="sensor-range">
      <span className="sensor-range-zone" style={{ left: `${safeStart}%`, width: `${Math.max(0, safeEnd - safeStart)}%` }} />
      <span className="sensor-range-value" style={{ left: `${toPercent(value)}%` }} />
    </div>
  );
}

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  readings,
  captures = [],
  accountStationId,
  stationDevices,
  simulation,
  alerts,
  calibration,
  thresholds,
  deviceStatus,
  sseConnected = false,
  viewMode,
  userRole = 'PERSONNEL',
  onInspectCapture,
  onNavigateToVision,
  onAddSighting,
  onNavigateToAlerts,
  onNavigateToSimulator,
}) => {
  const [selectedChartMetrics, setSelectedChartMetrics] = useState<ChartMetricKey[]>([
    'water_level_cm',
    'salinity_ppt',
  ]);
  const [primaryThresholdMetric, setPrimaryThresholdMetric] =
    useState<ChartMetricKey>('salinity_ppt');
  const [showBoundingBoxes, setShowBoundingBoxes] = useState(true);

  const isEngineer = viewMode === 'engineer';
  const [stationOverride, setStationOverride] = useState<StationId>();
  const latestStationId = stationOverride ?? getStationId(accountStationId) ?? STATIONS[0].id;
  const stationReadings = useMemo(() => readings.filter((reading) =>
    reading.station_id === latestStationId && Number.isFinite(Date.parse(reading.timestamp))
  ).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)), [readings, latestStationId]);
  const latest = stationReadings.at(-1);
  const previous = stationReadings.at(-2) ?? latest;
  const stationSightings = captures.filter((capture) => capture.station_id === latestStationId)
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const latestCapture = stationSightings[0];
  const stationAlerts = alerts.filter((alert) => alert.station_id === latestStationId)
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const displayedPhoto = latestCapture;
  const selectedDevice = stationDevices[latestStationId] ??
    (simulation && deviceStatus.device_id === latestStationId ? deviceStatus : undefined);

  const stationPicker = (
    <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">
      Monitoring station
      <select className="secondary-action px-3 text-sm" value={latestStationId}
        onChange={(event) => setStationOverride(getStationId(event.target.value))}>
        {STATIONS.map((station) => <option value={station.id} key={station.id}>{station.label}</option>)}
      </select>
    </label>
  );

  const chartData = useMemo(() => {
    const end = latest ? Date.parse(latest.timestamp) : 0;
    return stationReadings.filter((reading) => Date.parse(reading.timestamp) >= end - 86_400_000).map((r) => ({
      timestamp: Date.parse(r.timestamp),
      fullTime: formatFullTimestamp(r.timestamp),
      ph: r.calibrated.ph,
      salinity_ppt: r.calibrated.salinity_ppt,
      water_temp_c: r.calibrated.water_temp_c,
      water_level_cm: r.calibrated.water_level_cm,
    }));
  }, [latest, stationReadings]);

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

  if (!latest || !previous) {
    return (
      <div className="space-y-4 rounded-2xl estuarine-glass p-5 sm:p-10">
        {stationPicker}
        <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
          No station readings received yet
        </p>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {userRole === 'ADMIN'
            ? 'Run a test check in Device & Setup or connect your coastal station.'
            : 'Waiting for coastal telemetry updates from Tawsan Mangrove Forest Ecopark.'}
        </p>
        {userRole !== 'VIEWER' && <button type="button" className="primary-action px-3 text-sm" onClick={onAddSighting}>Add sighting</button>}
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

  const deviceOnline = selectedDevice?.status === 'ONLINE';
  const healthSummary = getSanctuaryHealthSummary(
    latest,
    latestCapture,
    stationAlerts,
    thresholds,
    selectedDevice ? deviceOnline : undefined
  );
  const phStatus = getPlainMetricStatus('ph', latest.calibrated.ph, thresholds);
  const salStatus = getPlainMetricStatus('salinity_ppt', latest.calibrated.salinity_ppt, thresholds);
  const tempStatus = getPlainMetricStatus('water_temp_c', latest.calibrated.water_temp_c, thresholds);
  const levelStatus = getPlainMetricStatus('water_level_cm', latest.calibrated.water_level_cm, thresholds);

  const phDelta = roundTo(latest.calibrated.ph - previous.calibrated.ph, 2);
  const salDelta = roundTo(latest.calibrated.salinity_ppt - previous.calibrated.salinity_ppt, 2);
  const tempDelta = roundTo(latest.calibrated.water_temp_c - previous.calibrated.water_temp_c, 2);
  const levelDelta = roundTo(latest.calibrated.water_level_cm - previous.calibrated.water_level_cm, 1);

  const thresholdMeta = METRIC_META[primaryThresholdMetric];
  const activeThreshold = thresholds[thresholdMeta.thresholdKey];
  const liveStation = deviceOnline && !simulation;
  const showLiveDot = liveStation && sseConnected;
  const [healthHeadline, ...healthDetails] = healthSummary.headline.split(' — ');
  const healthDetail = healthDetails.join(' — ');

  const statusPillClass = (tone: 'healthy' | 'warning' | 'critical') =>
    tone === 'critical'
      ? 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300 border border-rose-300/70 dark:border-rose-400/30'
      : tone === 'warning'
        ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-300/70 dark:border-amber-400/30'
        : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300 border border-emerald-300/70 dark:border-emerald-400/30';

  const isRanger = userRole === 'PERSONNEL';
  const activeAlerts = stationAlerts.filter((alert) => !alert.acknowledged);
  const criticalAlerts = activeAlerts.filter((alert) => alert.severity === 'critical');
  const priorityAlert = criticalAlerts[0] ?? activeAlerts.find((alert) => alert.severity === 'warning') ?? activeAlerts[0];
  const pendingSightings = stationSightings.filter((capture) => capture.verification_status === 'Unverified').length;

  const handleHeroAction = () => {
    const linkedCapture = healthSummary.captureId
      ? stationSightings.find((capture) => capture.id === healthSummary.captureId) : latestCapture;
    if (healthSummary.primaryActionTarget === 'vision' && linkedCapture) {
      onInspectCapture(linkedCapture);
    } else if (healthSummary.captureId) {
      onNavigateToAlerts();
    } else if (healthSummary.primaryActionTarget === 'vision') {
      onNavigateToVision();
    } else {
      onNavigateToAlerts();
    }
  };

  const priorities = (
    <section className="estuarine-glass p-4 sm:p-5 space-y-3" aria-labelledby="operations-priorities">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="operations-priorities" className="section-heading">{isRanger ? 'Patrol priorities' : 'Attention required'}</h2>
        <button type="button" className="secondary-action px-3 text-xs font-semibold" onClick={onNavigateToAlerts}>
          <Bell className="h-3.5 w-3.5" /> {isRanger ? 'Patrol queue' : 'Alert queue'}
        </button>
      </div>
      {priorityAlert ? (
        <div className="alert-card rounded-lg border border-[var(--line)] p-3 space-y-1" data-severity={priorityAlert.severity}>
          <span className="status-tag inline-flex px-2 py-0.5 text-xs font-semibold" data-tone={priorityAlert.severity === 'observation' ? 'technical' : priorityAlert.severity}>
            {priorityAlert.severity === 'critical' ? 'Critical' : priorityAlert.severity === 'warning' ? 'Requires attention' : 'Observation'}
          </span>
          <p className="font-semibold text-sm">{priorityAlert.title}</p>
          <p className="text-xs text-[var(--muted)]">{priorityAlert.station_id} · {formatFullTimestamp(priorityAlert.timestamp)} PHT</p>
        </div>
      ) : (
        <p className="text-sm text-[var(--muted)] flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-[var(--accent-ink)]" /> No open alerts</p>
      )}
      <dl className="grid grid-cols-3 gap-2 text-xs">
        <div className="operations-quick-stat" data-tone={criticalAlerts.length ? 'critical' : undefined}>
          <dt className="text-[var(--muted)]">Critical alerts</dt><dd className="font-mono text-xl font-semibold">{criticalAlerts.length}</dd>
        </div>
        <div className="operations-quick-stat">
          <dt className="text-[var(--muted)]">Open alerts</dt><dd className="font-mono text-xl font-semibold">{activeAlerts.length}</dd>
        </div>
        <div className="operations-quick-stat" data-tone={pendingSightings ? 'warning' : undefined}>
          <dt className="text-[var(--muted)]">Review pending</dt><dd className="font-mono text-xl font-semibold">{pendingSightings}</dd>
        </div>
      </dl>
      {isRanger && <button type="button" className="secondary-action px-3 text-xs font-semibold" onClick={onNavigateToVision}><ClipboardCheck className="h-4 w-4" /> Review sightings</button>}
    </section>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-heading">{isRanger ? 'Patrol overview' : isEngineer ? 'Station overview' : 'Operations overview'}</h1>
          <p className="page-description mt-2 flex items-center gap-1.5">
            <MapPin className="h-4 w-4 shrink-0 text-[var(--accent-ink)]" />
            Tawsan Mangrove Forest Ecopark
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {stationPicker}
          {!isRanger && <p className="flex items-center gap-1.5 text-xs text-[var(--muted)]"><Clock3 className="h-4 w-4" /> Latest reading {formatFullTimestamp(latest.timestamp)} PHT</p>}
          {isEngineer ? (
            <button type="button" className="secondary-action px-3 text-sm font-semibold" onClick={onNavigateToSimulator}>Device setup</button>
          ) : userRole !== 'VIEWER' && (
            <button type="button" className="primary-action px-3 text-sm font-semibold" onClick={onAddSighting}><Camera className="h-4 w-4" /> Add sighting</button>
          )}
        </div>
      </div>

      <div className="operations-overview">
        {isRanger && priorities}
        <section aria-labelledby="sanctuary-health" className="health-summary p-4 sm:p-5" data-tone={healthSummary.tone}>
          <svg aria-hidden="true" viewBox="0 0 900 240" preserveAspectRatio="none" className="tide-contours">
            <g fill="none" stroke="currentColor" strokeWidth="1">
              <path d="M0 228 C160 228 206 111 368 111 S544 212 685 183 S810 37 900 53" />
              <path d="M0 242 C160 242 206 125 368 125 S544 226 685 197 S810 51 900 67" />
              <path d="M0 256 C160 256 206 139 368 139 S544 240 685 211 S810 65 900 81" />
              <path d="M0 270 C160 270 206 153 368 153 S544 254 685 225 S810 79 900 95" />
              <path d="M0 284 C160 284 206 167 368 167 S544 268 685 239 S810 93 900 109" />
            </g>
          </svg>

          <div className="flex flex-col gap-4">
            <div className="min-w-0 space-y-4">
              <div className="flex items-center gap-3">
                <span className="health-symbol flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl">
                  {healthSummary.tone === 'critical' ? (
                    <ShieldAlert className="h-5 w-5" />
                  ) : healthSummary.tone === 'attention' ? (
                    <AlertTriangle className="h-5 w-5" />
                  ) : (
                    <Sprout className="h-5 w-5" />
                  )}
                </span>
                <h2 id="sanctuary-health" className="health-heading">{healthHeadline}</h2>
              </div>
              <div className="max-w-[62ch] text-sm leading-relaxed">
                {healthDetail && <p className="font-semibold">{healthDetail}</p>}
                <p className="text-[var(--muted)]">{healthSummary.subtext}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                <span className="status-tag inline-flex items-center gap-1.5 rounded-full px-3 py-1.5">
                  <Radio className="h-3.5 w-3.5" />
                  {simulation ? 'Simulation mode' : 'Field monitoring'}
                </span>
                <span className="status-tag inline-flex items-center gap-2 rounded-full px-3 py-1.5" data-tone={selectedDevice && !deviceOnline ? 'offline' : undefined}>
                  {showLiveDot ? <span aria-hidden="true" className="live-dot" /> : deviceOnline ? <CheckCircle2 className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                  {selectedDevice ? (deviceOnline ? 'Station online' : 'Station offline') : 'Awaiting gateway status'}
                  {isEngineer && <span className="font-mono">{latest.station_id}</span>}
                </span>
                {isEngineer && (
                  <span className="status-tag rounded-full px-3 py-1.5">
                    Last heartbeat {selectedDevice ? `${formatManilaTime(selectedDevice.last_heartbeat_at)} PHT` : 'unavailable'}
                  </span>
                )}
                <span className="status-tag inline-flex items-center gap-1.5 rounded-full px-3 py-1.5">
                  {latest.power.solar_charging ? <BatteryCharging className="h-4 w-4" /> : <BatteryMedium className="h-4 w-4" />}
                  {latest.power.measured === false ? 'Battery reading unavailable' :
                    `Battery ${latest.power.battery_percent}%${isEngineer ? ` · ${latest.power.battery_voltage.toFixed(2)} V` : ''}`}
                </span>
                {isEngineer && (
                  <span className="status-tag inline-flex items-center gap-1.5 rounded-full px-3 py-1.5">
                    {latest.connection_type === 'WIFI' ? <Wifi className="h-3.5 w-3.5" /> : <Radio className="h-3.5 w-3.5" />}
                    {latest.connection_type === 'WIFI' ? 'Wi-Fi uplink' : '4G LTE SIM7600'}
                  </span>
                )}
              </div>
            </div>
            <button type="button" onClick={handleHeroAction} className="secondary-action self-start px-3 text-sm font-semibold">
              <span>{healthSummary.primaryActionLabel}</span>
              <ArrowRight className="h-4 w-4 shrink-0" />
            </button>
          </div>
        </section>

        {!isRanger && priorities}
      </div>

      <section className="estuarine-glass p-4 sm:p-5 space-y-2" aria-labelledby="recent-sightings">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="recent-sightings" className="section-heading">Recent field sightings</h2>
          <button type="button" className="secondary-action px-3 text-xs font-semibold" onClick={onNavigateToVision}>All sightings <ArrowRight className="h-4 w-4" /></button>
        </div>
        {stationSightings.length ? (
          <ul className="divide-y divide-[var(--line)]">
            {stationSightings.slice(0, 3).map((capture) => (
              <li key={capture.id}>
                <button type="button" className="field-activity-row flex min-h-12 w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md px-2 py-2 text-left" onClick={() => onInspectCapture(capture)}>
                  <span className="font-semibold text-sm">{formatHealthStatusLabel(capture.mangrove_status)}</span>
                  <span className="text-xs text-[var(--muted)]">{getPlainVerificationLabel(capture.verification_status)} · {formatFullTimestamp(capture.timestamp)} PHT</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-[var(--muted)]">No field sightings recorded.</p>}
      </section>

      <section aria-labelledby="current-readings">
        <h2 id="current-readings" className="section-heading mb-3">Current readings <span className="text-xs font-mono text-[var(--muted)]">{latest.station_id}</span></h2>
        <div className="sensor-grid">
        {/* Card 1: Water Acidity (pH) */}
        <article className="sensor-card estuarine-glass flex flex-col justify-between">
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
              <Droplets className="sensor-icon h-4 w-4 shrink-0" />
            </div>

            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="sensor-value">
                  {latest.calibrated.ph.toFixed(2)}
                </span>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">pH</span>
              </div>
              <span className={`mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-snug font-semibold ${statusPillClass(phStatus.tone)}`}>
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

          <div className="mt-5 pt-3 border-t border-slate-100 dark:border-teal-400/10">
            <SensorRange value={latest.calibrated.ph} domain={[0, 14]} threshold={thresholds.ph} />
            <div className="mt-2 flex flex-wrap gap-x-1 items-center justify-between text-[11px] text-[var(--muted)]">
              <span>Configured range ({thresholds.ph.min}–{thresholds.ph.max})</span>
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
        <article className="sensor-card estuarine-glass flex flex-col justify-between">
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
              <Activity className="sensor-icon h-4 w-4 shrink-0" />
            </div>

            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="sensor-value">
                  {latest.calibrated.salinity_ppt.toFixed(1)}
                </span>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">ppt</span>
              </div>
              <span className={`mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-snug font-semibold ${statusPillClass(salStatus.tone)}`}>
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

          <div className="mt-5 pt-3 border-t border-slate-100 dark:border-teal-400/10">
            <SensorRange value={latest.calibrated.salinity_ppt} domain={[0, 45]} threshold={thresholds.salinity_ppt} />
            <div className="mt-2 text-[11px] text-[var(--muted)]">
              Configured range ({thresholds.salinity_ppt.min}–{thresholds.salinity_ppt.max} ppt)
            </div>
          </div>
        </article>

        {/* Card 3: Water Temperature */}
        <article className="sensor-card estuarine-glass flex flex-col justify-between">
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
              <Thermometer className="sensor-icon h-4 w-4 shrink-0" />
            </div>

            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="sensor-value">
                  {latest.calibrated.water_temp_c.toFixed(1)}
                </span>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">°C</span>
              </div>
              <span className={`mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-snug font-semibold ${statusPillClass(tempStatus.tone)}`}>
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

          <div className="mt-5 pt-3 border-t border-slate-100 dark:border-teal-400/10">
            <SensorRange value={latest.calibrated.water_temp_c} domain={[15, 42]} threshold={thresholds.water_temp_c} />
            <div className="mt-2 flex flex-wrap gap-x-1 items-center justify-between text-[11px] text-[var(--muted)]">
              <span>Safe Range ({thresholds.water_temp_c.min}–{thresholds.water_temp_c.max} °C)</span>
              <span className="inline-flex items-center gap-0.5 font-mono">
                {tempDelta >= 0 ? <TrendingUp className="h-3 w-3 text-[var(--chart-temperature)]" /> : <TrendingDown className="h-3 w-3 text-[var(--chart-temperature)]" />}
                {tempDelta >= 0 ? '+' : ''}{tempDelta}
              </span>
            </div>
          </div>
        </article>

        {/* Tide / Water Depth */}
        <article className="sensor-card estuarine-glass flex flex-col justify-between">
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
              <Waves className="sensor-icon h-4 w-4 shrink-0" />
            </div>

            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="sensor-value">
                  {latest.calibrated.water_level_cm.toFixed(1)}
                </span>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">cm</span>
              </div>
              <span className={`mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-snug font-semibold ${statusPillClass(levelStatus.tone)}`}>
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

          <div className="mt-5 pt-3 border-t border-slate-100 dark:border-teal-400/10">
            <SensorRange value={latest.calibrated.water_level_cm} domain={[0, 160]} threshold={thresholds.water_level_cm} />
            <div className="mt-2 flex flex-wrap gap-x-1 items-center justify-between text-[11px] text-[var(--muted)]">
              <span>Safe Tide ({thresholds.water_level_cm.min}–{thresholds.water_level_cm.max} cm)</span>
              <span className="inline-flex items-center gap-0.5 font-mono">
                {levelDelta >= 0 ? <TrendingUp className="h-3 w-3 text-[var(--chart-tide)]" /> : <TrendingDown className="h-3 w-3 text-[var(--chart-tide)]" />}
                {levelDelta >= 0 ? '+' : ''}{levelDelta} cm
              </span>
            </div>
          </div>
        </article>
        </div>
      </section>

      <WaterConditionAssessment stationId={latest.station_id} readings={readings}
        thresholds={thresholds} simulation={simulation} showConductivity={isEngineer} />

      {/* Water trends and latest field evidence */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* 24-Hour Water Trend Chart */}
        <section className="chart-panel xl:col-span-8 estuarine-glass p-4 sm:p-5 flex flex-col">
          <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3 mb-4">
            <div className="min-w-0">
              <h3 className="section-heading">
                {isEngineer ? '24-Hour Hydrology & Sensor Telemetry' : '24-Hour Water & Tide Trends'}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                Axis: {thresholdMeta.engineerLabel} · Configured range {activeThreshold.min}–{activeThreshold.max} {thresholdMeta.unit}
                {isEngineer && activeThreshold.source ? ` · ${activeThreshold.source}` : ''}
                {selectedChartMetrics.length > 1 && ' · Each series uses its own scale'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 mb-3" role="group" aria-label="Toggle chart lines">
            {(Object.keys(METRIC_META) as ChartMetricKey[]).map((key) => {
              const meta = METRIC_META[key];
              return (
                <button key={key} type="button" onClick={() => toggleChartMetric(key)} aria-pressed={selectedChartMetrics.includes(key)} className="control-option px-2.5 text-xs font-semibold">
                  <span className="metric-control-dot" style={{ backgroundColor: meta.color }} />
                  {isEngineer ? meta.engineerLabel : meta.fieldLabel}
                </button>
              );
            })}
          </div>

          <div className="h-64 sm:h-[19rem] w-full">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <AreaChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <defs>
                  {(Object.keys(METRIC_META) as ChartMetricKey[]).map((key) => (
                    <linearGradient key={key} id={`chart-fill-${key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={METRIC_META[key].color} stopOpacity={0.19} />
                      <stop offset="100%" stopColor={METRIC_META[key].color} stopOpacity={0.015} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid yAxisId={primaryThresholdMetric} vertical={false} stroke="var(--chart-grid)" />
                <XAxis dataKey="timestamp" type="number" domain={['dataMin', 'dataMax']} tickFormatter={(time) => formatManilaTime(new Date(time).toISOString())} tick={{ fontSize: 11, fill: 'var(--muted)' }} minTickGap={36} tickMargin={8} axisLine={false} tickLine={false} />
                {selectedChartMetrics.map((key) => (
                  <YAxis key={key} yAxisId={key} hide={key !== primaryThresholdMetric} width={35} tickCount={5}
                    tick={{ fontSize: 11, fill: 'var(--muted)' }} axisLine={false} tickLine={false} />
                ))}
                <Tooltip
                  isAnimationActive={false}
                  cursor={{ stroke: 'var(--field-line)', strokeDasharray: '3 4' }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    return (
                      <div className="chart-tooltip">
                        <p className="font-semibold mb-1">{payload[0].payload.fullTime} PHT</p>
                        {payload.map((entry) => {
                          const key = entry.dataKey as ChartMetricKey;
                          const meta = METRIC_META[key];
                          return (
                            <p key={key} className="flex items-center gap-2 py-0.5">
                              <span className="metric-control-dot" style={{ backgroundColor: meta.color }} />
                              <span>{meta.fieldLabel}</span>
                              <strong className="ml-auto">{Number(entry.value).toFixed(key === 'ph' ? 2 : 1)} {key === 'ph' ? '' : meta.unit}</strong>
                            </p>
                          );
                        })}
                      </div>
                    );
                  }}
                />
                <ReferenceArea yAxisId={primaryThresholdMetric} y1={activeThreshold.min} y2={activeThreshold.max}
                  fill="var(--chart-ph)" fillOpacity={0.08} ifOverflow="extendDomain" />
                {isEngineer && (
                  <>
                    <ReferenceLine yAxisId={primaryThresholdMetric} y={activeThreshold.max} stroke="var(--warning)" strokeDasharray="4 4" />
                    <ReferenceLine yAxisId={primaryThresholdMetric} y={activeThreshold.min} stroke="var(--warning)" strokeDasharray="4 4" />
                  </>
                )}
                {selectedChartMetrics.map((key) => (
                  <Area
                    key={key} type="monotone" yAxisId={key} dataKey={key} isAnimationActive={false}
                    name={METRIC_META[key].engineerLabel} stroke={METRIC_META[key].color} strokeWidth={2.4}
                    strokeDasharray={key === 'salinity_ppt' ? '6 4' : undefined}
                    fill={`url(#chart-fill-${key})`}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Latest Camera Sighting Card */}
        <section className="photo-panel xl:col-span-4 estuarine-glass p-4 sm:p-5 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {isEngineer ? 'Latest AI Vision Capture' : 'Latest Camera Sighting'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {isEngineer
                    ? 'Raspberry Pi 5 · Pi Camera Module 3'
                    : 'Automated shoreline mangrove check'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBoundingBoxes((prev) => !prev)}
                aria-pressed={showBoundingBoxes}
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
            </div>

            {displayedPhoto ? (
              <>
                <VisionBoundingBoxOverlay
                  imageUrl={displayedPhoto.image_url}
                  alt={`Latest mangrove sighting: ${formatHealthStatusLabel(displayedPhoto.mangrove_status)}`}
                  status={displayedPhoto.mangrove_status}
                  detections={displayedPhoto.detections}
                  showBoxes={showBoundingBoxes}
                />

                <div className="mt-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 text-sm font-bold ${
                        displayedPhoto.physical_damage_detected ||
                        displayedPhoto.mangrove_status === 'PHYSICAL_DAMAGE'
                          ? 'text-rose-600 dark:text-rose-400'
                          : displayedPhoto.mangrove_status === 'HEALTHY'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ['HUMAN_PRESENCE', 'UNASSESSED'].includes(displayedPhoto.mangrove_status)
                              ? 'text-[var(--muted)]' : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {formatHealthStatusLabel(displayedPhoto.mangrove_status)}
                    </span>
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      {getCertaintyLabel(displayedPhoto.confidence)}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {displayedPhoto.upload_notes || getRecommendedAction(displayedPhoto.mangrove_status)}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>{formatFullTimestamp(displayedPhoto.timestamp)}</span>
                    <span>·</span>
                    <span>
                      {isEngineer
                        ? `${displayedPhoto.detections.length} bbox · LGU: ${displayedPhoto.verification_status}`
                        : getPlainVerificationLabel(displayedPhoto.verification_status)}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <div className="aspect-[4/3] rounded-xl border border-dashed border-slate-300 dark:border-teal-400/20 flex items-center justify-center p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                No camera photos recorded yet.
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
                Review Photo
              </button>
            )}
            <button
              type="button"
              onClick={onNavigateToVision}
              className="flex-1 inline-flex items-center justify-center rounded-xl border border-slate-300 dark:border-teal-400/25 px-3 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/60 transition-colors whitespace-nowrap min-h-[40px]"
            >
              All Sightings
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
