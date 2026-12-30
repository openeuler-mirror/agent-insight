import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createModelConfigurationMock } from '../../../../../packages/core/foundation/model-config/adapters/model-configuration-mock';
import { parseConnectionTest, parseModelSettingsChange, parseModelPrices } from '../../../../../packages/core/foundation/model-config/model-configuration-input';

const context = { projectId: 'models', principalId: 'owner', requestId: 'models-test' };
const connection = {
  provider: 'custom', model: 'demo', protocol: 'openai-compatible', testTimeoutMs: 30_000,
  baseUrl: 'https://model.example', apiKey: 'fixture-key', headers: { Authorization: 'fixture-header' },
} as const;

test('model registrations and search survive rereads without exposing credentials', async () => {
  const service = createModelConfigurationMock(() => true);
  assert.equal((await service.testConnection(context, { config: connection })).success, true);
  const legacy = { ...connection, maxOutputTokens: 4096 };
  assert.deepEqual(parseConnectionTest({ config: legacy }), parseConnectionTest({ config: connection }));
  for (const maxTokens of [0, -1, 1.2, 32769, '8192', null]) {
    assert.throws(() => parseConnectionTest({ config: { ...connection, maxTokens } }));
  }
  assert.throws(() => parseConnectionTest({ config: { ...connection, provider: 'openai', maxTokens: 8192 } }));
  assert.equal(parseConnectionTest({ config: { ...connection, maxTokens: 32768 } }).config?.maxTokens, 32768);
  const change = parseModelSettingsChange({ action: 'saveModel', config: { ...legacy, name: 'Model' } });
  assert.deepEqual(change, parseModelSettingsChange({ action: 'saveModel', config: { ...connection, name: 'Model' } }));
  const saved = await service.updateSettings(context, change);
  const model = saved.configs[0];
  assert.equal(saved.activeConfigId, model.id);
  assert.equal(model.credentialConfigured, true);
  assert.doesNotMatch(JSON.stringify(saved), /fixture-(?:key|header)|model.example/);
  const registry = (await service.readSettings(context, 'registry')).configs[0];
  assert.equal(registry.apiKeyConfigured, true);
  assert.equal(registry.customHeaderCount, 1);
  assert.doesNotMatch(JSON.stringify(registry), /fixture-(?:key|header)/);
  await service.updateSettings(context, { action: 'saveModel', configId: model.id,
    config: { ...connection, name: 'Only headers', maxTokens: 8192, apiKey: null } });
  const headerOnly = (await service.readSettings(context, 'registry')).configs[0];
  assert.ok(!Object.hasOwn(headerOnly, 'maxOutputTokens'));
  assert.equal(headerOnly.maxTokens, 8192);
  assert.equal(headerOnly.apiKeyConfigured, false);
  assert.equal(headerOnly.customHeaderCount, 1);
  assert.deepEqual((await service.readSettings({ ...context, projectId: 'other-project' })).configs, []);
  assert.deepEqual((await service.readSettings({ ...context, principalId: 'other-user' })).configs, []);
  const updated = await service.updateSettings(context, { action: 'saveModel', configId: model.id,
    config: { provider: 'openai', model: 'renamed', protocol: 'openai-compatible', testTimeoutMs: 40_000, name: 'Renamed' },
  });
  assert.equal(updated.configs[0].credentialConfigured, false);
  const moved = (await service.readSettings(context, 'registry')).configs[0];
  assert.equal(moved.maxTokens, undefined);
  assert.equal(moved.apiKeyConfigured, false);
  assert.equal(moved.customHeaderCount, 0);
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

test('pricing publishes the built-in catalogue and matches registered model prefixes with custom precedence', async () => {
  const service = createModelConfigurationMock(caller => caller.principalId === context.principalId);
  for (const model of ['gpt-4.1-mini-2025-04-14', 'unlisted-model']) {
    await service.updateSettings(context, { action: 'saveModel', config: { ...connection, name: model, model } });
  }
  const enabled = await service.readPricing(context);
  assert.equal(enabled.builtin.length, 18);
  assert.deepEqual(enabled.builtin.find(price => price.key === 'gpt-4.1-mini'), {
    key: 'gpt-4.1-mini', inputTokenPrice: 0.4, outputTokenPrice: 1.6,
    cacheReadInputTokenPrice: 0.1, cacheCreationInputTokenPrice: null, contextWindow: 1000000,
  });
  assert.deepEqual(enabled.observed, [
    { model: 'gpt-4.1-mini-2025-04-14', hasPricing: true, source: 'default' },
    { model: 'unlisted-model', hasPricing: false, source: null },
  ]);
  await service.replacePricing(context, [{ ...enabled.builtin[0], key: 'GPT-4.1' }]);
  const updated = await service.readPricing(context);
  assert.equal(updated.observed[0].source, 'custom');
  const reader = await service.readPricing({ ...context, principalId: 'reader' });
  assert.equal(reader.isAdmin, false);
  assert.deepEqual(reader.builtin, enabled.builtin);
  assert.deepEqual(reader.custom, updated.custom);
  assert.deepEqual(reader.observed, []);
});


test('personal model registration stays available to members while project pricing stays administrator-only', async () => {
  const service = createModelConfigurationMock(caller => caller.principalId === context.principalId);
  const member = { ...context, principalId: 'member' };
  const change = parseModelSettingsChange({ action: 'saveModel', config: { ...connection, name: 'Model' } });
  const saved = await service.updateSettings(member, change);
  assert.equal(saved.configs[0].name, 'Model');
  assert.deepEqual((await service.readSettings(context)).configs, []);
  assert.equal((await service.testConnection(member, { config: connection })).success, true);
  await assert.rejects(service.replacePricing(member, parseModelPrices({ custom: {} })), /permission/i);
  assert.equal((await service.updateSettings(context, change)).configs[0].name, 'Model');
});
