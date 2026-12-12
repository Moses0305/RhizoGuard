
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSupabaseConnection, isHttpsWebhook, validateSupabaseSettings } from './dataService.ts';
import { DEFAULT_CLOUD_CONFIG } from './seedData.ts';

const config = {
  ...DEFAULT_CLOUD_CONFIG,
  supabaseUrl: 'https://example.supabase.co',
  supabaseAnonKey: 'sb_publishable_test-key',
};

test('Supabase setup checks the three read routes with public credentials', async (t) => {
  const requests: Array<{ url: string; headers: Headers }> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requests.push({ url, headers: new Headers(options.headers) });
    assert.equal(options.method ?? 'GET', 'GET');
    return Response.json([], { status: url.includes('/ai_detections') ? 403 : 200 });
  });

  const result = await checkSupabaseConnection(config);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /ai_detections \(HTTP 403\)/);
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.headers.get('apikey'), config.supabaseAnonKey);
    assert.equal(request.headers.has('Authorization'), false);
  }

  const token = (role: string) => 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify({ role })).toString('base64url') + '.signature';
  assert.equal(validateSupabaseSettings({ ...config, supabaseAnonKey: token('anon') }), null);
  assert.ok(validateSupabaseSettings({ ...config, supabaseAnonKey: token('service_role') }));
  assert.ok(validateSupabaseSettings({ ...config, supabaseAnonKey: 'sb_secret_example' }));
  assert.ok(validateSupabaseSettings({ ...config, supabaseUrl: 'https://example.supabase.co/dashboard' }));
  await checkSupabaseConnection({ ...config, supabaseAnonKey: token('anon') });
  assert.equal(requests[3].headers.get('Authorization'), 'Bearer ' + token('anon'));
});

test('the simulator webhook accepts a receiver URL and rejects a Gmail address', () => {
  assert.equal(isHttpsWebhook('demo@gmail.com'), false);
  assert.equal(isHttpsWebhook('http://hooks.example.org/alerts'), false);
  assert.equal(isHttpsWebhook(' https://hooks.example.org/alerts '), true);
});
