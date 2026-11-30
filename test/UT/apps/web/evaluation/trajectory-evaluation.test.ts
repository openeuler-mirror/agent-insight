import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTrajectoryEvaluationApi } from '../../../../../apps/web/src/lib/api/trajectory-evaluation';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

test('starts and appends scoped trajectory work using the selected store and frozen reference', async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const client = createTrajectoryEvaluationApi(async (input, init) => {
    calls.push({ path: String(input), init });
    return Response.json({ success: true, evaluatorRunId: 'run/a', experimentId: 'experiment/a' }, { status: 202 });
  });
  const draft = {
    taskTitle: 'Review', skillName: 'skill/a', skillVersion: 3, evaluators: ['preset-agent-trace-quality'],
    input: { mode: 'pairs' as const, dataset: { id: 'dataset/a', revision: 'r3', digest: 'abc' },
      pairs: [{ caseId: 'case/a', taskId: 'task/a' }] },
  };
  assert.equal(await client.start('team A', 'independent', draft, 'same-key', 'run/a'), 'run/a');
  assert.equal(await client.start('team A', 'experiment', draft, 'next-key', 'experiment/a'), 'experiment/a');
  assert.deepEqual(calls.map(item => item.path), [
    '/v1/projects/team%20A/evaluation/trajectory/run',
    '/v1/projects/team%20A/evaluation/experiments/eval-traces',
  ]);
  assert.equal(new Headers(calls[0].init?.headers).get('Idempotency-Key'), 'same-key');
  assert.equal(calls[0].init?.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { ...draft, evaluatorRunId: 'run/a' });
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { ...draft, experimentId: 'experiment/a' });
});

test('keeps run-list scope, result filters, and exact native delete targets', async () => {
  const calls: { url: URL; method?: string }[] = [];
  const client = createTrajectoryEvaluationApi(async (input, init) => {
    calls.push({ url: new URL(String(input), 'https://web.test'), method: init?.method });
    return Response.json({ runs: [], hasMore: false, nextOffset: null, results: [], deleted: 1 });
  });
  await client.runs('tenant', 'experiment', { skillName: 's & 1', skillVersion: 2, includeRunId: 'e#2', offset: 10 });
  await client.results('tenant', 'independent', { runId: 'r/3', taskId: 't/3', latestByCase: true });
  await client.deleteResult('tenant', 'r/3', 'result #3');
  assert.equal(calls[0].url.pathname, '/v1/projects/tenant/evaluation/experiments/eval-runs');
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), {
    offset: '10', skillName: 's & 1', skillVersion: '2', scope: 'skill-case-analysis', excludeGrayscale: 'true', includeRunId: 'e#2',
  });
  assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), { runId: 'r/3', taskId: 't/3', latestByCase: 'true' });
  assert.equal(calls[2].method, 'DELETE');
  assert.deepEqual(Object.fromEntries(calls[2].url.searchParams), { runId: 'r/3', resultId: 'result #3' });
});

test('keeps the error and request IDs when a busy evaluation cannot be deleted', async () => {
  const client = createTrajectoryEvaluationApi(async () => Response.json({
    code: 'TRAJECTORY_BUSY', message: '仍在执行', error_id: 'e', request_id: 'r', retryable: false,
  }, { status: 409 }));
  await assert.rejects(client.deleteRun('tenant', 'run'), error =>
    error instanceof ApiRequestError && error.details.error_id === 'e' && error.details.request_id === 'r');
});
