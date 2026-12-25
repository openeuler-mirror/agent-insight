import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvaluationInsightsApi } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation-insights';

test('quality monitoring uses the authenticated project for facets, reports and paginated executions', async () => {
  const urls: string[] = [];
  const api = createEvaluationInsightsApi(async (input, init) => {
    const url = new URL(String(input), 'https://frontend.test');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(url.searchParams.has('user'), false);
    urls.push(url.pathname + url.search);
    return Response.json({});
  });
  await api.qualityOptions('current');
  await api.qualityReport('current', { agent: 'agent/a', window: '1w' });
  await api.qualityExecutions('current', {
    from: '2026-11-27T00:00:00Z', to: '2026-11-28T00:00:00Z', agent: 'agent/a', skill: 'read', page: 2,
  });
  assert.deepEqual(urls, [
    '/v1/projects/current/evaluation/quality/agents',
    '/v1/projects/current/evaluation/quality/report?agent=agent%2Fa&window=1w',
    '/v1/projects/current/evaluation/quality/executions?from=2026-11-27T00%3A00%3A00Z&to=2026-11-28T00%3A00%3A00Z&agent=agent%2Fa&skill=read&page=2&pageSize=20',
  ]);
});

test('loads version Trace details with the same selected question and encoded tag', async () => {
  const api = createEvaluationInsightsApi(async input => {
    const url = new URL(String(input), 'http://test');
    assert.equal(url.pathname, '/v1/projects/test/observation/version-analysis/tags/v%2F2/traces');
    assert.equal(url.searchParams.get('questionKey'), 'show costs?');
    assert.equal(url.searchParams.get('framework'), 'opencode');
    assert.equal(url.searchParams.get('limit'), '100');
    return Response.json({ traces: [], total: 0 });
  });
  await api.versionTraces('test', 'v/2', { questionKey: 'show costs?', framework: 'opencode' });
});
