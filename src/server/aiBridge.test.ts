import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRhizoGuardApp } from './createApp.ts';
import { normalizeVercelRequestUrl } from './vercelHandler.ts';
import { classifyMangroveFromPixels } from '../utils/imageFeatureExtractor.ts';
import {
  authenticateAccountLogin,
  authenticateRoleLogin,
  buildAnthropicToolsSchema,
  buildOpenAiToolsSchema,
  buildOpenApiSpec,
  claimInitialPasscode,
  createInitialServerStore,
  deleteUploadedPlantCapture,
  dispatchProviderInference,
  getAiCapabilities,
  getAuthStatus,
  handleMcpJsonRpc,
  hashPasscode,
  ingestBatchReadings,
  issueSessionToken,
  listRegisteredAccounts,
  markDeviceOffline,
  parseStructuredAiJson,
  predictMangrovePhotoWithAi,
  processHeartbeat,
  recordLogoutAudit,
  registerUploadedPlantCapture,
  registerUserAccount,
  sanitizeUploadedImageSource,
  updateAccountRoleByAdmin,
  updateRangerPasscodeByAdmin,
  updateThresholdsWithAudit,
  updateUploadedPlantCapture,
  validateAnalyzeInput,
  validateExternalBaseUrl,
  validateRolePermission,
  verifyAgentBearerToken,
  verifyDeviceApiKey,
  verifyPasscodeHash,
  verifySessionToken,
} from './aiBridge.ts';

test('getAiCapabilities detects configured Gemini 4 Hydrogen, OpenAI GPT Astra, and Anthropic Claude Opus 5.5 without exposing secrets', () => {
  const caps = getAiCapabilities({
    GEMINI_API_KEY: 'AIza-test-secret',
    GEMINI_HYDROGEN_MODEL: 'gemini-4-hydrogen',
    OPENAI_API_KEY: 'sk-test-openai',
    GPT_ASTRA_MODEL: 'gpt-astra',
    ANTHROPIC_API_KEY: '',
    CLAUDE_OPUS_MODEL: 'claude-opus-5-5',
    RHIZOGUARD_AGENT_TOKEN: 'agent-secret',
  });

  const gemini = caps.providers.find((p) => p.id === 'gemini-4-hydrogen');
  const gpt = caps.providers.find((p) => p.id === 'gpt-astra');
  const claude = caps.providers.find((p) => p.id === 'claude-opus-5.5');
  assert.equal(gemini?.configured, true);
  assert.equal(gemini?.model, 'gemini-4-hydrogen');
  assert.equal(gpt?.configured, true);
  assert.equal(gpt?.model, 'gpt-6.1-terra');
  assert.equal(claude?.configured, false);
  assert.equal(claude?.model, 'claude-opus-5-5');
  assert.equal(caps.agentAuthRequired, true);
  assert.equal(JSON.stringify(caps).includes('sk-test-openai'), false);
  assert.equal(JSON.stringify(caps).includes('AIza-test-secret'), false);
});

test('validateExternalBaseUrl rejects loopback, private IP, and non-https URLs (SSRF safeguard)', () => {
  assert.equal(
    validateExternalBaseUrl('http://127.0.0.1:8080/v1', 'https://api.openai.com/v1'),
    'https://api.openai.com/v1'
  );
  assert.equal(
    validateExternalBaseUrl('https://169.254.169.254/latest', 'https://api.openai.com/v1'),
    'https://api.openai.com/v1'
  );
  assert.equal(
    validateExternalBaseUrl('https://gateway.example.com/v1/', 'https://api.openai.com/v1'),
    'https://gateway.example.com/v1'
  );
});

test('verifyAgentBearerToken validates Bearer secrets safely when configured', () => {
  assert.equal(verifyAgentBearerToken(undefined, undefined), true);
  assert.equal(verifyAgentBearerToken(undefined, 'my-secret'), false);
  assert.equal(verifyAgentBearerToken('Bearer wrong', 'my-secret'), false);
  assert.equal(verifyAgentBearerToken('Bearer my-secret', 'my-secret'), true);
});

test('OpenAI GPT Astra, Anthropic Claude Opus 5.5, and OpenAPI 3.1 schemas are valid and complete', () => {
  const openaiTools = buildOpenAiToolsSchema();
  const anthropicTools = buildAnthropicToolsSchema();
  const openapi = buildOpenApiSpec('https://rhizoguard.example.com');

  assert.equal(openaiTools.length, 6);
  assert.equal(openaiTools[0].type, 'function');
  assert.equal(anthropicTools.length, 6);
  assert.ok('input_schema' in anthropicTools[0]);
  assert.equal(openapi.openapi, '3.1.0');
  assert.ok('/api/ai/analyze' in openapi.paths);
});

test('MCP JSON-RPC 2.0 handler supports initialize, tools/list, and tools/call mutations', () => {
  const store = createInitialServerStore('2026-12-09T11:00:00Z');

  const initRes = handleMcpJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, store);
  assert.equal(initRes.status, 200);
  assert.equal(
    (initRes.body.result as { serverInfo: { name: string } }).serverInfo.name,
    'rhizoguard-mcp'
  );

  const listRes = handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, store);
  assert.equal((listRes.body.result as { tools: unknown[] }).tools.length, 6);

  const verifyRes = handleMcpJsonRpc(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'verify_vision_sighting',
        arguments: {
          capture_id: 'cap-106',
          verification_status: 'Confirmed Threat',
          notes: 'Verified by Claude Opus 5.5 field agent',
        },
      },
    },
    store
  );
  assert.equal(verifyRes.status, 200);
  assert.equal(store.captures.find((c) => c.id === 'cap-106')?.verification_status, 'Confirmed Threat');
});

test('dispatchProviderInference returns structured synthesis fallback when server key is absent and parses fenced JSON cleanly', async () => {
  const store = createInitialServerStore('2026-12-09T11:00:00Z');
  const validated = validateAnalyzeInput({
    provider: 'claude-opus-5.5',
    captureId: 'cap-106',
  });
  assert.equal(validated.ok, true);

  const result = await dispatchProviderInference(store, validated.data!, {});
  assert.equal(result.ok, true);
  assert.equal(result.provider, 'claude-opus-5.5');
  assert.equal(result.model, 'claude-opus-5-5');
  assert.equal(result.mode, 'preview_synthesis');
  assert.equal(result.integration_status, 'server_key_required');
  assert.ok(result.visual_indicator_summary.length > 10);
  assert.equal(/diagnos/i.test(result.visual_indicator_summary), false);
  assert.ok(result.recommended_actions.length >= 1);

  const parsed = parseStructuredAiJson(
    '```json\n{"summary":"All clear","visual_indicator_summary":"No leaf stress observed","urgency_level":"normal","recommended_actions":["Monitor tide"]}\n```'
  );
  assert.equal(parsed?.summary, 'All clear');
  assert.equal(parsed?.visual_indicator_summary, 'No leaf stress observed');
  assert.equal(parsed?.urgency_level, 'normal');
});

test('validateRolePermission and verifyDeviceApiKey enforce RBAC and gateway API keys', () => {
  assert.equal(validateRolePermission('PERSONNEL', ['ADMIN']).allowed, false);
  assert.equal(validateRolePermission('PERSONNEL', ['ADMIN', 'PERSONNEL']).allowed, true);
  assert.equal(validateRolePermission('ADMIN', ['ADMIN']).allowed, true);

  assert.equal(verifyDeviceApiKey(undefined, undefined), true);
  assert.equal(verifyDeviceApiKey(undefined, 'pi-gateway-key'), false);
  assert.equal(verifyDeviceApiKey('wrong-key', 'pi-gateway-key'), false);
  assert.equal(verifyDeviceApiKey('pi-gateway-key', 'pi-gateway-key'), true);
});

test('ingestBatchReadings deduplicates replayed IDs and quarantines out-of-physics sensor faults', () => {
  const store = createInitialServerStore('2026-12-10T02:00:00Z');
  const batch = {
    station_id: 'RHIZO-STN-01',
    readings: [
      {
        id: 'gw-test-1',
        timestamp: '2026-12-10T02:01:00Z',
        esp32_sensors: { ph: 7.35, ec_ms_cm: 37.8, salinity_ppt: 24.0, water_temp_c: 28.0, water_level_cm: 65.0 },
      },
      {
        id: 'gw-test-fault',
        timestamp: '2026-12-10T02:02:00Z',
        esp32_sensors: { ph: 99.9, ec_ms_cm: 38.0, salinity_ppt: 24.0, water_temp_c: 28.0, water_level_cm: 65.0 },
      },
    ],
  };

  const first = ingestBatchReadings(store, batch);
  assert.equal(first.ok, true);
  assert.equal(first.ingestedCount, 1);
  assert.equal(first.flaggedFaults, 1);
  assert.equal(first.deduplicatedCount, 0);

  const replay = ingestBatchReadings(store, batch);
  assert.equal(replay.ok, true);
  assert.equal(replay.ingestedCount, 0);
  assert.equal(replay.deduplicatedCount, 2);
});

test('markDeviceOffline, processHeartbeat, and updateThresholdsWithAudit update state and audit logs', () => {
  const store = createInitialServerStore('2026-12-10T02:00:00Z');
  const initialLogs = store.auditLogs.length;

  const off = markDeviceOffline(store, 'ADMIN', 'Simulated link loss');
  assert.equal(off.ok, true);
  assert.equal(off.deviceStatus.status, 'OFFLINE');
  assert.equal(off.alert?.source, 'DEVICE_HEARTBEAT');

  const hb = processHeartbeat(store, { device_id: 'RHIZO-STN-01', firmware_mode: 'GATEWAY_READY' });
  assert.equal(hb.deviceStatus.status, 'ONLINE');
  assert.equal(hb.deviceStatus.firmware_mode, 'GATEWAY_READY');

  const badThresh = updateThresholdsWithAudit(store, 'ADMIN', {
    ...store.thresholds,
    ph: { min: 7.0, max: 8.5, source: '' },
  });
  assert.equal(badThresh.ok, false);

  const goodThresh = updateThresholdsWithAudit(store, 'ADMIN', {
    ...store.thresholds,
    ph: { min: 6.6, max: 8.4, source: 'DENR DAO 2016-08 Class SC Marine/Estuarine Water Quality' },
  });
  assert.equal(goodThresh.ok, true);
  assert.equal(goodThresh.thresholds?.ph.updated_by, 'ADMIN');
  assert.ok(store.auditLogs.length >= initialLogs + 2);
});

test('scrypt passcode hashing and HMAC session tokens validate integrity and expiration', () => {
  const hash = hashPasscode('CanopyWatch2026!');
  assert.equal(verifyPasscodeHash('CanopyWatch2026!', hash), true);
  assert.equal(verifyPasscodeHash('wrong-pass', hash), false);

  const secret = 'test-signing-secret-32-chars-minimum';
  const session = issueSessionToken('PERSONNEL', 'Ranger Cruz', secret, 60_000);
  assert.equal(session.landingTab, 'alerts');

  const verified = verifySessionToken(`Bearer ${session.token}`, secret);
  assert.equal(verified.valid, true);
  assert.equal(verified.role, 'PERSONNEL');
  assert.equal(verified.displayName, 'Ranger Cruz');
  assert.equal(verified.landingTab, 'alerts');

  // Tampered payload fails verification
  const tampered = `${session.token.slice(0, -3)}xxx`;
  assert.equal(verifySessionToken(`Bearer ${tampered}`, secret).valid, false);

  // Expired token fails verification
  const expired = issueSessionToken('ADMIN', 'Admin Lead', secret, -1000);
  assert.equal(verifySessionToken(`Bearer ${expired.token}`, secret).valid, false);
});

test('claimInitialPasscode, env overrides, and authenticateRoleLogin enforce role hierarchy and direct routing', () => {
  const store = createInitialServerStore('2026-12-10T02:00:00Z');
  const emptyEnv = {};

  assert.deepEqual(getAuthStatus(store, emptyEnv), {
    adminConfigured: false,
    rangerConfigured: false,
    adminViaEnv: false,
    rangerViaEnv: false,
    hasAdminAccount: false,
    rangerInviteRequired: false,
    accountCount: 0,
  });

  // Legacy Viewer role login is rejected cleanly
  const blockedViewer = authenticateRoleLogin(store, { role: 'VIEWER', displayName: 'Guest' }, emptyEnv);
  assert.equal(blockedViewer.ok, false);
  assert.equal(blockedViewer.status, 400);

  // Admin login before first-run setup signals setupRequired
  const uninitAdmin = authenticateRoleLogin(store, { role: 'ADMIN', passcode: 'Admin1234' }, emptyEnv);
  assert.equal(uninitAdmin.ok, false);
  assert.equal(uninitAdmin.setupRequired, true);

  // First-run Admin setup succeeds once and locks with 409 afterward
  const adminSetup = claimInitialPasscode(store, { role: 'ADMIN', passcode: 'AdminPass#2026' }, emptyEnv);
  assert.equal(adminSetup.ok, true);
  assert.equal(adminSetup.session?.landingTab, 'overview');
  const secondClaim = claimInitialPasscode(store, { role: 'ADMIN', passcode: 'AnotherPass#1' }, emptyEnv);
  assert.equal(secondClaim.ok, false);
  assert.equal(secondClaim.status, 409);

  // Admin sets Ranger passcode and Ranger logs in directly to Alerts Patrol Queue
  const setRanger = updateRangerPasscodeByAdmin(store, { passcode: 'RangerPatrol#1' }, emptyEnv);
  assert.equal(setRanger.ok, true);
  const badRanger = authenticateRoleLogin(store, { role: 'PERSONNEL', passcode: 'WrongPass' }, emptyEnv);
  assert.equal(badRanger.ok, false);
  assert.equal(badRanger.status, 401);

  const rangerLogin = authenticateRoleLogin(
    store,
    { role: 'PERSONNEL', passcode: 'RangerPatrol#1', displayName: 'Ranger Santos' },
    emptyEnv
  );
  assert.equal(rangerLogin.ok, true);
  assert.equal(rangerLogin.session?.role, 'PERSONNEL');
  assert.equal(rangerLogin.session?.landingTab, 'alerts');

  // Environment variable secret overrides stored hash
  const envWithSecret = { RHIZOGUARD_ADMIN_PASSCODE: 'EnvAdminSecret!' };
  const oldPassAttempt = authenticateRoleLogin(store, { role: 'ADMIN', passcode: 'AdminPass#2026' }, envWithSecret);
  assert.equal(oldPassAttempt.ok, false);
  const envPassAttempt = authenticateRoleLogin(store, { role: 'ADMIN', passcode: 'EnvAdminSecret!' }, envWithSecret);
  assert.equal(envPassAttempt.ok, true);
});

test('registerUserAccount, authenticateAccountLogin, and updateAccountRoleByAdmin enforce hierarchy and support an assigned Viewer role', () => {
  const store = createInitialServerStore('2026-12-10T02:00:00Z');
  const emptyEnv = {};
  const contacts = { stationId: 'RHIZO-STN-01', gmail: 'demo.ranger@gmail.com', phone: '+639170000001' };

  // First Admin registration succeeds cleanly, duplicate username is rejected (409)
  const firstAdmin = registerUserAccount(
    store,
    {
      ...contacts,
      displayName: 'Engr. Reyes',
      username: 'engr.reyes@menro.gov.ph',
      password: 'AdminPassword#1',
      role: 'ADMIN',
    },
    emptyEnv
  );
  assert.equal(firstAdmin.ok, true);
  assert.equal(firstAdmin.account?.role, 'ADMIN');

  const dupAdmin = registerUserAccount(
    store,
    {
      displayName: 'Duplicate User',
      username: 'engr.reyes@menro.gov.ph',
      password: 'AdminPassword#1',
      role: 'PERSONNEL',
    },
    emptyEnv
  );
  assert.equal(dupAdmin.ok, false);
  assert.equal(dupAdmin.status, 409);

  // Second self-registered ADMIN without Station Admin Code or Admin actor is rejected (403)
  const blockedSecondAdmin = registerUserAccount(
    store,
    {
      ...contacts,
      displayName: 'Uninvited Admin',
      username: 'other.admin@example.com',
      password: 'Password123',
      role: 'ADMIN',
    },
    emptyEnv
  );
  assert.equal(blockedSecondAdmin.ok, false);
  assert.equal(blockedSecondAdmin.status, 403);

  // Ranger registers directly and logs in -> routes directly to alerts queue
  const rangerReg = registerUserAccount(
    store,
    {
      ...contacts,
      displayName: 'Ranger Dela Cruz',
      username: 'ranger.cruz',
      password: 'RangerPassword#1',
      role: 'PERSONNEL',
    },
    emptyEnv
  );
  assert.equal(rangerReg.ok, true);

  const wrongRangerLogin = authenticateAccountLogin(store, {
    username: 'ranger.cruz',
    password: 'wrong-password',
  });
  assert.equal(wrongRangerLogin.ok, false);
  assert.equal(wrongRangerLogin.status, 401);

  const rangerLogin = authenticateAccountLogin(store, {
    username: 'RANGER.CRUZ',
    password: 'RangerPassword#1',
  });
  assert.equal(rangerLogin.ok, true);
  assert.equal(rangerLogin.session?.role, 'PERSONNEL');
  assert.equal(rangerLogin.session?.landingTab, 'alerts');
  assert.equal(rangerLogin.session?.username, 'ranger.cruz');

  // Verify token includes username claim
  const tokenCheck = verifySessionToken(`Bearer ${rangerLogin.session!.token}`, store.auth.sessionSecret);
  assert.equal(tokenCheck.valid, true);
  assert.equal(tokenCheck.username, 'ranger.cruz');

  // Admin can list and update roles (and cannot demote the sole remaining Admin)
  const accounts = listRegisteredAccounts(store);
  assert.equal(accounts.length, 2);

  const soleAdminDemote = updateAccountRoleByAdmin(store, firstAdmin.account!.id, { role: 'PERSONNEL' });
  assert.equal(soleAdminDemote.ok, false);
  assert.equal(soleAdminDemote.status, 409);

  const promoteRanger = updateAccountRoleByAdmin(store, rangerReg.account!.id, { role: 'ADMIN' });
  assert.equal(promoteRanger.ok, true);
  assert.equal(promoteRanger.account?.role, 'ADMIN');

  // Administrators can assign Viewer access after account enrollment.
  const blockedViewerReg = registerUserAccount(
    store,
    {
      displayName: 'Viewer Account',
      username: 'viewer.user',
      password: 'Password123',
      role: 'VIEWER',
    },
    emptyEnv
  );
  assert.equal(blockedViewerReg.ok, false);
  assert.equal(blockedViewerReg.status, 403);
  const viewer = updateAccountRoleByAdmin(store, rangerReg.account!.id, { role: 'VIEWER' });
  assert.equal(viewer.account?.role, 'VIEWER');
  const session = authenticateAccountLogin(store, { username: 'ranger.cruz', password: 'RangerPassword#1' });
  assert.equal(session.session?.role, 'VIEWER');
});

test('recordLogoutAudit records AUTH_LOGOUT with actor name, username, role, and UTC timestamp', () => {
  const store = createInitialServerStore('2026-12-10T02:00:00Z');
  const session = issueSessionToken(
    'PERSONNEL',
    'Ranger Juan',
    store.auth.sessionSecret,
    60_000,
    'ranger.juan'
  );

  const res = recordLogoutAudit(store, `Bearer ${session.token}`);
  assert.equal(res.ok, true);
  assert.equal(res.logged, true);
  assert.equal(res.entry?.action, 'AUTH_LOGOUT');
  assert.equal(res.entry?.actor_role, 'PERSONNEL');
  assert.equal(res.entry?.actor_name, 'Ranger Juan');
  assert.equal(res.entry?.actor_username, 'ranger.juan');
  assert.ok(Date.parse(res.entry!.timestamp) > 0);
});

test('registerUploadedPlantCapture, updateUploadedPlantCapture, and deleteUploadedPlantCapture manage photos with AI tips and audit logs', async () => {
  const store = createInitialServerStore('2026-12-10T02:00:00Z');
  const validJpegDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAA==';

  // Rejects SVG/script data URLs
  assert.equal(
    sanitizeUploadedImageSource('data:image/svg+xml;base64,PHN2Zy8+').valid,
    false
  );
  assert.equal(sanitizeUploadedImageSource('').valid, false);

  // Healthy upload by Ranger
  const healthyUpload = await registerUploadedPlantCapture(
    store,
    {
      imageDataUrl: validJpegDataUrl,
      plantCondition: 'HEALTHY',
      notes: 'Propagules thriving near main boardwalk',
    },
    'PERSONNEL',
    'Ranger Juan',
    {}
  );
  assert.equal(healthyUpload.ok, true);
  assert.equal(healthyUpload.status, 201);
  assert.equal(healthyUpload.capture?.plant_condition, 'HEALTHY');
  assert.equal(healthyUpload.capture?.uploaded_by_role, 'PERSONNEL');
  assert.equal(healthyUpload.capture?.uploaded_by_name, 'Ranger Juan');
  assert.equal(healthyUpload.aiAnalysis, undefined);

  // Edit Healthy -> Unhealthy generates AI rehabilitation tips and records EDIT_PLANT_PHOTO
  const edited = await updateUploadedPlantCapture(
    store,
    healthyUpload.capture!.id,
    {
      plantCondition: 'UNHEALTHY',
      mangroveStatus: 'PHYSICAL_DAMAGE',
      notes: 'Tangled boat rope damaging prop roots',
      provider: 'gpt-astra',
    },
    'ADMIN',
    'Engr. Santos',
    {}
  );
  assert.equal(edited.ok, true);
  assert.equal(edited.status, 200);
  assert.equal(edited.capture?.plant_condition, 'UNHEALTHY');
  assert.equal(edited.capture?.mangrove_status, 'PHYSICAL_DAMAGE');
  assert.equal(edited.capture?.physical_damage_detected, true);
  assert.equal(edited.capture?.upload_notes, 'Tangled boat rope damaging prop roots');
  assert.ok((edited.aiAnalysis?.recommended_actions.length ?? 0) >= 3);
  assert.equal(store.auditLogs[0]?.action, 'EDIT_PLANT_PHOTO');

  // Remove photo deletes capture + records DELETE_PLANT_PHOTO
  const deleted = deleteUploadedPlantCapture(
    store,
    healthyUpload.capture!.id,
    'PERSONNEL',
    'Ranger Juan'
  );
  assert.equal(deleted.ok, true);
  assert.equal(deleted.status, 200);
  assert.equal(store.captures.some((c) => c.id === healthyUpload.capture!.id), false);
  assert.equal(store.auditLogs[0]?.action, 'DELETE_PLANT_PHOTO');

  // Unhealthy upload by Admin triggers AI rehabilitation tips without claiming medical diagnosis
  const unhealthyUpload = await registerUploadedPlantCapture(
    store,
    {
      imageDataUrl: validJpegDataUrl,
      plantCondition: 'UNHEALTHY',
      mangroveStatus: 'LEAF_DISCOLORATION',
      notes: 'Yellowing lower foliage on sapling',
      provider: 'gpt-astra',
    },
    'ADMIN',
    'Engr. Santos',
    {}
  );
  assert.equal(unhealthyUpload.ok, true);
  assert.equal(unhealthyUpload.status, 201);
  assert.equal(unhealthyUpload.capture?.plant_condition, 'UNHEALTHY');
  assert.ok(unhealthyUpload.aiAnalysis);
  assert.equal(/diagnos/i.test(unhealthyUpload.aiAnalysis?.summary ?? ''), false);
  assert.equal(store.auditLogs[0]?.action, 'UPLOAD_PLANT_PHOTO');
});

test('createRhizoGuardApp serverless handler serves Admin & Ranger account login and capture CRUD without Viewer endpoints', async () => {
  const tmpStoreFile = path.join(os.tmpdir(), 'rhizoguard-store.json');
  try {
    if (fs.existsSync(tmpStoreFile)) fs.unlinkSync(tmpStoreFile);
  } catch {
    // Ignore cleanup errors
  }

  const { app } = createRhizoGuardApp({ isServerless: true, env: {} });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const healthRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://untrusted.example.com' },
    });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), null);
    const healthJson = (await healthRes.json()) as { ok: boolean; runtime: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.runtime, 'serverless');

    // Removed viewer endpoint should not authenticate anymore
    const viewerRes = await fetch(`${baseUrl}/api/auth/viewer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Moses', password: '12345' }),
    });
    assert.equal(viewerRes.status, 404);

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Moses Admin',
        stationId: 'RHIZO-STN-01', gmail: 'demo.admin@gmail.com', phone: '+639170000002',
        username: 'moses.vercel@example.com',
        password: 'Password#2026',
        role: 'ADMIN',
      }),
    });
    assert.equal(regRes.status, 201);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'account',
        username: 'moses.vercel@example.com',
        password: 'Password#2026',
      }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = (await loginRes.json()) as {
      ok: boolean;
      session?: { role: string; token: string };
    };
    assert.equal(loginJson.ok, true);
    assert.equal(loginJson.session?.role, 'ADMIN');

    // End-to-end Photo Add -> Edit -> Delete via HTTP endpoints
    const token = loginJson.session!.token;
    const validJpegDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAA==';

    const addRes = await fetch(`${baseUrl}/api/captures/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        imageDataUrl: validJpegDataUrl,
        plantCondition: 'HEALTHY',
        notes: 'Sector A healthy propagules',
      }),
    });
    assert.equal(addRes.status, 201);
    const addJson = (await addRes.json()) as { ok: boolean; capture?: { id: string } };
    assert.equal(addJson.ok, true);
    const uploadedId = addJson.capture!.id;

    const editRes = await fetch(`${baseUrl}/api/captures/${encodeURIComponent(uploadedId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        plantCondition: 'UNHEALTHY',
        mangroveStatus: 'LEAF_LOSS',
        notes: 'Updated note: trimmed damaged foliage',
      }),
    });
    assert.equal(editRes.status, 200);
    const editJson = (await editRes.json()) as {
      ok: boolean;
      capture?: { upload_notes?: string; plant_condition?: string };
    };
    assert.equal(editJson.ok, true);
    assert.equal(editJson.capture?.plant_condition, 'UNHEALTHY');
    assert.equal(editJson.capture?.upload_notes, 'Updated note: trimmed damaged foliage');

    const delRes = await fetch(`${baseUrl}/api/captures/${encodeURIComponent(uploadedId)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as { ok: boolean; deletedId?: string };
    assert.equal(delJson.ok, true);
    assert.equal(delJson.deletedId, uploadedId);

    // Automatic AI Prediction Preview + Auto-Upload without manual plantCondition
    const previewRes = await fetch(`${baseUrl}/api/captures/analyze-photo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        imageDataUrl: validJpegDataUrl,
        pixelMetrics: {
          greenRatio: 0.14,
          yellowBrownRatio: 0.56,
          darkShadowRatio: 0.12,
          meanBrightness: 0.52,
        },
        provider: 'gemini-4-hydrogen',
      }),
    });
    assert.equal(previewRes.status, 200);
    const previewJson = (await previewRes.json()) as {
      ok: boolean;
      predictedCondition?: string;
      mangroveStatus?: string;
      assessment?: {
        model_version?: string;
        discoloration_score?: number;
        leaf_count?: number;
        canopy_coverage?: number;
        raw_output?: Record<string, unknown>;
      };
    };
    assert.equal(previewJson.ok, true);
    assert.equal(previewJson.predictedCondition, 'UNHEALTHY');
    assert.equal(previewJson.mangroveStatus, 'LEAF_DISCOLORATION');
    assert.ok(previewJson.assessment?.model_version);
    assert.ok(typeof previewJson.assessment?.discoloration_score === 'number');
    assert.ok(typeof previewJson.assessment?.leaf_count === 'number');
    assert.ok(typeof previewJson.assessment?.canopy_coverage === 'number');
    assert.ok(previewJson.assessment?.raw_output);

    const autoUploadRes = await fetch(`${baseUrl}/api/captures/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        imageDataUrl: validJpegDataUrl,
        pixelMetrics: {
          greenRatio: 0.62,
          yellowBrownRatio: 0.05,
          darkShadowRatio: 0.1,
          meanBrightness: 0.48,
        },
      }),
    });
    assert.equal(autoUploadRes.status, 201);
    const autoUploadJson = (await autoUploadRes.json()) as {
      ok: boolean;
      capture?: {
        plant_condition?: string;
        verification_status?: string;
        ai_assessment?: { predicted_condition?: string; canopy_coverage?: number };
      };
    };
    assert.equal(autoUploadJson.ok, true);
    assert.equal(autoUploadJson.capture?.plant_condition, 'HEALTHY');
    assert.equal(autoUploadJson.capture?.verification_status, 'Unverified');
    assert.equal(autoUploadJson.capture?.ai_assessment?.predicted_condition, 'HEALTHY');
    assert.ok((autoUploadJson.capture?.ai_assessment?.canopy_coverage ?? 0) >= 60);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      if (fs.existsSync(tmpStoreFile)) fs.unlinkSync(tmpStoreFile);
    } catch {
      // Ignore cleanup errors
    }
  }
});

test('classifyMangroveFromPixels, predictMangrovePhotoWithAi, and auto registerUploadedPlantCapture predict Healthy vs Unhealthy with structured AiAssessment', async () => {
  const healthyEdge = classifyMangroveFromPixels({
    greenRatio: 0.58,
    yellowBrownRatio: 0.07,
    darkShadowRatio: 0.12,
    meanBrightness: 0.5,
  });
  assert.equal(healthyEdge.predicted_condition, 'HEALTHY');
  assert.equal(healthyEdge.mangrove_status, 'HEALTHY');
  assert.equal(healthyEdge.detection_category, 'HEALTHY_CANOPY');

  const discoloredEdge = classifyMangroveFromPixels({
    greenRatio: 0.12,
    yellowBrownRatio: 0.52,
    darkShadowRatio: 0.14,
    meanBrightness: 0.55,
  });
  assert.equal(discoloredEdge.predicted_condition, 'UNHEALTHY');
  assert.equal(discoloredEdge.mangrove_status, 'LEAF_DISCOLORATION');
  assert.equal(discoloredEdge.detection_category, 'LEAF_DISCOLORATION');
  assert.equal(/diagnos/i.test(discoloredEdge.summary), false);

  const store = createInitialServerStore('2026-12-10T02:00:00Z');
  const validJpegDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAA==';

  const autoPred = await predictMangrovePhotoWithAi(
    store,
    {
      imageDataUrl: validJpegDataUrl,
      pixelMetrics: {
        greenRatio: 0.11,
        yellowBrownRatio: 0.49,
        darkShadowRatio: 0.18,
        meanBrightness: 0.46,
      },
      provider: 'gemini-4-hydrogen',
    },
    {}
  );
  assert.equal(autoPred.ok, true);
  assert.equal(autoPred.predictedCondition, 'UNHEALTHY');
  assert.equal(autoPred.mangroveStatus, 'LEAF_DISCOLORATION');
  assert.ok(autoPred.assessment?.raw_output);

  // Auto upload without plantCondition creates capture initialized as Unverified + care tips + vision alert
  const autoUpload = await registerUploadedPlantCapture(
    store,
    {
      imageDataUrl: validJpegDataUrl,
      pixelMetrics: {
        greenRatio: 0.09,
        yellowBrownRatio: 0.18,
        darkShadowRatio: 0.46,
        meanBrightness: 0.34,
      },
      notes: 'Splintered prop root observed near Sector C',
      provider: 'gemini-4-hydrogen',
    },
    'PERSONNEL',
    'Ranger Dela Cruz',
    {}
  );
  assert.equal(autoUpload.ok, true);
  assert.equal(autoUpload.status, 201);
  assert.equal(autoUpload.capture?.plant_condition, 'UNHEALTHY');
  assert.equal(autoUpload.capture?.mangrove_status, 'PHYSICAL_DAMAGE');
  assert.equal(autoUpload.capture?.verification_status, 'Unverified');
  assert.equal(autoUpload.capture?.detections[0]?.category, 'TRUNK_ROOT_DAMAGE');
  assert.ok(autoUpload.aiAnalysis);
  assert.ok(autoUpload.newAlert);
  assert.equal(autoUpload.newAlert?.severity, 'critical');
});

test('replacing a photo recalculates health metrics and recommendations, and notes preserve the assessment', async () => {
  const store = createInitialServerStore();
  const env = { RHIZOGUARD_AI_MODE: 'local' };
  const actor = 'Test Ranger';
  const uploaded = await registerUploadedPlantCapture(store, {
    imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAA==',
    pixelMetrics: { greenRatio: 0.58, yellowBrownRatio: 0.07, darkShadowRatio: 0.12, meanBrightness: 0.5 },
  }, 'PERSONNEL', actor, env);
  assert.equal(uploaded.capture?.plant_condition, 'HEALTHY');
  assert.ok(uploaded.capture?.ai_care_tips?.recommended_actions.length);
  const id = uploaded.capture.id;

  const replaced = await updateUploadedPlantCapture(store, id, {
    imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAQ==',
    plantCondition: 'HEALTHY',
    pixelMetrics: { greenRatio: 0.12, yellowBrownRatio: 0.52, darkShadowRatio: 0.14, meanBrightness: 0.55 },
  }, 'PERSONNEL', actor, env);
  assert.equal(replaced.status, 200);
  assert.equal(replaced.capture?.plant_condition, 'UNHEALTHY');
  assert.equal(replaced.capture?.mangrove_status, 'LEAF_DISCOLORATION');
  assert.equal(replaced.capture?.verification_status, 'Unverified');
  assert.equal(replaced.capture?.ai_assessment?.capture_id, id);
  assert.notEqual(replaced.capture?.discoloration_score, uploaded.capture.discoloration_score);
  assert.notEqual(replaced.capture?.leaf_count, uploaded.capture.leaf_count);
  assert.notEqual(replaced.capture?.canopy_coverage_pct, uploaded.capture.canopy_coverage_pct);
  assert.ok(replaced.capture?.ai_care_tips?.recommended_actions.length);

  const noted = await updateUploadedPlantCapture(store, id, { notes: 'Return next week.' }, 'PERSONNEL', actor, env);
  assert.equal(noted.capture?.upload_notes, 'Return next week.');
  assert.equal(noted.capture?.ai_assessment, replaced.capture?.ai_assessment);
  assert.equal(noted.capture?.ai_care_tips, replaced.capture?.ai_care_tips);
});

test('normalizeVercelRequestUrl restores rewritten /api catch-all URLs cleanly', () => {
  assert.equal(
    normalizeVercelRequestUrl('/api/[...path]?path=auth&path=login'),
    '/api/auth/login'
  );
  assert.equal(
    normalizeVercelRequestUrl('/api/%5B...path%5D?...path=telemetry&...path=audit&limit=10'),
    '/api/telemetry/audit?limit=10'
  );
  assert.equal(normalizeVercelRequestUrl('/auth/login'), '/api/auth/login');
  assert.equal(normalizeVercelRequestUrl('/api/health?verbose=1'), '/api/health?verbose=1');
});

