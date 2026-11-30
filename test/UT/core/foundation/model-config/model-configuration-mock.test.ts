import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createModelConfigurationMock } from '../../../../../packages/core/foundation/model-config/adapters/model-configuration-mock';
import { parseModelSettingsChange, parseModelPrices } from '../../../../../packages/core/foundation/model-config/model-configuration-input';

const context = { projectId: 'models', principalId: 'owner', requestId: 'models-test' };
const connection = {
  provider: 'custom', model: 'demo', protocol: 'openai-compatible', testTimeoutMs: 30_000,
  baseUrl: 'https://model.example', apiKey: 'fixture-key', headers: { Authorization: 'fixture-header' },
} as const;

test('model registrations and search survive rereads without exposing credentials', async () => {
  const service = createModelConfigurationMock(() => true);
  assert.equal((await service.testConnection(context, { config: connection })).success, true);
  const saved = await service.updateSettings(context, parseModelSettingsChange({
    action: 'saveModel', config: { ...connection, name: 'Model' },
  }));
  const model = saved.configs[0];
  assert.equal(saved.activeConfigId, model.id);
  assert.equal(model.credentialConfigured, true);
  assert.doesNotMatch(JSON.stringify(saved), /fixture-(?:key|header)|model.example/);
  assert.deepEqual((await service.readSettings({ ...context, projectId: 'other-project' })).configs, []);
  assert.deepEqual((await service.readSettings({ ...context, principalId: 'other-user' })).configs, []);
  const updated = await service.updateSettings(context, { action: 'saveModel', configId: model.id,
    config: { provider: 'openai', model: 'renamed', protocol: 'openai-compatible', testTimeoutMs: 40_000, name: 'Renamed' },
  });
  assert.equal(updated.configs[0].credentialConfigured, false);
  assert.equal((await service.testConnection(context, { configId: model.id })).timeoutMs, 40_000);
  await assert.rejects(service.testConnection({ ...context, principalId: 'other-user' }, { configId: model.id }), /not found/i);
  await service.updateSettings(context, { action: 'setSearch', provider: 'tavily', apiKey: 'fixture-search-key' });
  assert.equal((await service.readSettings(context)).searchCredentialConfigured, true);
  assert.equal((await service.updateSettings(context, { action: 'deleteModel', configId: model.id })).activeConfigId, null);
});

test('pricing is validated as a replacement and requires admin rights', async () => {
  const service = createModelConfigurationMock(caller => caller.principalId === context.principalId);
  const price = { inputTokenPrice: 1, outputTokenPrice: 2, cacheReadInputTokenPrice: null,
    cacheCreationInputTokenPrice: null, contextWindow: 1024 };
  const prices = parseModelPrices({ custom: { demo: price } });
  await assert.rejects(service.replacePricing({ ...context, principalId: 'reader' }, prices), /permission/i);
  assert.deepEqual(await service.replacePricing(context, prices), { ok: true, count: 1 });
  assert.deepEqual((await service.readPricing(context)).custom, [{ key: 'demo', ...price }]);
  assert.throws(() => parseModelPrices({ custom: { bad: { ...price, outputTokenPrice: -1 } } }));
  await assert.rejects(service.testConnection(context, { config: { ...connection, baseUrl: 'https://offline.invalid' } }), /simulation/i);
});
