import assert from 'node:assert/strict';
import test from 'node:test';
import { createSeedSensorReadings, createSeedVisionCaptures } from '../services/seedData.ts';
import { DEFAULT_THRESHOLDS } from './telemetryLogic.ts';
import { assessWaterAtSighting, latestWaterReading } from './waterAssessment.ts';

const photoTime = '2026-12-12T08:00:00.000Z';
const capture = { ...createSeedVisionCaptures(photoTime)[0], timestamp: photoTime };
const base = createSeedSensorReadings(photoTime).at(-1)!;
const reading = (minutes: number, ph: number, station = capture.station_id) => ({
  ...base,
  timestamp: new Date(Date.parse(photoTime) + minutes * 60_000).toISOString(),
  station_id: station,
  calibrated: { ...base.calibrated, ph },
});

test('water assessment compares the photo snapshot and forecasts only from earlier readings at its station', () => {
  const result = assessWaterAtSighting({
    ...capture,
    sensor_snapshot: { ...capture.sensor_snapshot!, ph: 7, salinity_ppt: 45 },
  }, [
    reading(-60, 7.6),
    reading(15, 13),
    reading(-30, 7.3),
    reading(-15, 11, 'another-station'),
    reading(0, 7.0),
  ], DEFAULT_THRESHOLDS);

  assert.equal(result.needsAttention, true);
  assert.equal(result.forecastRisk, true);
  assert.equal(result.forecastAt, Date.parse('2026-12-12T09:00:00.000Z'));
  const ph = result.conditions.find((metric) => metric.key === 'ph')!;
  assert.equal(ph.measuredStatus, 'Within range');
  assert.ok(Math.abs(ph.predicted! - 6.4) < 0.000001);
  assert.ok(result.recommendations.some((action) => action.includes('salinity')));
});

test('water forecast is withheld for sparse or stale history while preserving measured conditions', () => {
  for (const readings of [
    [reading(-60, 7.6), reading(-30, 7.4), reading(-30, 7.4)],
    [reading(-150, 7.6), reading(-120, 7.4), reading(-90, 7.2)],
  ]) {
    const result = assessWaterAtSighting(capture, readings, DEFAULT_THRESHOLDS);
    assert.equal(result.hasForecast, false);
    assert.equal(result.conditions.find((metric) => metric.key === 'ph')?.measured, capture.sensor_snapshot?.ph);
  }
});

test('latest station mode selects that station’s newest reading without using future timestamps', () => {
  const latest = reading(-15, 7.1);
  const readings = [reading(-60, 7.6), reading(-10, 8.1, 'different-station'), reading(5, 8.4), latest];
  assert.equal(latestWaterReading(readings, capture.station_id, Date.parse(photoTime)), latest);
  assert.equal(latestWaterReading(readings, 'missing-station', Date.parse(photoTime)), undefined);
});

test('water forecast reports a threshold crossing and a wider prediction interval at the horizon', () => {
  const thresholds = { ...DEFAULT_THRESHOLDS, ph: { ...DEFAULT_THRESHOLDS.ph, min: 6.8, max: 8.5 } };
  const result = assessWaterAtSighting(capture, [
    reading(-90, 7.9), reading(-60, 7.55), reading(-30, 7.41), reading(0, 7.1),
  ], thresholds);
  const ph = result.conditions.find((metric) => metric.key === 'ph')!;

  assert.equal(ph.predictedStatus, 'Below range');
  assert.ok(ph.crossingHours !== null && ph.crossingHours > 0 && ph.crossingHours < 1);
  assert.ok(ph.predictionRange && ph.baselineRange && ph.predicted !== null);
  const [low, high] = ph.predictionRange;
  assert.ok(low < ph.predicted && ph.predicted < high);
  assert.ok(high - low > ph.baselineRange[1] - ph.baselineRange[0]);
});
