import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvaluationClient } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation';

test('requests a specific saved dataset version with project and session scope', async () => {
  const api = createEvaluationClient(async (path, init) => {
    assert.equal(path, '/v1/projects/my%20project/evaluation/datasets/d123?revision=12');
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({ id: 'd123', revision: '12' });
  });
  assert.equal((await api.get('my project', 'd123', '12')).revision, '12');
});

test('replacements supply a version precondition and operation key', async () => {
  const api = createEvaluationClient(async (path, init) => {
    assert.equal(path, '/v1/projects/my-project/evaluation/datasets/d123');
    assert.equal(init?.method, 'PATCH');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('If-Match'), '"3"');
    assert.equal(headers.get('Idempotency-Key'), 'request-123');
    assert.equal(JSON.parse(String(init?.body)).name, 'My Cases');
    return Response.json({ id: 'd123', revision: '4' });
  });
  const result = await api.replace('my-project', 'd123', '3', { name: 'My Cases' }, 'request-123');
  assert.equal(result.revision, '4');
});

test('experiment creation preserves the selected evidence and idempotency key', async () => {
  const draft = {
    name: 'Compare cases',
    plan: {
      mode: 'score_only' as const,
      dataset: { id: 'data', revision: '3', digest: 'sha256:digest' },
      evaluators: [{ key: 'exact-match', version: '1.0.0' }],
      evidence: [{ caseId: 'case-a', traceId: 'trace-a', revision: 'artifact-a', spanId: 'span-a' }],
    },
  };
  const api = createEvaluationClient(async (path, init) => {
    assert.equal(path, '/v1/projects/test/evaluation/experiments');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('idempotency-key'), 'create-1');
    assert.deepEqual(JSON.parse(String(init?.body)), draft);
    return Response.json({ id: 'experiment-a' });
  });
  assert.equal((await api.createExperiment('test', draft, 'create-1')).id, 'experiment-a');
});

test('experiment commands use distinct start, cancellation and report addresses', async () => {
  const calls: unknown[] = [];
  const api = createEvaluationClient(async (path, init) => {
    calls.push([path, init?.method, new Headers(init?.headers).get('idempotency-key')]);
    return Response.json({ id: 'run-a' });
  });
  assert.equal((await api.startExperiment('test', 'experiment/a', 'start-1')).id, 'run-a');
  await api.getExperimentReport('test', 'experiment/a');
  await api.cancelExperiment('test', 'experiment/a');
  const prefix = '/v1/projects/test/evaluation/experiments/experiment%2Fa';
  assert.deepEqual(calls, [
    [prefix + '/runs', 'POST', 'start-1'],
    [prefix + '/report', undefined, null],
    [prefix + '/cancellation', 'PUT', null],
  ]);
});
