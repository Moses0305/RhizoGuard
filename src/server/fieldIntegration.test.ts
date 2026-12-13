import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { issueSessionToken } from './aiBridge.ts';
import { createRhizoGuardApp } from './createApp.ts';
import { openCaptureDeletions } from './captureDeletions.ts';
import { openResearchArchive } from './researchArchive.ts';

const station = 'RHIZO-STN-02';
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXwAAAABJRU5ErkJggg==';

test('station evidence and readings survive restart, enforce roles, and keep human and damage observations distinct', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'rhizoguard-field-test-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const stamp = new Date().toISOString();
  const manilaDate = new Date(Date.parse(stamp) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const delivery: Array<{ to: string[]; text: string }> = [];
  const originalFetch = globalThis.fetch;
  context.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, options?: RequestInit) => {
    if (input === 'https://api.resend.com/emails') {
      delivery.push(JSON.parse(String(options?.body)));
      return Promise.resolve(Response.json({ id: 'provider-test-id' }));
    }
    return originalFetch(input, options);
  });

  async function withServer(check: (request: (
    endpoint: string, role?: 'ADMIN' | 'VIEWER' | 'DEVICE', payload?: unknown, method?: string
  ) => Promise<Response>, archive: ReturnType<typeof openResearchArchive>) => Promise<void>) {
    const archive = openResearchArchive(join(directory, 'research.sqlite'));
    const captureDeletions = openCaptureDeletions(join(directory, 'capture-deletions.sqlite'));
    const { app, store } = createRhizoGuardApp({
      researchArchive: archive, captureDeletions,
      env: {
        RHIZOGUARD_DEVICE_API_KEY: 'device-test', RHIZOGUARD_AUTO_NOTIFY: 'true',
        RESEND_API_KEY: 'example-test', RHIZOGUARD_ALERT_EMAIL_FROM: 'test@example.org', APP_URL: 'https://dashboard.example.org/',
      },
    });
    store.auth.stationContacts = { [station]: [
      { name: 'Station desk', gmail: 'field@example.org', phone: '+639171234567' },
    ] };
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    try {
      await check((endpoint, role, payload, method = payload ? 'POST' : 'GET') => {
        const headers: Record<string, string> = {};
        if (role === 'DEVICE') headers['x-device-api-key'] = 'device-test';
        else if (role) headers.Authorization = 'Bearer ' + issueSessionToken(role, 'Test account', store.auth.sessionSecret).token;
        if (payload) headers['Content-Type'] = 'application/json';
        return fetch(`http://127.0.0.1:${address.port}${endpoint}`, { method, headers, body: payload ? JSON.stringify(payload) : undefined });
      }, archive);
    } finally {
      const closed = once(server, 'close');
      server.close();
      await closed;
      archive.close();
      captureDeletions.close();
    }
  }

  await withServer(async (request) => {
    for (const endpoint of ['/api/telemetry/state', '/api/telemetry/audit', '/api/events/stream', '/api/ai/context',
      '/api/telemetry/archive/captures', '/api/telemetry/evidence/field-frame']) {
      assert.equal((await request(endpoint)).status, 401);
    }
    assert.equal((await request('/api/telemetry/audit', 'VIEWER')).status, 403);
    assert.equal((await request('/api/captures/field-frame', 'VIEWER', undefined, 'DELETE')).status, 403);
    assert.equal((await request('/api/devices/heartbeat', 'DEVICE', { device_id: 'RHIZO-STN-01', firmware_mode: 'GATEWAY_READY' })).status, 200);
    const readings = Array.from({ length: 100 }, (_, index) => ({
      id: `test-rd-${index}`, timestamp: stamp,
      esp32_sensors: { ph: 7.4, ec_ms_cm: 37, salinity_ppt: 22, water_temp_c: 27, water_level_cm: 64 },
    }));
    assert.equal((await request('/api/ingest/readings', 'DEVICE', { station_id: station, readings })).status, 200);
    const capture = { id: 'field-frame', image_url: image, station_id: station, timestamp: stamp };
    assert.equal((await request('/api/ingest/captures', 'DEVICE', capture)).status, 200);
    const detections = {
      capture_id: 'field-frame', mangrove_status: 'PHYSICAL_DAMAGE', human_detected: true,
      physical_damage_detected: true, confidence: 0.91,
      detections: [{ label: 'person', category: 'HUMAN_PRESENCE', confidence: 0.9, bbox: [1, 1, 160, 160] }],
    };
    const recorded = await request('/api/ingest/detections', 'DEVICE', detections).then((res) => res.json());
    assert.deepEqual(recorded.alerts.map((alert: { severity: string }) => alert.severity), ['critical', 'observation']);
    await request('/api/ingest/captures', 'DEVICE', capture);
    await request('/api/ingest/detections', 'DEVICE', detections);
    assert.equal(delivery.length, 1);
    assert.deepEqual(delivery[0].to, ['field@example.org']);
    assert.match(delivery[0].text, /https:\/\/dashboard\.example\.org\/\?sighting=field-frame/);
  });

  await withServer(async (request, archive) => {
    const evidence = await request('/api/telemetry/evidence/field-frame', 'VIEWER').then((res) => res.json());
    assert.equal(evidence.capture.image_url, image);
    assert.equal(evidence.capture.human_detected, true);
    const water = await request('/api/telemetry/evidence/field-frame/water', 'VIEWER').then((res) => res.json());
    assert.equal(water.readings.length, 100);
    assert.ok(archive.hasReading('test-rd-0'));
    const archived = await request(`/api/telemetry/archive/captures?station=${station}&from=${manilaDate}&through=${manilaDate}`, 'VIEWER')
      .then((res) => res.json());
    assert.equal(archived.records.length, 1);
    assert.equal(archived.records[0].id, 'field-frame');
    const state = await request('/api/telemetry/state', 'VIEWER').then((res) => res.json());
    assert.deepEqual(state.auditLogs, []);
    assert.equal(state.stationDevices['RHIZO-STN-01'].status, 'ONLINE');
    assert.equal(state.stationDevices[station].status, 'ONLINE');
    assert.equal((await request('/api/captures/field-frame', 'ADMIN', undefined, 'DELETE')).status, 200);
    assert.equal((await request('/api/telemetry/evidence/field-frame', 'VIEWER')).status, 404);
    assert.equal(archive.find('captures', 'field-frame'), undefined);
  });
});
