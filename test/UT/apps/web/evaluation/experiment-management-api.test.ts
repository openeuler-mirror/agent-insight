import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { createExperimentManagementApi } from '../../../../../apps/web/src/lib/api/experiment-management';
import { appendCaseEvidence, frozenAppendCandidates } from '../../../../../apps/web/src/lib/experiment-append-cases';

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
