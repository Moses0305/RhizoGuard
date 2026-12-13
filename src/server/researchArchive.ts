import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ServerTelemetryStore } from './aiBridge.ts';
import type { IncidentAlert, SensorReading, VisionCapture } from '../types/telemetry.ts';

type RecordByKind = { readings: SensorReading; captures: VisionCapture; alerts: IncidentAlert };
export type ArchiveKind = keyof RecordByKind;
type ArchiveRecord = RecordByKind[ArchiveKind];
type StoredRecord = { payload: string; object_id: string | null };

export function openResearchArchive(filename: string) {
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS image_objects (
      id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS observations (
      kind TEXT NOT NULL, id TEXT NOT NULL, station TEXT NOT NULL,
      recorded_at INTEGER NOT NULL, capture_id TEXT, payload TEXT NOT NULL,
      object_id TEXT REFERENCES image_objects(id), PRIMARY KEY (kind, id)
    );
    CREATE INDEX IF NOT EXISTS observations_time ON observations(kind, recorded_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS observations_station ON observations(kind, station, recorded_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS observations_capture ON observations(capture_id);
    CREATE TABLE IF NOT EXISTS monitoring_state (id INTEGER PRIMARY KEY CHECK(id = 1), payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS automatic_delivery (
      key TEXT PRIMARY KEY, claimed_at TEXT NOT NULL, outcome TEXT
    );
  `);
  const writeObject = db.prepare('INSERT OR IGNORE INTO image_objects VALUES (?, ?, ?)');
  const readObject = db.prepare('SELECT mime, bytes FROM image_objects WHERE id = ?');
  const upsert = db.prepare(`
    INSERT INTO observations VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(kind, id) DO UPDATE SET station=excluded.station, recorded_at=excluded.recorded_at,
      capture_id=excluded.capture_id, payload=excluded.payload, object_id=excluded.object_id
    WHERE observations.payload != excluded.payload OR observations.object_id IS NOT excluded.object_id
  `);
  const hasObservation = db.prepare('SELECT 1 FROM observations WHERE kind = ? AND id = ?');
  const readById = db.prepare('SELECT payload, object_id FROM observations WHERE kind = ? AND id = ?');
  const deleteEvidence = db.prepare("DELETE FROM observations WHERE (kind = 'captures' AND id = ?) OR capture_id = ?");
  const pruneObjects = db.prepare('DELETE FROM image_objects WHERE NOT EXISTS (SELECT 1 FROM observations WHERE object_id = image_objects.id)');
  const claim = db.prepare('INSERT OR IGNORE INTO automatic_delivery (key, claimed_at) VALUES (?, ?)');
  const complete = db.prepare('UPDATE automatic_delivery SET outcome = ? WHERE key = ?');
  const lookupDelivery = db.prepare('SELECT outcome FROM automatic_delivery WHERE key = ?');
  const imageCache = new Map<string, { source: string; id: string }>();
  let deleted = new Set<string>();

  function decode(row: StoredRecord): ArchiveRecord {
    const record = JSON.parse(row.payload) as ArchiveRecord;
    if (row.object_id && 'image_url' in record) {
      const object = readObject.get(row.object_id);
      if (object?.bytes instanceof Uint8Array && typeof object.mime === 'string') {
        record.image_url = `data:${object.mime};base64,${Buffer.from(object.bytes).toString('base64')}`;
      }
    }
    return record;
  }

  function find<K extends ArchiveKind>(kind: K, id: string): RecordByKind[K] | undefined {
    const row = readById.get(kind, id) as StoredRecord | undefined;
    return row && decode(row) as RecordByKind[K];
  }

  function save(store: ServerTelemetryStore, extra: Partial<{ [K in ArchiveKind]: RecordByKind[K][] }> = {}) {
    const nextDeleted = new Set(store.deletedCaptureIds);
    let cleanObjects = false;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const kind of ['readings', 'captures', 'alerts'] as const) {
        for (const record of [...(extra[kind] ?? []), ...store[kind]] as ArchiveRecord[]) {
          const at = Date.parse(record.timestamp);
          const captureId = 'capture_id' in record ? record.capture_id ?? null : null;
          if (!Number.isFinite(at) || !record.id ||
              (kind === 'captures' && nextDeleted.has(record.id)) ||
              (captureId && nextDeleted.has(captureId))) continue;
          let objectId: string | null = null;
          let payload = record;
          if ('image_url' in record) {
            const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([\w+/=]+)$/i.exec(record.image_url);
            if (match) {
              const cached = imageCache.get(record.id);
              if (cached?.source === record.image_url) {
                objectId = cached.id;
              } else {
                const bytes = Buffer.from(match[2], 'base64');
                objectId = createHash('sha256').update(match[1]).update(bytes).digest('hex');
                writeObject.run(objectId, match[1], bytes);
                cleanObjects ||= Boolean(cached);
                imageCache.set(record.id, { source: record.image_url, id: objectId });
              }
              payload = { ...record, image_url: '' };
            } else if (imageCache.delete(record.id)) {
              cleanObjects = true;
            }
          }
          upsert.run(kind, record.id, record.station_id, at, captureId, JSON.stringify(payload), objectId);
        }
      }
      for (const id of nextDeleted) {
        if (!deleted.has(id)) {
          deleteEvidence.run(id, id);
          cleanObjects = true;
        }
      }
      if (cleanObjects) pruneObjects.run();
      const { calibration, thresholds, deviceStatus, stationDevices, auditLogs, lastSyncedAt } = store;
      db.prepare('INSERT OR REPLACE INTO monitoring_state VALUES (1, ?)').run(JSON.stringify({
        calibration, thresholds, deviceStatus, stationDevices, auditLogs, lastSyncedAt,
        readings: store.readings.map(({ id }) => id),
        captures: store.captures.map(({ id }) => id),
        alerts: store.alerts.map(({ id }) => id),
      }));
      db.exec('COMMIT');
      deleted = nextDeleted;
    } catch (error) {
      db.exec('ROLLBACK');
      imageCache.clear();
      throw error;
    }
    const currentIds = new Set(store.captures.map(({ id }) => id));
    for (const id of imageCache.keys()) if (!currentIds.has(id)) imageCache.delete(id);
  }

  function restore(store: ServerTelemetryStore) {
    const row = db.prepare('SELECT payload FROM monitoring_state WHERE id = 1').get();
    if (typeof row?.payload !== 'string') return;
    const state = JSON.parse(row.payload) as Pick<ServerTelemetryStore,
      'calibration' | 'thresholds' | 'deviceStatus' | 'stationDevices' | 'auditLogs' | 'lastSyncedAt'> &
      Record<ArchiveKind, string[]>;
    const { readings, captures, alerts, ...settings } = state;
    function readRecent<K extends ArchiveKind>(kind: K, ids: string[]) {
      return ids.flatMap((id) => {
        const record = find(kind, id);
        return record ? [record] : [];
      });
    }
    Object.assign(store, settings);
    store.stationDevices ??= {};
    store.readings = readRecent('readings', readings);
    store.captures = readRecent('captures', captures);
    store.alerts = readRecent('alerts', alerts);
    store.seenReadingIds = new Set(store.readings.map(({ id }) => id));
  }

  return {
    save,
    restore,
    find,
    hasReading: (id: string) => Boolean(hasObservation.get('readings', id)),
    list<K extends ArchiveKind>(kind: K, from: number, until: number, station: string, offset: number, limit: number) {
      const sql = 'SELECT payload, object_id FROM observations WHERE kind = ? AND recorded_at >= ? AND recorded_at < ?' +
        (station ? ' AND station = ?' : '') + ' ORDER BY recorded_at DESC, id DESC LIMIT ? OFFSET ?';
      const args = station ? [kind, from, until, station, limit + 1, offset] : [kind, from, until, limit + 1, offset];
      const rows = db.prepare(sql).all(...args) as StoredRecord[];
      return { records: rows.slice(0, limit).map(decode) as RecordByKind[K][], hasMore: rows.length > limit };
    },
    claimDelivery: (key: string) => claim.run(key, new Date().toISOString()).changes === 1,
    completeDelivery: (key: string, outcome: string) => complete.run(outcome, key),
    deliveryOutcome: (key: string) => lookupDelivery.get(key)?.outcome,
    close: () => db.close(),
  };
}
