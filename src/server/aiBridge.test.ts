import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAnthropicToolsSchema,
  buildOpenAiToolsSchema,
  buildOpenApiSpec,
  createInitialServerStore,
  dispatchProviderInference,
  getAiCapabilities,
  handleMcpJsonRpc,
  parseStructuredAiJson,
  validateAnalyzeInput,
  validateExternalBaseUrl,
  verifyAgentBearerToken,
} from './aiBridge.ts';

test('getAiCapabilities detects configured OpenAI GPT Astra and Anthropic Claude Opus 5.5 without exposing secrets', () => {
  const caps = getAiCapabilities({
    OPENAI_API_KEY: 'sk-test-openai',
    GPT_ASTRA_MODEL: 'gpt-astra',
    ANTHROPIC_API_KEY: '',
    CLAUDE_OPUS_MODEL: 'claude-opus-5-5',
    RHIZOGUARD_AGENT_TOKEN: 'agent-secret',
  });

  const gpt = caps.providers.find((p) => p.id === 'gpt-astra');
  const claude = caps.providers.find((p) => p.id === 'claude-opus-5.5');
  assert.equal(gpt?.configured, true);
  assert.equal(gpt?.model, 'gpt-astra');
  assert.equal(claude?.configured, false);
  assert.equal(claude?.model, 'claude-opus-5-5');
  assert.equal(caps.agentAuthRequired, true);
  assert.equal(JSON.stringify(caps).includes('sk-test-openai'), false);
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
  assert.ok(result.recommended_actions.length >= 1);

  const parsed = parseStructuredAiJson(
    '```json\n{"summary":"All clear","urgency_level":"normal","recommended_actions":["Monitor tide"]}\n```'
  );
  assert.equal(parsed?.summary, 'All clear');
  assert.equal(parsed?.urgency_level, 'normal');
});
