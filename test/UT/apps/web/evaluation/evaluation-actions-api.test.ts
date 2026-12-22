import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { createCaseDiagnosisApi } from '../../../../../apps/web/src/lib/api/modules/diagnosis/case-diagnosis';
import { createEvaluationBatchApi } from '../../../../../apps/web/src/lib/api/modules/evaluation/evaluation-batches';
import { createSpecializedEvaluationApi } from '../../../../../apps/web/src/lib/api/modules/evaluation/specialized-evaluation';

test('previews case evidence before confirming a background diagnosis', async () => {
  const bodies: unknown[] = [];
  const keys: (string | null)[] = [];
  const api = createCaseDiagnosisApi(async (url, request) => {
    equal(String(url), '/v1/projects/project/diagnosis/experiments/a%2Fb/cases/case%20one/diagnoses');
    bodies.push(JSON.parse(String(request?.body)));
    keys.push(new Headers(request?.headers).get('Idempotency-Key'));
    return Response.json({});
  });
  await api.preview('project', 'a/b', 'case one', ['r']);
  await api.start('project', 'a/b', 'case one', ['r'], 'hash', 'confirmed-key');
  deepEqual(bodies, [{ resultIds: ['r'], preview: true }, { resultIds: ['r'], expectedInputHash: 'hash', background: true }]);
  deepEqual(keys, [null, 'confirmed-key']);
});

test('batch trace scoring pins selected Trace revisions', async () => {
  const traces = [{ traceId: 'trace-one', revision: 'revision-two' }];
  const api = createEvaluationBatchApi(async (url, request) => {
    equal(String(url), '/v1/projects/project/diagnosis/batch-tasks/batch');
    equal(new Headers(request?.headers).get('Idempotency-Key'), 'run-key');
    deepEqual(JSON.parse(String(request?.body)), { action: 'evaluate', traces });
    return Response.json({ id: 'run', state: 'queued' });
  });
  await api.submit('project', 'batch', { action: 'evaluate', traces }, 'run-key');
});

test('A/B row retry targets one side and exact run index', async () => {
  const command = { action: 'retry-run', caseId: 'case-1', side: 'b', runIndex: 2 } as const;
  const api = createSpecializedEvaluationApi(async (url, request) => {
    equal(String(url), '/v1/projects/project/diagnosis/grayscale-tasks/task%201');
    deepEqual(JSON.parse(String(request?.body)), command);
    return Response.json({ id: 'run', state: 'queued' });
  });
  await api.submitGrayscaleTask('project', 'task 1', command, 'retry-key');
});
