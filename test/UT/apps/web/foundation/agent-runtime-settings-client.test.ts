import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentRuntimeSettingsClient } from '../../../../../apps/web/src/lib/api/agent-runtime-settings';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

test('refreshes discovery and changes the default of the authenticated owner', async () => {
  const path = '/v1/projects/p%2F1/platform/agent-runtimes';
  const calls: string[] = [];
  const client = createAgentRuntimeSettingsClient(async (url, init) => {
    calls.push(String(url));
    assert.equal(init?.credentials, 'same-origin');
    if (init?.method === 'PUT') assert.deepEqual(JSON.parse(String(init.body)), { runtimeId: null });
    return Response.json({
      items: [{ id: 'oc', label: 'OpenCode', enabled: true, status: 'available', capabilities: [], executable: '/private/path' }],
      checkedAt: '2026-11-28T00:00:00Z', selectedId: null, effectiveId: 'oc',
    });
  });
  const overview = await client.get('p/1', true);
  assert.equal(overview.items[0].label, 'OpenCode');
  assert.equal('executable' in overview.items[0], false);
  await client.setPreference('p/1', null);
  assert.deepEqual(calls, [path + '?refresh=true', path]);
});

test('provides coded diagnostics for an unavailable runtime', async () => {
  const failure = { code: 'RUNTIME_SELECTION_UNAVAILABLE', error_id: 'e1', request_id: 'r1', message: '运行时不可选', retryable: false };
  const client = createAgentRuntimeSettingsClient(async () => Response.json(failure, { status: 409 }));
  await assert.rejects(client.setPreference('p1', 'pi'), (error: unknown) =>
    error instanceof ApiRequestError && error.details.code === failure.code && error.details.request_id === failure.request_id);
});
