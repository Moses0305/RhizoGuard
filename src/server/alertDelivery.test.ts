
import assert from 'node:assert/strict';
import { once } from 'node:events';
import nodemailer from 'nodemailer';
import test from 'node:test';
import { createRhizoGuardApp } from './createApp.ts';
import { hashPasscode } from './aiBridge.ts';
import { VISION_IMAGE_PATHS } from '../services/seedData.ts';

test('Notify LGU uses the source station roster and reports each provider result', async (t) => {
  const { app, store } = createRhizoGuardApp({ env: {
    RESEND_API_KEY: 'test-key',
    RHIZOGUARD_ALERT_EMAIL_FROM: 'RhizoGuard <alerts@example.test>',
    TWILIO_ACCOUNT_SID: 'AC' + 'a'.repeat(32),
    TWILIO_AUTH_TOKEN: 'test-token',
    TWILIO_MESSAGING_SERVICE_SID: 'MG' + 'b'.repeat(32),
  } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;
  const realFetch = globalThis.fetch;
  const incoming: { url: string; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.ok(url.startsWith('https://api.resend.com/') || url.startsWith('https://api.twilio.com/'));
    const isEmail = url.includes('resend.com');
    incoming.push({ url, body: isEmail
      ? JSON.parse(String(options.body))
      : Object.fromEntries(new URLSearchParams(String(options.body))) });
    return isEmail ? Response.json({ id: 'email-provider-id' }) : Response.json({}, { status: 422 });
  });

  async function request(route: string, method: string, body?: object, token?: string) {
    return realFetch(base + route, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  const account = { displayName: 'Test Ranger', username: 'test.ranger', password: 'test-password' };
  const details = { stationId: 'RHIZO-STN-02', gmail: 'ranger.alert@gmail.com', phone: '09170000001' };
  const stationOne = [
    { name: 'Desk lead', gmail: 'desk.one@gmail.com', phone: '+639170000004' },
    { name: 'Patrol desk', gmail: 'desk.two@gmail.com', phone: '+639170000005' },
  ];
  const stationTwo = [{ name: 'Station 02 desk', gmail: 'station.two@gmail.com', phone: '+639170000006' }];
  store.auth.stationContacts = { 'RHIZO-STN-01': stationOne, 'RHIZO-STN-02': stationTwo };
  const unknownStation = await request('/api/auth/register', 'POST', { ...account, ...details, stationId: 'RHIZO-STN-03' });
  assert.equal(unknownStation.status, 400);
  const invalid = await request('/api/auth/register', 'POST', { ...account, ...details, gmail: 'ranger@example.test' });
  assert.equal(invalid.status, 400);
  const registered = await request('/api/auth/register', 'POST', { ...account, ...details });
  assert.equal(registered.status, 201);
  const summary = (await registered.json()).account;
  assert.equal(summary.stationId, 'RHIZO-STN-02');
  assert.equal(summary.gmail, undefined);
  const login = await request('/api/auth/login', 'POST', account);
  const { session } = await login.json();

  const upload = await request('/api/captures/upload', 'POST',
    { imageDataUrl: VISION_IMAGE_PATHS.HEALTHY, plantCondition: 'HEALTHY' }, session.token);
  assert.equal(upload.status, 201);
  const { capture } = await upload.json();
  assert.equal(capture.station_id, 'RHIZO-STN-02');
  assert.equal(capture.sensor_snapshot, undefined);

  const alert = store.alerts[0];
  const damagePhoto = { imageDataUrl: VISION_IMAGE_PATHS.HEALTHY, plantCondition: 'UNHEALTHY', mangroveStatus: 'PHYSICAL_DAMAGE' };
  const unknownPhotoStation = await request('/api/captures/upload', 'POST', { ...damagePhoto, stationId: 'RHIZO-STN-03' }, session.token);
  assert.equal(unknownPhotoStation.status, 400);
  const selectedPhotoStation = await request('/api/captures/upload', 'POST', { ...damagePhoto, stationId: 'RHIZO-STN-01' }, session.token);
  assert.equal(selectedPhotoStation.status, 201);
  const selected = await selectedPhotoStation.json();
  assert.equal(selected.capture.station_id, 'RHIZO-STN-01');
  assert.deepEqual(selected.capture.sensor_snapshot, store.readings.at(-1)?.calibrated);
  assert.equal(selected.newAlert?.station_id, 'RHIZO-STN-01');
  assert.equal(store.auth.users.find((user) => user.username === account.username)?.contacts?.stationId, 'RHIZO-STN-02');
  const notifyPath = '/api/telemetry/alerts/' + alert.id + '/notify';
  assert.equal((await request(notifyPath, 'POST')).status, 401);
  const response = await request(notifyPath, 'POST', { gmail: 'other@gmail.com', phone: '+639170000009' }, session.token);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.records.map((r: { channel: string; status: string }) => [r.channel, r.status]),
    [['SMS', 'Failed'], ['SMS', 'Failed'], ['Email', 'Sent'], ['Email', 'Sent']]);
  const emails = incoming.filter((call) => call.url.includes('resend.com')).map((call) => call.body as { to: string[]; text: string });
  assert.deepEqual(emails.flatMap((email) => email.to), stationOne.map((contact) => contact.gmail));
  assert.ok(emails[0].text.includes('Source station: ' + alert.station_id));
  assert.ok(emails[0].text.includes('Account station: RHIZO-STN-02'));
  assert.ok(emails[0].text.includes('Alert ID: ' + alert.id));
  const texts = incoming.filter((call) => call.url.includes('twilio.com')).map((call) => call.body as { To: string; Body: string });
  assert.deepEqual(texts.map((sms) => sms.To), stationOne.map((contact) => contact.phone));
  assert.ok(texts[0].Body.includes(alert.id));
  assert.deepEqual(result.drafts.map((item: { address: string }) => item.address), stationOne.map((contact) => contact.phone));
  assert.equal(alert.notifications[0].recipient, 'Station contact 1');
  assert.equal((await request(notifyPath, 'POST', {}, session.token)).status, 429);
  assert.equal(incoming.length, 4);

  // Older accounts keep their credentials and can complete their profile after signing in.
  store.auth.users.push({
    id: 'legacy-test', username: 'legacy.test', displayName: 'Legacy', role: 'PERSONNEL',
    passwordHash: hashPasscode('legacy-password'), createdAt: new Date().toISOString(),
  });
  const legacyLogin = await request('/api/auth/login', 'POST', { username: 'legacy.test', password: 'legacy-password' });
  const legacy = (await legacyLogin.json()).session;
  assert.ok(legacy.token);
  const secondAlert = { ...alert, id: 'station-two-alert', station_id: 'RHIZO-STN-02', notifications: [] };
  store.alerts.push(secondAlert);
  const second = await request('/api/telemetry/alerts/' + secondAlert.id + '/notify', 'POST', { channel: 'SMS' }, legacy.token);
  assert.equal(second.status, 200);
  assert.equal((await second.json()).drafts[0].address, stationTwo[0].phone);
  assert.equal(incoming.length, 5);
  assert.ok(incoming.at(-1)?.url.includes('twilio.com'));
  const saved = await request('/api/auth/notification-profile', 'PATCH', { ...details, gmail: 'legacy.alert@gmail.com' }, legacy.token);
  assert.equal(saved.status, 200);
  const current = await request('/api/auth/notification-profile', 'GET', undefined, session.token);
  assert.equal((await current.json()).contacts.gmail, details.gmail);
});


test('an unconfigured server offers both draft channels without logging delivery', async (t) => {
  const { app, store } = createRhizoGuardApp({ env: {} });
  const account = {
    displayName: 'Draft Ranger', username: 'draft.ranger', password: 'test-password',
    stationId: 'RHIZO-STN-02', gmail: 'draft.alert@gmail.com', phone: '+639170000002',
  };
  store.auth.users.push({
    id: 'draft-user', username: account.username, displayName: account.displayName,
    role: 'PERSONNEL', passwordHash: hashPasscode(account.password),
    contacts: { stationId: account.stationId, gmail: account.gmail, phone: account.phone },
    createdAt: new Date().toISOString(),
  });

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;
  const login = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(account),
  });
  const { session } = await login.json();
  const alert = store.alerts[0];
  const before = alert.notifications.length;
  const notify = () => fetch(base + '/api/telemetry/alerts/' + alert.id + '/notify', {
    method: 'POST', headers: { Authorization: 'Bearer ' + session.token },
  });
  const missing = await notify();
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).missingStationContacts, 'RHIZO-STN-01');
  const stationContact = { name: 'Duty desk', gmail: 'duty.desk@gmail.com', phone: '+639170000008' };
  store.auth.stationContacts = { 'RHIZO-STN-01': [stationContact] };
  const result = await notify();
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ok: true, records: [], drafts: [
    { channel: 'Email', address: stationContact.gmail, name: stationContact.name },
    { channel: 'SMS', address: stationContact.phone, name: stationContact.name },
  ] });
  assert.equal(alert.notifications.length, before);
});

test('Twilio can send from a provisioned number without a Messaging Service', async (t) => {
  const { store } = createRhizoGuardApp({ env: {} });
  const { createAlertDelivery } = await import('./alertDelivery.ts');
  const from = '+15551230001';
  const recipient = '+639170000008';
  const request = t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const form = options.body as URLSearchParams;
    assert.equal(form.get('From'), from);
    assert.equal(form.get('To'), recipient);
    assert.equal(form.get('MessagingServiceSid'), null);
    return Response.json({ sid: 'test-message', status: 'queued' }, { status: 201 });
  });
  const sender = createAlertDelivery({
    TWILIO_ACCOUNT_SID: 'AC' + 'a'.repeat(32), TWILIO_AUTH_TOKEN: 'test', TWILIO_FROM_NUMBER: from,
  }, store.alerts[0], { phone: recipient, gmail: 'unused@gmail.com' }).SMS;
  assert.ok(sender);
  assert.deepEqual(await sender(), { accepted: true, httpStatus: 201 });
  assert.equal(request.mock.callCount(), 1);
});

test('Send email uses Gmail SMTP for the source station without requesting SMS or Resend', async (t) => {
  const gmailFrom = 'rhizoguard.test@gmail.com';
  const { app, store } = createRhizoGuardApp({ env: {
    RHIZOGUARD_GMAIL_USER: gmailFrom,
    RHIZOGUARD_GMAIL_APP_PASSWORD: 'aaaa bbbb cccc dddd',
    RESEND_API_KEY: 'unused',
    RHIZOGUARD_ALERT_EMAIL_FROM: 'unused@example.test',
  } });
  const stationContact = { name: 'Duty desk', gmail: 'duty.desk@gmail.com', phone: '+639170000008' };
  store.auth.stationContacts = { 'RHIZO-STN-01': [stationContact] };
  store.auth.users.push({
    id: 'gmail-test', username: 'gmail.test', displayName: 'Gmail Test', role: 'PERSONNEL',
    passwordHash: hashPasscode('test-password'), createdAt: new Date().toISOString(),
  });

  const calls: Array<{ to: string; subject: string; text: string }> = [];
  const sender = (() => ({
    async sendMail(message: { to: string; subject: string; text: string }) {
      calls.push(message);
      return { accepted: [message.to], rejected: [] };
    },
  })) as unknown as typeof nodemailer.createTransport;
  const factory = t.mock.method(nodemailer, 'createTransport', sender);
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected provider request'); });

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;
  const login = await realFetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'gmail.test', password: 'test-password' }),
  });
  const { session } = await login.json();
  const alert = store.alerts[0];
  const response = await realFetch(base + '/api/telemetry/alerts/' + alert.id + '/notify', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'Email' }),
  });

  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.drafts, []);
  assert.equal(result.records[0].channel, 'Email');
  assert.equal(result.records[0].status, 'Sent');
  assert.equal(result.records[0].http_status, undefined);
  assert.deepEqual(calls.map((call) => call.to), [stationContact.gmail]);
  assert.ok(calls[0].text.includes('Source station: ' + alert.station_id));
  assert.equal(factory.mock.callCount(), 1);
});
