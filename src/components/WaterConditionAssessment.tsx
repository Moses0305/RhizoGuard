import { Activity, AlertTriangle, CheckCircle2, Clock3 } from 'lucide-react';
import { fetchSightingWaterHistory } from '../services/aiClient';
import { useEffect, useId, useMemo, useState } from 'react';
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { AlertThresholds, SensorReading, VisionCapture } from '../types/telemetry';
import { formatFullTimestamp, formatManilaTime } from '../utils/telemetryLogic';
import { assessWaterAtSighting, latestWaterReading, WATER_FORECAST_HOURS } from '../utils/waterAssessment';

interface WaterConditionAssessmentProps {
  capture?: VisionCapture;
  stationId?: string;
  readings: SensorReading[];
  thresholds: AlertThresholds;
  simulation: boolean;
  showConductivity: boolean;
}

export function WaterConditionAssessment({
  capture, stationId, readings, thresholds, simulation, showConductivity,
}: WaterConditionAssessmentProps) {
  const [view, setView] = useState<'photo' | 'station'>('photo');
  const titleId = useId();
  const captureId = capture?.id;
  const [archive, setArchive] = useState<{ id: string; readings: SensorReading[] }>();
  useEffect(() => {
    if (!captureId) return;
    const controller = new AbortController();
    void fetchSightingWaterHistory(captureId, controller.signal).then((samples) => {
      if (!controller.signal.aborted) setArchive({ id: captureId, readings: samples });
    }).catch(() => { /* Recent readings still support the view without an archive response. */ });
    return () => controller.abort();
  }, [captureId]);
  const targetStation = capture?.station_id ?? stationId;
  const latest = useMemo(() => targetStation ? latestWaterReading(readings, targetStation) : undefined, [readings, targetStation]);
  const stationReading = !capture || view === 'station' ? latest : undefined;
  const snapshot = useMemo(() => stationReading ? {
    station_id: stationReading.station_id,
    timestamp: stationReading.timestamp,
    sensor_snapshot: stationReading.calibrated,
  } : capture, [capture, stationReading]);
  const assessment = useMemo(() => {
    if (!snapshot) return;
    const history = !stationReading && archive && archive.id === captureId
      ? [...new Map([...archive.readings, ...readings].map((reading) => [reading.id, reading])).values()]
      : readings;
    return assessWaterAtSighting(snapshot, history, thresholds);
  }, [snapshot, readings, thresholds, archive, captureId, stationReading]);
  if (!snapshot || !assessment) {
    return (
      <section className="estuarine-glass p-4 space-y-2" aria-labelledby={titleId}>
        <h2 id={titleId} className="section-heading">Water assessment &amp; forecast</h2>
        <p className="text-sm text-[var(--muted)]">Waiting for water readings from this station.</p>
      </section>
    );
  }
  const Heading = capture ? 'h4' : 'h2';
  const { conditions, needsAttention, forecastRisk, hasForecast, forecastAt, recommendations } = assessment;
  const allMeasured = conditions.every((metric) => metric.measured !== null);
  const tide = conditions.find((metric) => metric.key === 'water_level_cm')!;
  const marker = tide.measured === null ? null : tide.measured < tide.threshold.min ? 12
    : tide.measured > tide.threshold.max ? 88
    : 22 + 56 * (tide.measured - tide.threshold.min) / Math.max(1, tide.threshold.max - tide.threshold.min);
  const anchor = Date.parse(snapshot.timestamp);
  const chartData: Array<{ hours: number; observed: number | null; projected: number | null; range: [number, number] | null }> =
    tide.observed.map(({ hours, value }) => ({
    hours, observed: value, projected: null, range: null,
  }));
  if (tide.predicted !== null && tide.baseline !== null) {
    const cutoffReading = chartData.at(-1)?.hours === 0 ? chartData.pop()?.observed : undefined;
    chartData.push(
      { hours: 0, observed: cutoffReading ?? null, projected: tide.baseline, range: tide.baselineRange },
      { hours: WATER_FORECAST_HOURS, observed: null, projected: tide.predicted, range: tide.predictionRange },
    );
  }

  return (
    <section className="estuarine-glass p-4 space-y-4" aria-labelledby={titleId}>
      <div className="flex flex-wrap items-center gap-2">
        <Activity className="h-4 w-4 text-[var(--accent-ink)]" />
        <Heading id={titleId} className={capture ? "font-semibold" : "section-heading"}>Water assessment &amp; forecast</Heading>
        {simulation && <span className="status-tag rounded-full px-2 py-1 text-[11px] font-semibold">Simulation mode</span>}
        <span className="status-tag rounded px-2 py-1 text-[11px] font-semibold" data-tone={latest ? 'technical' : 'offline'}>
          {latest ? 'Station readings available' : 'Station readings unavailable'}
        </span>
      </div>

      {capture && <div className="flex flex-wrap items-center gap-1 segmented-control" role="group" aria-label="Water assessment time">
        <button type="button" className="control-option px-2.5 text-xs font-semibold"
          aria-pressed={view === 'photo' || !latest} onClick={() => setView('photo')}>Photo time</button>
        <button type="button" className="control-option px-2.5 text-xs font-semibold"
          aria-pressed={Boolean(stationReading)} disabled={!latest} onClick={() => setView('station')}>Latest station reading</button>
      </div>}
      <p className="text-xs text-[var(--muted)]">
        {stationReading ? 'Recorded' : 'Sighting'} · {formatFullTimestamp(snapshot.timestamp)} PHT
      </p>

      <div className="flex items-start gap-2 text-sm">
        {needsAttention ? (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
        ) : allMeasured ? (
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-ink)]" />
        ) : (
          <Activity className="mt-0.5 h-4 w-4 shrink-0 text-[var(--muted)]" />
        )}
        <p>{needsAttention
          ? 'One or more readings were outside the configured station ranges.'
          : allMeasured
            ? 'All four recorded readings were within the configured station ranges.'
            : 'Some water readings are missing or invalid.'}</p>
      </div>

      <dl className="grid grid-cols-2 gap-2">
        {conditions.map((metric) => (
          <div key={metric.key} className="rounded-xl bg-[var(--surface-alt)] px-3 py-2 space-y-1">
            <dt className="text-xs font-medium text-[var(--muted)]">{metric.label}</dt>
            <dd className="font-mono text-sm font-semibold">
              {metric.measured === null ? 'Unavailable' : `${metric.measured.toFixed(metric.decimals)} ${metric.unit}`}
            </dd>
            <dd className={`text-xs ${metric.measuredStatus && metric.measuredStatus !== 'Within range' ? 'text-[var(--warning)]' : 'text-[var(--muted)]'}`}>
              {metric.measuredStatus && `${metric.measuredStatus} · `}{metric.threshold.min}–{metric.threshold.max} {metric.unit}
            </dd>
            {showConductivity && metric.key === 'salinity_ppt' && Number.isFinite(snapshot.sensor_snapshot?.ec_ms_cm) && (
              <dd className="text-xs text-[var(--muted)]">Conductivity {snapshot.sensor_snapshot?.ec_ms_cm.toFixed(1)} mS/cm</dd>
            )}
          </div>
        ))}
      </dl>

      <section className="rounded-lg border border-[var(--line)] bg-[var(--surface-alt)] p-3 space-y-2" aria-label="Tide level and range">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h5 className="text-sm font-semibold">Tide depth</h5>
          <span className="font-mono text-lg font-semibold" data-water-state={tide.measuredStatus}>
            {tide.measured === null ? 'Unavailable' : `${tide.measured.toFixed(1)} cm`}
          </span>
        </div>
        <div className="water-range relative h-2 rounded-full" aria-hidden="true">
          {marker !== null && <span className="absolute top-1/2 h-3 w-3 rounded-full border-2 border-[var(--surface)] -translate-x-1/2 -translate-y-1/2" data-water-state={tide.measuredStatus} style={{ left: `${marker}%` }} />}
        </div>
        <div className="flex justify-between gap-2 text-[11px] text-[var(--muted)]">
          <span>Low</span><span>Configured range {tide.threshold.min}–{tide.threshold.max} cm</span><span>High</span>
        </div>
      </section>

      <div className="border-t border-[var(--line)] pt-3 space-y-2">
        <h5 className="flex items-center gap-1.5 font-semibold text-sm">
          <Clock3 className="h-4 w-4 text-[var(--accent-ink)]" />
          {WATER_FORECAST_HOURS}-hour forecast after {stationReading ? 'the latest reading' : 'the photo'}
        </h5>
        {hasForecast ? (
          <>
            <p className="text-xs text-[var(--muted)]">
              {formatFullTimestamp(new Date(forecastAt).toISOString())} PHT · Based on recent readings at this station.
            </p>
            {forecastRisk && <p className="text-sm font-semibold text-[var(--warning)]">A reading may fall outside its configured range.</p>}
            {tide.crossingHours !== null && (
              <p className="text-xs font-semibold text-[var(--warning)]">
                Potential tide threshold crossing around {formatManilaTime(new Date(anchor + tide.crossingHours * 3_600_000).toISOString())} PHT.
              </p>
            )}
            <dl className="space-y-1.5 text-sm">
              {conditions.map((metric) => (
                <div key={metric.key} className="flex flex-wrap justify-between gap-x-3">
                  <dt className="text-[var(--muted)]">{metric.label}</dt>
                  <dd className="text-right font-mono text-xs">
                    {metric.predicted === null ? 'Unavailable' : `${metric.predicted.toFixed(metric.decimals)} ${metric.unit} · ${metric.predictedStatus}`}
                  </dd>
                </div>
              ))}
            </dl>
          </>
        ) : (
          <p className="text-sm text-[var(--muted)]">Forecast unavailable. At least three recent readings from this station spanning an hour are needed.</p>
        )}
        {tide.observed.length >= 2 && (
          <figure className="border border-[var(--line)] rounded-lg p-2 mt-3">
            <figcaption className="text-xs font-semibold px-1 py-1">Station tide depth (cm)</figcaption>
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                  <XAxis type="number" dataKey="hours" domain={['dataMin', 'dataMax']} tickCount={4}
                    tickFormatter={(hours: number) => formatManilaTime(new Date(anchor + hours * 3_600_000).toISOString())}
                    tick={{ fontSize: 10, fill: 'var(--muted)' }} tickLine={false} />
                  <YAxis width={28} tickCount={4} tick={{ fontSize: 10, fill: 'var(--muted)' }} tickLine={false} />
                  <Tooltip isAnimationActive={false} wrapperClassName="chart-tooltip"
                    contentStyle={{ background: 'var(--surface)', color: 'var(--ink)', borderColor: 'var(--line)' }}
                    labelFormatter={(hours) => formatManilaTime(new Date(anchor + Number(hours) * 3_600_000).toISOString())}
                    formatter={(value) => Array.isArray(value)
                      ? value.map((v) => Number(v).toFixed(1)).join('–') + ' cm'
                      : Number(value).toFixed(1) + ' cm'} />
                  <ReferenceLine y={tide.threshold.min} ifOverflow="extendDomain" stroke="var(--warning)" strokeDasharray="3 4" />
                  <ReferenceLine y={tide.threshold.max} ifOverflow="extendDomain" stroke="var(--critical)" strokeDasharray="3 4" />
                  {tide.predicted !== null && <ReferenceLine x={0} stroke="var(--field-line)" strokeDasharray="3 4" />}
                  <Area dataKey="range" name="Estimated range" fill="var(--chart-tide)" fillOpacity={0.25} stroke="none" isAnimationActive={false} />
                  <Line dataKey="observed" name="Observed" stroke="var(--technical)" strokeWidth={2} dot={false} isAnimationActive={false} />
                  <Line dataKey="projected" name="Forecast" stroke="var(--technical)" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <p className="px-1 text-[11px] text-[var(--muted)]">Solid observed · dashed forecast · horizontal threshold lines</p>
            {tide.predictionRange && (
              <p className="px-1 mt-1 text-[11px] text-[var(--muted)]">
                One-hour model interval {tide.predictionRange.map((value) => value.toFixed(1)).join('–')} cm (95% under the trend assumptions).
              </p>
            )}
          </figure>
        )}
      </div>

      <div className="border-t border-[var(--line)] pt-3">
        <h5 className="font-semibold text-sm mb-1">Recommended checks</h5>
        {recommendations.length ? (
          <ul className="list-disc pl-5 space-y-1 text-sm text-[var(--muted)]">
            {recommendations.map((check) => <li key={check}>{check}</li>)}
          </ul>
        ) : (
          <p className="text-sm text-[var(--muted)]">
            {allMeasured && hasForecast ? 'Continue routine monitoring and compare the next station readings with the forecast.' : 'Collect more station readings and recheck the water conditions on site.'}
          </p>
        )}
      </div>
    </section>
  );
}
