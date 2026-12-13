import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { issueSessionToken } from './aiBridge.ts';
import { openCaptureDeletions } from './captureDeletions.ts';
import { createRhizoGuardApp } from './createApp.ts';

test('removed sightings stay deleted after a restart and a stale sync', async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'rhizoguard-deletions-test-'));
  const filename = path.join(directory, 'capture-deletions.sqlite');
  context.after(() => {
    unlinkSync(filename);
    rmdirSync(directory);
  });

  const stale = createRhizoGuardApp().store;
  const capture = stale.captures[0];
  const alert = { ...stale.alerts[0], capture_id: capture.id };

  async function withServer(check: (baseUrl: string, token: string) => Promise<void>) {
    const captureDeletions = openCaptureDeletions(filename);
    const { app, store } = createRhizoGuardApp({ captureDeletions });
    const { token } = issueSessionToken('ADMIN', 'Test Admin', store.auth.sessionSecret);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      await check(`http://127.0.0.1:${address.port}`, token);
    } finally {
      const closed = once(server, 'close');
      server.close();
      await closed;
      captureDeletions.close();
    }
  }

  const remove = (baseUrl: string, token: string) => fetch(`${baseUrl}/api/captures/${capture.id}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
  });
  const assertAbsent = async (baseUrl: string, token: string) => {
    const state = await fetch(`${baseUrl}/api/telemetry/state`, { headers: { Authorization: `Bearer ${token}` } }).then((response) => response.json());
    assert.ok(state.deletedCaptureIds.includes(capture.id));
    assert.ok(state.captures.every((entry: { id: string }) => entry.id !== capture.id));
    assert.ok(state.captures.some((entry: { id: string }) => entry.id === stale.captures[1].id));
    assert.ok(state.alerts.every((entry: { capture_id?: string }) => entry.capture_id !== capture.id));
  };

  await withServer(async (baseUrl, token) => {
    assert.equal((await remove(baseUrl, token)).status, 200);
    await assertAbsent(baseUrl, token);
  });
  await withServer(async (baseUrl, token) => {
    await assertAbsent(baseUrl, token);
    const sync = await fetch(`${baseUrl}/api/telemetry/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ captures: stale.captures, alerts: [alert] }),
    });
    assert.equal(sync.status, 200);
    assert.equal((await remove(baseUrl, token)).status, 200);
    await assertAbsent(baseUrl, token);
  });
});
