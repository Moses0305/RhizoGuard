import { useEffect, useState } from 'react';
import { DashboardDialog } from './DashboardDialog';
import { RecordDateFilter } from './RecordDateFilter';
import { fetchResearchArchive, type ResearchRecordKind } from '../services/aiClient';
import type { IncidentAlert, SensorReading, VisionCapture } from '../types/telemetry';
import { formatFullTimestamp, formatHealthStatusLabel } from '../utils/telemetryLogic';
import { STATIONS } from '../utils/stations';

type Props = { onInspect: (capture: VisionCapture) => void };

export function ResearchArchiveView({ onInspect }: Props) {
  const [kind, setKind] = useState<ResearchRecordKind>('captures');
  const [station, setStation] = useState('');
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [offset, setOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [records, setRecords] = useState<Array<VisionCapture | SensorReading | IncidentAlert>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [compared, setCompared] = useState<VisionCapture[]>([]);
  const [showComparison, setShowComparison] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void fetchResearchArchive(kind, { station, from, through, offset }, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setRecords(data.records);
        setNextOffset(data.nextOffset);
      })
      .catch((reason: Error) => {
        if (controller.signal.aborted) return;
        setRecords([]);
        setNextOffset(null);
        setError(reason.message);
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [kind, station, from, through, offset]);

  function toggleCapture(capture: VisionCapture) {
    setCompared((current) => {
      if (current.some((item) => item.id === capture.id)) return current.filter((item) => item.id !== capture.id);
      return [...current, capture].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    });
  }

  return (
    <section aria-labelledby="archive-heading" className="space-y-5">
      <div>
        <h1 id="archive-heading" className="page-heading">Research archive</h1>
        <p className="page-description mt-2">Browse dated sightings, water readings, and alerts from both Tawsan Mangrove Forest Ecopark stations.</p>
      </div>
      <div className="estuarine-glass p-4 flex flex-wrap items-end gap-4">
        <label className="grid gap-1 text-xs text-[var(--muted)]">Record type
          <select className="secondary-action px-2 text-sm" value={kind} onChange={(event) => {
            setKind(event.target.value as ResearchRecordKind); setOffset(0);
          }}>
            <option value="captures">Sightings</option><option value="readings">Water readings</option><option value="alerts">Alerts</option>
          </select>
        </label>
        <label className="grid gap-1 text-xs text-[var(--muted)]">Station
          <select className="secondary-action px-2 text-sm" value={station} onChange={(event) => {
            setStation(event.target.value); setOffset(0); setCompared([]);
          }}>
            <option value="">Both stations</option>
            {STATIONS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <RecordDateFilter from={from} through={through} onFrom={(date) => { setFrom(date); setOffset(0); }}
          onThrough={(date) => { setThrough(date); setOffset(0); }} />
      </div>
      {kind === 'captures' && <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm text-[var(--muted)]">Select two photos from the same station to compare them ({compared.length}/2).</span>
        <button className="primary-action px-3 text-sm" type="button" disabled={compared.length !== 2}
          onClick={() => setShowComparison(true)}>Compare photos</button>
        {compared.length > 0 && <button type="button" className="secondary-action px-3 text-sm" onClick={() => setCompared([])}>Clear selection</button>}
      </div>}
      {loading ? <p role="status">Loading archive...</p> : error ? <p role="alert">{error}</p> : records.length === 0 ? (
        <p role="status">No archive records match these filters.</p>
      ) : (
        <ul className={kind === 'captures' ? 'grid gap-4 sm:grid-cols-2 xl:grid-cols-4' : 'grid gap-2'}>
          {records.map((record) => (
            <li key={record.id} className="estuarine-glass p-3 space-y-2">
              <p className="text-xs text-[var(--muted)]">{record.station_id} · {formatFullTimestamp(record.timestamp)} PHT</p>
              {'image_url' in record ? (
                <>
                  <img className="w-full aspect-video rounded-lg object-cover" loading="lazy" src={record.image_url} alt="Station sighting" />
                  <p className="text-sm font-semibold">{formatHealthStatusLabel(record.mangrove_status)}</p>
                  <div className="flex flex-wrap gap-2">
                    <button className="secondary-action px-2 text-xs" type="button" onClick={() => onInspect(record)}>Inspect photo</button>
                    <button className="secondary-action px-2 text-xs" type="button"
                      aria-pressed={compared.some((item) => item.id === record.id)}
                      disabled={!compared.some((item) => item.id === record.id) &&
                        (compared.length >= 2 || compared.some((item) => item.station_id !== record.station_id))}
                      onClick={() => toggleCapture(record)}>
                      {compared.some((item) => item.id === record.id) ? 'Remove selection' : 'Select for comparison'}
                    </button>
                  </div>
                </>
              ) : 'calibrated' in record ? (
                <p className="text-sm tabular-nums">
                  {record.calibrated.ph.toFixed(2)} pH · {record.calibrated.ec_ms_cm.toFixed(2)} mS/cm · {record.calibrated.salinity_ppt.toFixed(1)} ppt · {record.calibrated.water_temp_c.toFixed(1)} °C · {record.calibrated.water_level_cm.toFixed(1)} cm
                </p>
              ) : (
                <><p className="text-sm font-semibold capitalize">{record.severity} · {record.title}</p><p className="text-sm">{record.description}</p></>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        {offset > 0 && <button className="secondary-action px-3 text-sm" type="button" disabled={loading}
          onClick={() => setOffset(Math.max(0, offset - (kind === 'captures' ? 8 : 40)))}>Previous page</button>}
        {nextOffset !== null && <button className="secondary-action px-3 text-sm" type="button" disabled={loading}
          onClick={() => setOffset(nextOffset)}>Next page</button>}
      </div>
      {showComparison && compared.length === 2 && (
        <DashboardDialog titleId="comparison-heading" onClose={() => setShowComparison(false)} width="max-w-5xl">
          <div className="space-y-4 p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 id="comparison-heading" className="section-heading">Sighting comparison · {compared[0].station_id}</h2>
              <button type="button" className="secondary-action px-3 text-sm" onClick={() => setShowComparison(false)}>Close</button>
            </div>
            <p className="text-sm text-[var(--muted)]">Use photos of the same trees and framing when comparing visible condition. Lighting and viewpoint can affect the estimates.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              {compared.map((photo) => (
                <figure key={photo.id} className="space-y-2">
                  <img className="w-full max-h-[50vh] aspect-video rounded-xl bg-black/10 object-contain" src={photo.image_url} alt="Sighting selected for comparison" />
                  <figcaption className="text-sm">
                    <p className="font-semibold">{formatFullTimestamp(photo.timestamp)} PHT · {formatHealthStatusLabel(photo.mangrove_status)}</p>
                    <p className="tabular-nums text-[var(--muted)]">Discoloration {photo.discoloration_score === undefined ? '—' : Math.round(photo.discoloration_score * 100) + '%'} · Leaves {photo.leaf_count ?? '—'} · Canopy {photo.canopy_coverage_pct === undefined ? '—' : photo.canopy_coverage_pct + '%'}</p>
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        </DashboardDialog>
      )}
    </section>
  );
}
