import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openAuthDatabase } from './authDatabase.ts';
import { createRhizoGuardApp } from './createApp.ts';

test('registered staff accounts can sign in after restarting the server', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'rhizoguard-auth-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'accounts.sqlite');
  const staff = [
    { displayName: 'Test Admin', username: 'admin@example.test', password: 'test-admin-2026', role: 'ADMIN', stationId: 'RHIZO-STN-01', gmail: 'demo.admin@gmail.com', phone: '09170000001' },
    { displayName: 'Test Ranger', username: 'ranger@example.test', password: 'test-ranger-2026', role: 'PERSONNEL', stationId: 'RHIZO-STN-02', gmail: 'demo.ranger@gmail.com', phone: '+639170000002' },
  ];

  async function serve(check: (baseUrl: string, database: ReturnType<typeof openAuthDatabase>) => Promise<void>): Promise<void> {
    const authDatabase = openAuthDatabase(filename);
    const { app } = createRhizoGuardApp({ authDatabase, env: {} });
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      await check(`http://127.0.0.1:${address.port}/api/auth`, authDatabase);
    } finally {
      const closed = once(server, 'close');
      server.close();
      await closed;
      authDatabase.close();
    }
  }

  function post(baseUrl: string, action: string, body: object): Promise<Response> {
    return fetch(`${baseUrl}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  const dutyContact = { name: 'Duty desk', gmail: 'demo.desk@gmail.com', phone: '+639170000008' };
  const updated = { stationId: 'RHIZO-STN-02', gmail: 'updated.ranger@gmail.com', phone: '+639170000003' };

  await serve(async (baseUrl, database) => {
    const responses = await Promise.all(staff.map((account) => post(baseUrl, 'register', account)));
    assert.deepEqual(responses.map((response) => response.status), [201, 201]);
    const { account } = await responses[1].json();
    database.write((state) => {
      delete state.users.find((user) => user.id === account.id)!.contacts;
      return { ok: true };
    });

    const [admin, ranger] = await Promise.all(staff.map(async (member) => {
      const login = await post(baseUrl, 'login', { username: member.username, password: member.password });
      assert.equal(login.status, 200);
      const { session } = await login.json();
      return { Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json' };
    }));
    const route = baseUrl + '/accounts/' + account.id + '/notification-profile';
    const before = await fetch(route, { headers: admin });
    assert.equal(before.status, 200);
    assert.equal((await before.json()).contacts, null);
    assert.equal((await fetch(route, { headers: ranger })).status, 403);
    assert.equal((await fetch(route, { method: 'PATCH', headers: ranger, body: JSON.stringify(updated) })).status, 403);
    assert.equal((await fetch(route, { method: 'PATCH', headers: admin, body: JSON.stringify({ ...updated, gmail: 'invalid' }) })).status, 400);

    const saved = await fetch(route, { method: 'PATCH', headers: admin, body: JSON.stringify(updated) });
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).contacts, updated);
    const stationRoute = baseUrl + '/stations/RHIZO-STN-02/contacts';
    assert.equal((await fetch(stationRoute, { headers: ranger })).status, 403);
    const stationList = await fetch(stationRoute, { headers: admin });
    const { revision } = await stationList.json();
    const savedList = await fetch(stationRoute, {
      method: 'PATCH', headers: admin, body: JSON.stringify({ contacts: [dutyContact], revision }),
    });
    assert.equal(savedList.status, 200);
    const stale = await fetch(stationRoute, {
      method: 'PATCH', headers: admin, body: JSON.stringify({ contacts: [], revision }),
    });
    assert.equal(stale.status, 409);
  });

  await serve(async (baseUrl) => {
    for (const account of staff) {
      const login = await post(baseUrl, 'login', { username: account.username, password: account.password });
      assert.equal(login.status, 200);
      const { session } = await login.json();
      assert.equal(session.role, account.role);
      const expected = account.role === 'PERSONNEL' ? updated : account;
      assert.equal(session.stationId, expected.stationId);
      if (account.role === 'ADMIN') {
        const headers = { Authorization: 'Bearer ' + session.token };
        const first = await fetch(baseUrl + '/stations/RHIZO-STN-01/contacts', { headers });
        const second = await fetch(baseUrl + '/stations/RHIZO-STN-02/contacts', { headers });
        assert.deepEqual((await first.json()).contacts, []);
        assert.deepEqual((await second.json()).contacts, [dutyContact]);
      }
      const profile = await fetch(baseUrl + '/notification-profile', { headers: { Authorization: 'Bearer ' + session.token } });
      assert.equal(profile.status, 200);
      assert.deepEqual((await profile.json()).contacts, {
        stationId: expected.stationId, gmail: expected.gmail,
        phone: expected.phone.startsWith('09') ? '+63' + expected.phone.slice(1) : expected.phone,
      });
    }
    const duplicate = await post(baseUrl, 'register', staff[1]);
    assert.equal(duplicate.status, 409);
  });
});
