import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { createModelConfigClient } from '../../../../../apps/web/src/lib/api/modules/foundation/model-config/model-config';

test('reads project model settings without forwarding or retaining credential values', async () => {
  const config = { id: 'config-1', name: '测试模型', provider: 'custom', model: 'test', credentialConfigured: true };
  const client = createModelConfigClient(async (path, init) => {
    assert.equal(path, '/v1/projects/p%2F1/platform/model-config');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(new Headers(init?.headers).has('authorization'), false);
    return Response.json({
      configs: [{ ...config, apiKey: 'opaque', headers: { secret: 'opaque' }, baseUrl: 'https://user:opaque@example.test',
        apiKeyConfigured: true, customHeaderCount: 1 }],
      activeConfigId: config.id, searchProvider: 'tavily', searchCredentialConfigured: true, searchApiKey: 'opaque',
    });
  });
  assert.deepEqual(await client.getSettings('p/1'), {
    configs: [config], activeConfigId: config.id, searchProvider: 'tavily', searchCredentialConfigured: true,
  });
});

test('reads separate registry credential indicators while dropping secret material', async () => {
  const base = { name: 'Model', provider: 'custom', model: 'test', credentialConfigured: true };
  const client = createModelConfigClient(async () => Response.json({
    configs: [
      { ...base, id: 'header-only', maxTokens: 8192, apiKeyConfigured: false, customHeaderCount: 2, headers: { fake: 'secret-fixture' } },
      { ...base, id: 'empty', credentialConfigured: false, apiKeyConfigured: false, customHeaderCount: 0 },
      { ...base, id: 'legacy', maxOutputTokens: 4096, customHeaderCount: -1, apiKey: 'secret-fixture' },
    ],
    activeConfigId: 'header-only', searchProvider: 'none', searchCredentialConfigured: false,
  }));
  const registry = await client.getRegistry('default');
  assert.deepEqual(registry.configs.map(model => [model.apiKeyConfigured, model.customHeaderCount]),
    [[false, 2], [false, 0], [undefined, undefined]]);
  assert.doesNotMatch(JSON.stringify(registry), /secret-fixture/);
  assert.ok(!Object.hasOwn(registry.configs[2], 'maxOutputTokens'));
  assert.deepEqual(registry.configs.map(model => model.maxTokens), [8192, undefined, undefined]);
});

test('shows only valid uncredentialed service URLs in the model registry', async () => {
  const client = createModelConfigClient(async path => {
    assert.equal(path, '/v1/projects/project/platform/model-config?view=registry');
    const base = { name: 'Model', provider: 'custom', model: 'test', credentialConfigured: true };
    return Response.json({
      configs: [
        { ...base, id: 'safe', baseUrl: 'https://model.example/v1' },
        { ...base, id: 'credentials', baseUrl: 'https://user:secret@private.example/v1' },
        { ...base, id: 'query', baseUrl: 'https://private.example/v1?token=secret' },
      ],
      activeConfigId: 'safe', searchProvider: 'none', searchCredentialConfigured: false,
    });
  });
  const { configs } = await client.getRegistry('project');
  assert.deepEqual(configs.map(row => row.baseUrl), ['https://model.example/v1', undefined, undefined]);
});

test('reads global prices and retains coded authorization errors', async () => {
  const problem = { code: 'MODEL_PRICING_FORBIDDEN', error_id: 'e1', request_id: 'r1', message: '读取单价失败', retryable: false };
  const controller = new AbortController();
  const client = createModelConfigClient(async (path, init) => {
    assert.equal(path, '/v1/platform/modelconfig/pricing');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.signal, controller.signal);
    return Response.json(problem, { status: 403 });
  });
  await assert.rejects(client.getPricing(controller.signal), (error: unknown) => {
    assert.ok(error instanceof ApiRequestError);
    assert.deepEqual(error.details, problem);
    return true;
  });
});

test('writes isolated model changes, tests a stored model by reference, and preserves search credentials when omitted', async () => {
  const saved = {
    configs: [], activeConfigId: null, searchProvider: 'none', searchCredentialConfigured: false,
  };
  const calls: { path: string; method?: string; body: unknown }[] = [];
  const client = createModelConfigClient(async (path, init) => {
    calls.push({ path: String(path), method: init?.method, body: JSON.parse(String(init?.body)) });
    assert.equal(init?.credentials, 'same-origin');
    return Response.json(String(path).endsWith('/test') ? { success: true, elapsedMs: 50, timeoutMs: 30000 } : saved);
  });
  await client.updateSettings('p/1', { action: 'activateModel', configId: 'saved-model' });
  await client.testModel('p/1', { configId: 'saved-model' });
  await client.updateSettings('p/1', { action: 'setSearch', provider: 'tavily' });
  const settings = '/v1/projects/p%2F1/platform/model-config';
  assert.deepEqual(calls, [
    { path: settings, method: 'POST', body: { action: 'activateModel', configId: 'saved-model' } },
    { path: settings + '/test', method: 'POST', body: { configId: 'saved-model' } },
    { path: settings, method: 'POST', body: { action: 'setSearch', provider: 'tavily' } },
  ]);
});
