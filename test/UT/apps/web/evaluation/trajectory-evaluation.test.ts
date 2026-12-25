import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTrajectoryEvaluationApi, type TrajectoryResult } from '../../../../../apps/web/src/lib/api/modules/evaluation/trajectory-evaluation';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { caseAnalysisDefaults, indexedTrajectoryExecution, readTrajectoryCaseConfig, summarizeTrajectoryAnalysis, summarizeTrajectoryExecution, trajectoryEvaluatorTraces } from '../../../../../apps/web/src/lib/modules/evaluation/trajectory-analysis';

test('restores only complete pinned references and distinct evaluator IDs from the scoped preference', () => {
  const defaults = { references: [], evaluatorIds: [...caseAnalysisDefaults] };
  assert.deepEqual(readTrajectoryCaseConfig(null), defaults);
  assert.deepEqual(readTrajectoryCaseConfig('corrupt'), defaults);
  assert.deepEqual(readTrajectoryCaseConfig(JSON.stringify({ evaluatorIds: [] })), defaults);

  const reference = { id: 'data', name: 'Reference cases', revision: '4', digest: 'sha256:pinned', caseCount: 0 };
  assert.deepEqual(readTrajectoryCaseConfig(JSON.stringify({
    references: [null, { ...reference, id: 'bad', digest: '' }, reference, reference],
    evaluatorIds: ['custom', 'custom', null],
  })), { references: [reference], evaluatorIds: ['custom'] });
  assert.equal(readTrajectoryCaseConfig(JSON.stringify({ references: Array.from({ length: 11 },
    (_, index) => ({ ...reference, id: String(index) })) })).references.length, 10);
});

test('uses only recorded evaluator trace identities in the result table', () => {
  assert.deepEqual(trajectoryEvaluatorTraces({ comparisonMode: 'trace_only', omittedSteps: 0 }), []);
  assert.deepEqual(trajectoryEvaluatorTraces({ evaluatorSessionId: ' ', resultEvaluation: { evaluatorSessionId: ' result-session ' } }),
    [{ kind: 'result', id: 'result-session' }]);
  assert.deepEqual(trajectoryEvaluatorTraces({ evaluatorSessionId: 'trace-session', resultEvaluation: [] }),
    [{ kind: 'trajectory', id: 'trace-session' }]);
});

test('recognizes indexed trajectory evidence without confusing a runtime task alias with its root Trace', () => {
  const traceId = 'a'.repeat(32);
  const spanId = 'b'.repeat(16);
  const child = traceId + ':' + spanId;
  assert.deepEqual(indexedTrajectoryExecution({ taskId: traceId, traceId }), { executionId: traceId, traceId, spanId: undefined });
  assert.deepEqual(indexedTrajectoryExecution({ taskId: child, traceId }), { executionId: child, traceId, spanId });
  assert.deepEqual(indexedTrajectoryExecution({ executionId: child, taskId: traceId }), { executionId: child, traceId, spanId });
  assert.deepEqual(indexedTrajectoryExecution({ traceId }), { executionId: traceId, traceId, spanId: undefined });
  assert.equal(indexedTrajectoryExecution({ taskId: 'runtime-session-id', traceId }), undefined);
});

test('summarizes the two scored dimensions with the master rounding and pass threshold', () => {
  const row = (id: string, status: TrajectoryResult['status'], result: number | null, trajectory: number | null): TrajectoryResult =>
    ({ id, evaluatorRunId: 'run', status, resultEvaluationScore: result, trajectoryScore: trajectory, createdAt: '', updatedAt: '' });
  assert.deepEqual(summarizeTrajectoryAnalysis([
    row('low', 'done', 0, .564), row('above', 'done', .994, .795), row('boundary', 'done', .5951, .5951),
    row('partial', 'done', .92, null), row('failed', 'failed', 1, 1), row('running', 'running', 1, 1),
    row('invalid', 'done', NaN, 1),
  ]), { resultAverage: 53, trajectoryAverage: 65, overall: 59, scored: 3, passed: 2, passRate: 67 });
  assert.deepEqual(summarizeTrajectoryAnalysis([row('zero', 'done', 0, 0)]),
    { resultAverage: 0, trajectoryAverage: 0, overall: 0, scored: 1, passed: 0, passRate: 0 });
  assert.deepEqual(summarizeTrajectoryAnalysis([row('partial', 'done', 0, null)]),
    { resultAverage: null, trajectoryAverage: null, overall: null, scored: 0, passed: 0, passRate: null });
});

test('summarizes execution badges without treating zero as missing or stale run counters as current', () => {
  const row = (status: TrajectoryResult['status'], resultEvaluationScore?: number, trajectoryScore?: number) =>
    ({ status, resultEvaluationScore, trajectoryScore });
  const rows = [row('done', 0, .9), row('done', 0), row('failed', 1, 1), row('pending'), row('cancelled')];
  const staleRun = { traceCount: 5, runningCount: 3, failedCount: 0 };
  assert.deepEqual(summarizeTrajectoryExecution(rows, staleRun, true),
    { total: 5, scored: 1, overall: 45, running: 1, failed: 1, partial: 1 });
  assert.deepEqual(summarizeTrajectoryExecution(rows, staleRun, false),
    { total: 5, scored: 1, overall: 45, running: 1, failed: 1, partial: 0 });
  assert.deepEqual(summarizeTrajectoryExecution([], staleRun, true),
    { total: 5, scored: 0, overall: null, running: 3, failed: 0, partial: 0 });
  assert.deepEqual(summarizeTrajectoryExecution(rows.slice(0, 2), { traceCount: 10, runningCount: 3, failedCount: 2 }, true),
    { total: 10, scored: 1, overall: 45, running: 3, failed: 2, partial: 1 });
});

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
