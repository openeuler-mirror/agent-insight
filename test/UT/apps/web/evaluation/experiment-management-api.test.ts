import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { createExperimentManagementApi } from '../../../../../apps/web/src/lib/api/modules/evaluation/experiment-management';
import { appendCaseEvidence, frozenAppendCandidates } from '../../../../../apps/web/src/lib/modules/evaluation/experiment-append-cases';

test('batch append uses pinned identities and keeps an explicit blank reference override', () => {
  const cases = [{ id: 'pinned-one', input: 'Order 1', expectedOutput: 'Expected' }];
  deepEqual(frozenAppendCandidates(cases, ' Order １ '), cases);
  deepEqual(frozenAppendCandidates(cases, 'Order  1'), []);
  const trace = { traceId: 'trace-a', revision: '9', rootSpanId: 'root', status: 'success' as const, spans: [{
    traceId: 'trace-a', spanId: 'root', name: 'complete', startTimeUnixNano: '0', attributes: { input: 'Order １', output: 'complete' },
  }] };
  const selection = { traceId: 'trace-a', detail: trace, spanId: 'root', caseId: 'pinned-one', reference: '' };
  deepEqual(appendCaseEvidence([selection], cases), [
    { caseId: 'pinned-one', traceId: 'trace-a', revision: '9', spanId: 'root', referenceOutput: '' },
  ]);
  equal(appendCaseEvidence([selection, selection], cases), undefined);
  equal(appendCaseEvidence([{ ...selection, caseId: 'wrong' }], cases), undefined);
  equal(appendCaseEvidence([{ ...selection, spanId: 'missing' }], cases), undefined);
});

test('experiment mutations keep exact project, experiment, case and result scopes', async () => {
  const requests: [string, string | undefined, string | null, unknown][] = [];
  const api = createExperimentManagementApi(async (input, init) => {
    requests.push([String(input), init?.method, new Headers(init?.headers).get('Idempotency-Key'), init?.body ? JSON.parse(String(init.body)) : undefined]);
    return Response.json({});
  });
  await api.copyExperiment('one team', 'e#1', 'copy-key');
  await api.retryCase('one team', 'e#1', 'c/1', 'retry-key');
  await api.updateScore('one team', 'e#1', 'r+1', { humanScore: 0, humanReason: 'manual review' });
  await api.updateScore('one team', 'e#1', 'r+1', { humanScore: null });
  const base = '/v1/projects/one%20team/evaluation/experiments/e%231';
  deepEqual(requests, [
    [base + '/copies', 'POST', 'copy-key', undefined],
    [base + '/cases/c%2F1/retry', 'POST', 'retry-key', undefined],
    [base + '/results/r%2B1', 'PATCH', null, { humanScore: 0, humanReason: 'manual review' }],
    [base + '/results/r%2B1', 'PATCH', null, { humanScore: null }],
  ]);
});

test('case and result comments are scoped by resource, with identity held in the session', async () => {
  const api = createExperimentManagementApi(async (input, init) => {
    equal(init?.credentials, 'same-origin');
    if (init?.method === 'GET') {
      equal(String(input), '/v1/projects/p/evaluation/experiments/e/comments?resultId=r+1');
      return Response.json({ items: [] });
    }
    deepEqual(JSON.parse(String(init?.body)), { caseId: 'case-1', body: 'review' });
    return Response.json({ id: '1' });
  });
  await api.listComments('p', 'e', { resultId: 'r 1' });
  await api.addComment('p', 'e', { caseId: 'case-1' }, 'review');
});

test('ordinary progress follows the case attempt and only marks stages supported by evidence', async () => {
  const { caseExecutionFailure, evaluatorFailureMessage, ordinaryCaseTimeline } = await import('../../../../../apps/web/src/lib/modules/evaluation/experiment-case-progress');
  const base = { id: 'case', input: 'question', state: 'completed' as const, traceId: 'original' };
  const result = { caseId: base.id, evaluator: { key: 'exact', version: '1' }, status: 'scored' as const, score: 0, minimum: 0, maximum: 100 };
  deepEqual(ordinaryCaseTimeline(base, [result], true, false).steps.map(step => step.state),
    ['skipped', 'skipped', 'skipped', 'completed', 'completed']);
  equal(ordinaryCaseTimeline(base, [result], false, false).steps.some(step => step.stage === 'trace'), false);
  const queued = ordinaryCaseTimeline({ ...base, retry: { id: 'retry', state: 'queued' } }, [result], false, true);
  equal(queued.trace, undefined);
  deepEqual(queued.savedResults, []);
  deepEqual(queued.steps.map(step => step.state), ['waiting', 'pending', 'pending', 'pending', 'pending']);
  const staleScore = { ...result, evaluator: { key: 'trajectory', version: '1' } };
  const rescoring = ordinaryCaseTimeline({ ...base, retry: { id: 'retry', state: 'queued',
    evaluators: [staleScore.evaluator] } }, [result, staleScore], true, false);
  equal(rescoring.trace, 'original');
  deepEqual(rescoring.savedResults, [result]);
  deepEqual(rescoring.steps.map(step => step.state), ['skipped', 'skipped', 'skipped', 'waiting', 'pending']);
  const progress = { phase: 'trace' as const, startedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:05Z', evaluators: [] };
  deepEqual(ordinaryCaseTimeline({ ...base, state: 'failed', progress: { ...progress, failed: true } }, [], false, true).steps.map(step => step.state),
    ['completed', 'completed', 'failed', 'unreached', 'unreached']);
  deepEqual(ordinaryCaseTimeline({ ...base, state: 'cancelled', progress }, [], false, true).steps.map(step => step.state),
    ['completed', 'completed', 'cancelled', 'unreached', 'unreached']);
  deepEqual(ordinaryCaseTimeline({ ...base, state: 'failed' }, [], false, true).steps.map(step => step.state), Array(5).fill('unknown'));
  const partial = { ...base, state: 'failed' as const, progress: { ...progress, phase: 'result' as const, evaluators: [
    { key: 'judge', version: '1', state: 'failed' as const },
    { ...result.evaluator, state: 'scored' as const },
  ] } };
  deepEqual(ordinaryCaseTimeline(partial, [result], false, true).steps.map(step => step.state),
    ['completed', 'completed', 'completed', 'failed', 'completed']);
  const siblingRetry = ordinaryCaseTimeline({ ...partial, retry: { id: 'retry', state: 'completed', evaluators: [result.evaluator] },
    progress: { ...partial.progress, evaluators: [partial.progress.evaluators[1]] } }, [result], true, false);
  equal(siblingRetry.state, 'failed');
  deepEqual(siblingRetry.steps.map(step => step.state), ['skipped', 'skipped', 'skipped', 'failed', 'completed']);
  equal(evaluatorFailureMessage(key => key, 'EXPERIMENT_JUDGE_OUTPUT_TRUNCATED'), 'evaluation.ordinaryCaseProgress.failure.truncated');
  equal(evaluatorFailureMessage(key => key, 'MODEL_COMPLETION_TRUNCATED'), 'evaluation.ordinaryCaseProgress.failure.truncated');
  equal(evaluatorFailureMessage(key => key, 'UNKNOWN', 'Safe detail'), 'Safe detail');
  const failed = { ...base, state: 'failed' as const, progress: { ...progress, phase: 'result' as const } };
  const historical = { caseId: base.id, evaluator: result.evaluator, status: 'unscored' as const, reason: 'MODEL_COMPLETION_FAILED' };
  deepEqual(caseExecutionFailure(failed, [historical]), { code: 'MODEL_COMPLETION_FAILED', message: 'MODEL_COMPLETION_FAILED' });
  equal(evaluatorFailureMessage(key => key, undefined, historical.reason), 'evaluation.ordinaryCaseProgress.failure.modelResponse');
  deepEqual(caseExecutionFailure(failed, [{ ...historical, failureCode: 'MODEL_COMPLETION_TRANSPORT_ERROR', reason: 'Connection failed.' }]),
    { code: 'MODEL_COMPLETION_TRANSPORT_ERROR', message: 'Connection failed.' });
  deepEqual(caseExecutionFailure({ ...failed, progress: { ...progress, failure: { code: 'DEVICE_OPENCODE_TIMEOUT', message: 'Timed out.' } } }, [historical]),
    { code: 'DEVICE_OPENCODE_TIMEOUT', message: 'Timed out.' });
});
