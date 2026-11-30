import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvaluationInsightsApi } from '../../../../../apps/web/src/lib/api/evaluation-insights';

test('reads quality executions using the report window and the project session', async () => {
  const api = createEvaluationInsightsApi(async (input, init) => {
    const url = new URL(String(input), 'http://test');
    assert.equal(url.pathname, '/v1/projects/test/evaluation/quality/executions');
    assert.equal(url.searchParams.get('agent'), 'agent/a');
    assert.equal(url.searchParams.get('skill'), '读取');
    assert.equal(url.searchParams.get('page'), '2');
    assert.equal(url.searchParams.get('from'), '2026-11-27T00:00:00Z');
    assert.equal(url.searchParams.get('to'), '2026-11-28T00:00:00Z');
    assert.equal(url.searchParams.has('user'), false);
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({ records: [], total: 0 });
  });
  await api.qualityExecutions('test', {
    agent: 'agent/a', skill: '读取', page: 2,
    from: '2026-11-27T00:00:00Z', to: '2026-11-28T00:00:00Z',
  });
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
