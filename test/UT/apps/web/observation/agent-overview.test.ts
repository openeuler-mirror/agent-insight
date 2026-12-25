import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentOverviewPath, createAgentOverviewApi, readAgentOverviewFilters, unfilteredAgentOverview } from '../../../../../apps/web/src/lib/api/modules/observation/agent-overview';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('Agent overview uses project-scoped routes, cursor, filters and session credentials', async () => {
  const api = createAgentOverviewApi(async (input, init) => {
    const url = new URL(String(input), 'http://test');
    assert.equal(url.pathname, '/v1/projects/abc/observation/agents');
    assert.equal(url.searchParams.get('platform'), 'Open Code');
    assert.equal(url.searchParams.get('from'), '2026-11-28T00:00:00.000Z');
    assert.equal(url.searchParams.get('cursor'), 'offset+marker');
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({ items: [], nextCursor: 'next' });
  });

  assert.equal((await api.list('abc', { platform: 'Open Code', from: '2026-11-28T00:00:00.000Z', cursor: 'offset+marker' })).nextCursor, 'next');

  const cleared = new URL(agentOverviewPath(unfilteredAgentOverview), 'http://test');
  assert.equal(cleared.pathname, '/agents');
  assert.deepEqual(readAgentOverviewFilters(Object.fromEntries(cleared.searchParams)), {
    platform: 'all', time: 'all', agentType: 'all', ownership: 'all', sort: 'lastExecutedDesc', from: '', to: '',
  });
  assert.equal(readAgentOverviewFilters({ executionTime: 'all' }).time, 'all');
  for (const platform of ['openJiuwen', 'jiuwen', 'jiuwenswarm']) {
    assert.equal(readAgentOverviewFilters({ platform }).platform, 'openjiuwen');
  }
  assert.equal(readAgentOverviewFilters({}).time, '1h');
  assert.equal(cleared.searchParams.has('exactStartAt'), false);
  assert.equal(cleared.searchParams.has('exactEndAt'), false);
});

test('Agent deletion preserves the backend error details', async () => {
  const payload = { code: 'AGENT_CONFLICT', error_id: 'err-1', request_id: 'req-1', retryable: false, message: 'Cannot delete' };
  const api = createAgentOverviewApi(async (input, init) => {
    assert.equal(String(input), '/v1/projects/abc/observation/agents/a%2Fb');
    assert.equal(init?.method, 'DELETE');
    return Response.json(payload, { status: 409 });
  });

  await assert.rejects(api.remove('abc', 'a/b'), (error: unknown) =>
    error instanceof ApiRequestError && error.details.error_id === 'err-1');
});
