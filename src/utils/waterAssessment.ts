import type { AlertThresholds, SensorReading, VisionCapture } from '../types/telemetry';

const HOUR_MS = 60 * 60 * 1000;
const LOOKBACK_HOURS = 3;
export const WATER_FORECAST_HOURS = 1;

export function latestWaterReading(readings: SensorReading[], stationId: string, now = Date.now()): SensorReading | undefined {
  let latest: SensorReading | undefined;
  let latestTime = -Infinity;
  for (const reading of readings) {
    const time = Date.parse(reading.timestamp);
    if (reading.station_id === stationId && time > latestTime && time <= now) {
      latest = reading;
      latestTime = time;
    }
  }
  return latest;
}

const metrics = [
  { key: 'ph', label: 'Water acidity', unit: 'pH', decimals: 2, min: 0, max: 14, check: 'Recheck pH with a calibrated probe.' },
  { key: 'salinity_ppt', label: 'Salinity', unit: 'ppt', decimals: 1, min: 0, max: Infinity, check: 'Recheck salinity and record the tidal stage.' },
  { key: 'water_temp_c', label: 'Water temperature', unit: '°C', decimals: 1, min: -Infinity, max: Infinity, check: 'Check that the temperature probe is submerged, then measure again.' },
  { key: 'water_level_cm', label: 'Tide depth', unit: 'cm', decimals: 1, min: 0, max: Infinity, check: 'Confirm the tide depth at the station before scheduling field work.' },
] as const;

type Metric = typeof metrics[number];
type RangeStatus = 'Below range' | 'Within range' | 'Above range';
type Point = { hours: number; value: number };

function validValue(metric: Metric, value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= metric.min && value <= metric.max;
}

function rangeStatus(metric: Metric, value: number | null, thresholds: AlertThresholds): RangeStatus | null {
  if (value === null) return null;
  const { min, max } = thresholds[metric.key];
  if (value < min) return 'Below range';
  if (value > max) return 'Above range';
  return 'Within range';
}

function forecast(points: Point[]) {
  if (points.length < 3) return null;
  const first = points[0].hours;
  const last = points[points.length - 1].hours;
  if (last < -1 || last - first < 1 || points.some((point, i) => i > 0 && point.hours - points[i - 1].hours > 1.5)) {
    return null;
  }

  const meanTime = points.reduce((sum, point) => sum + point.hours, 0) / points.length;
  const meanValue = points.reduce((sum, point) => sum + point.value, 0) / points.length;
  const variance = points.reduce((sum, point) => sum + (point.hours - meanTime) ** 2, 0);
  const covariance = points.reduce((sum, point) => sum + (point.hours - meanTime) * (point.value - meanValue), 0);
  const slope = covariance / variance;
  const intercept = meanValue - slope * meanTime;
  const value = intercept + slope * WATER_FORECAST_HOURS;
  const degreesOfFreedom = points.length - 2;
  const t = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228];
  const criticalValue = t[Math.min(degreesOfFreedom, 10)];
  const residual = points.reduce((sum, point) => sum + (point.value - (intercept + slope * point.hours)) ** 2, 0);
  const interval = (hour: number, center: number): [number, number] => {
    const error = Math.sqrt(residual / degreesOfFreedom * (1 + 1 / points.length + (hour - meanTime) ** 2 / variance));
    return [center - criticalValue * error, center + criticalValue * error];
  };
  return {
    value,
    baseline: intercept,
    range: interval(WATER_FORECAST_HOURS, value),
    baselineRange: interval(0, intercept),
  };
}

export function assessWaterAtSighting(
  capture: Pick<VisionCapture, 'station_id' | 'timestamp' | 'sensor_snapshot'>,
  readings: SensorReading[],
  thresholds: AlertThresholds
) {
  const capturedAt = Date.parse(capture.timestamp);
  const history = readings.flatMap((reading) => {
    const hours = (Date.parse(reading.timestamp) - capturedAt) / HOUR_MS;
    if (reading.station_id !== capture.station_id || !(hours >= -LOOKBACK_HOURS && hours <= 0)) return [];
    return [{ hours, values: reading.calibrated }];
  }).sort((a, b) => a.hours - b.hours);

  const conditions = metrics.map((metric) => {
    const sample = capture.sensor_snapshot?.[metric.key];
    const nearest = history.at(-1);
    const nearbyValue = nearest && nearest.hours >= -1 ? nearest.values[metric.key] : undefined;
    const measured = validValue(metric, sample) ? sample : validValue(metric, nearbyValue) ? nearbyValue : null;
    const points = new Map<number, Point>();
    for (const reading of history) {
      const value = reading.values?.[metric.key];
      if (validValue(metric, value)) points.set(reading.hours, { hours: reading.hours, value });
    }
    const observed = [...points.values()];
    const estimate = forecast(observed);
    const predicted = estimate && validValue(metric, estimate.value) ? estimate.value : null;
    const predictedStatus = rangeStatus(metric, predicted, thresholds);
    const baseline = estimate && validValue(metric, estimate.baseline) ? estimate.baseline : null;
    const clipRange = (range: [number, number] | undefined): [number, number] | null => range?.every(Number.isFinite)
      ? [Math.max(metric.min, range[0]), Math.min(metric.max, range[1])] : null;
    const predictionRange = predicted !== null ? clipRange(estimate?.range) : null;
    const limit = predictedStatus === 'Below range' ? thresholds[metric.key].min : thresholds[metric.key].max;
    const crossingHours = predicted !== null && predictedStatus !== 'Within range' && baseline !== null &&
      rangeStatus(metric, baseline, thresholds) === 'Within range'
      ? WATER_FORECAST_HOURS * (limit - baseline) / (predicted - baseline)
      : null;
    return {
      ...metric,
      measured,
      measuredStatus: rangeStatus(metric, measured, thresholds),
      predicted,
      predictedStatus,
      observed,
      baseline,
      baselineRange: baseline !== null ? clipRange(estimate?.baselineRange) : null,
      predictionRange,
      crossingHours,
      threshold: thresholds[metric.key],
    };
  });

  const outOfRange = (status: RangeStatus | null) => status !== null && status !== 'Within range';
  const needsAttention = conditions.some((metric) => outOfRange(metric.measuredStatus));
  const forecastRisk = conditions.some((metric) => outOfRange(metric.predictedStatus));
  const hasForecast = conditions.some((metric) => metric.predicted !== null);
  const recommendations = conditions
    .filter((metric) => outOfRange(metric.measuredStatus) || outOfRange(metric.predictedStatus))
    .map((metric) => metric.check);

  return {
    conditions,
    needsAttention,
    forecastRisk,
    hasForecast,
    forecastAt: capturedAt + WATER_FORECAST_HOURS * HOUR_MS,
    recommendations,
  };
}
