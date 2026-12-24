import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRasOverride, createClientRasConfigApi, type RasConfigSchema } from '../../../../../apps/web/src/lib/api/modules/foundation/device-management/client-ras-config';

test('RAS submits only changed schema fields and keeps numeric settings numeric', () => {
  const schema: RasConfigSchema = {
    platform: 'opencode', configVersion: '1', title: 'OpenCode',
    defaults: { enabled: true, 'limits.timeout': 2, 'inference.url': '' },
    sections: [{ key: 'base', title: '全局', fields: [
      { key: 'enabled', label: '启用', type: 'boolean' },
      { key: 'limits.timeout', label: '超时', type: 'integer', required: true, min: 0 },
      { key: 'inference.url', label: '服务地址', type: 'string', format: 'http-url' },
    ] }],
  };
  assert.deepEqual(buildRasOverride(schema, { enabled: true, 'limits.timeout': '0', 'inference.url': ' https://example.com/ ', obsolete: false }), {
    diff: { 'limits.timeout': 0, 'inference.url': 'https://example.com/' }, errors: [],
  });
  assert.equal(buildRasOverride(schema, { enabled: true, 'limits.timeout': ' ', 'inference.url': '' }).errors[0]?.key, 'limits.timeout');
});

test('RAS save, reset and sync use the selected platform and session without user fields', async () => {
  const calls: { input: string; method?: string; body?: unknown }[] = [];
  const api = createClientRasConfigApi(async (input, init) => {
    assert.equal(init?.credentials, 'same-origin');
    calls.push({ input: String(input), method: init?.method, body: init?.body && JSON.parse(String(init.body)) || undefined });
    return Response.json({ revision: 6, status: 'saved' });
  });
  await api.save('test/node', 'opencode', { expectedRevision: 4, overrideDiff: { enabled: false }, sync: true });
  await api.reset('test/node', 'opencode', 5);
  await api.sync('test/node', 'opencode', 'snapshot');
  assert.deepEqual(calls, [
    { input: '/v1/platform/reliability/clients/test%2Fnode/config?platform=opencode', method: 'PUT', body: { expectedRevision: 4, overrideDiff: { enabled: false }, sync: true } },
    { input: '/v1/platform/reliability/clients/test%2Fnode/config?platform=opencode&expectedRevision=5', method: 'DELETE', body: undefined },
    { input: '/v1/platform/reliability/clients/test%2Fnode/config/sync?platform=opencode', method: 'POST', body: { configRef: 'snapshot' } },
  ]);
});
