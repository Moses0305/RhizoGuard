import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createInitialServerStore, dispatchProviderInference, predictMangrovePhotoWithAi } from './aiBridge.ts';
import { createRhizoGuardApp } from './createApp.ts';

test('local mode runs photo and telemetry analysis without a cloud request', async (context) => {
  const env = {
    RHIZOGUARD_AI_MODE: 'local',
    OPENAI_API_KEY: 'test-key-must-not-be-used',
    GEMINI_API_KEY: 'test-key-must-not-be-used',
    ANTHROPIC_API_KEY: 'test-key-must-not-be-used',
  };
  const requests = context.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Local analysis must not contact a cloud provider.');
  });
  const store = createInitialServerStore();
  const inputs = [
    dispatchProviderInference(store, { provider: 'gpt-astra' }, env),
    predictMangrovePhotoWithAi(store, {
      provider: 'auto',
      imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAA==',
      pixelMetrics: { greenRatio: 0.55, yellowBrownRatio: 0.08, darkShadowRatio: 0.15, meanBrightness: 0.53 },
    }, env),
  ] as const;
  const [telemetry, prediction] = await Promise.all(inputs);
  assert.equal(telemetry.integration_status, 'local');
  assert.equal(telemetry.provider, 'local');
  assert.equal(prediction.ok, true);
  assert.equal(prediction.predictedCondition, 'HEALTHY');
  assert.equal(prediction.aiAnalysis?.integration_status, 'local');
  assert.equal(requests.mock.callCount(), 0);
});

test('OpenAI analysis sends authenticated text and photo requests through the server', async (context) => {
  const apiKey = 'test-openai-project-key';
  const agentToken = 'test-rhizoguard-agent-token';
  const { app } = createRhizoGuardApp({
    env: { OPENAI_API_KEY: apiKey, RHIZOGUARD_AGENT_TOKEN: agentToken },
  });
  const server = app.listen(0, '127.0.0.1');
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const localFetch = fetch;
  const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAA==';
  const requests = context.mock.method(globalThis, 'fetch', async (
    url: Parameters<typeof fetch>[0],
    options?: Parameters<typeof fetch>[1]
  ) => {
    assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
    assert.equal(new Headers(options?.headers).get('Authorization'), `Bearer ${apiKey}`);
    const body = JSON.parse(String(options?.body));
    assert.equal(body.model, 'gpt-6.1-terra');
    assert.equal(body.store, false);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.equal(body.temperature, undefined);
    const userContent = body.messages[1].content;
    if (Array.isArray(userContent)) {
      assert.deepEqual(userContent[1], { type: 'image_url', image_url: { url: photo } });
    }
    return Response.json({
      choices: [{
        message: {
          content: JSON.stringify(Array.isArray(userContent)
            ? { predicted_condition: 'HEALTHY', mangrove_status: 'HEALTHY', confidence: 0.9 }
            : { summary: 'No recent water quality anomalies.' }),
        },
      }],
    });
  });
  function post(path: string, body: object, token?: string) {
    return localFetch(baseUrl + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });
  }

  const telemetry = { provider: 'gpt-astra', question: 'Summarize recent telemetry' };
  assert.equal((await post('/api/ai/analyze', telemetry)).status, 401);
  assert.equal(requests.mock.callCount(), 0);
  const analysis = await post('/api/ai/analyze', telemetry, agentToken);
  assert.equal(analysis.status, 200);
  const summary = await analysis.json();
  assert.equal(summary.mode, 'live_ai');
  assert.equal(summary.summary, 'No recent water quality anomalies.');

  const account = { username: 'openai-test@example.test', password: 'test-staff-password' };
  assert.equal((await post('/api/auth/register', { ...account, displayName: 'Test Ranger', stationId: 'RHIZO-STN-01', gmail: 'demo.ranger@gmail.com', phone: '+639170000003' })).status, 201);
  const login = await post('/api/auth/login', account);
  assert.equal(login.status, 200);
  const { session } = await login.json();
  const prediction = await post('/api/captures/analyze-photo', {
    imageDataUrl: photo,
    provider: 'auto',
  }, session.token);
  assert.equal(prediction.status, 200);
  assert.equal((await prediction.json()).modelVersion, 'gpt-6.1-terra');
  assert.equal(requests.mock.callCount(), 2);
});
