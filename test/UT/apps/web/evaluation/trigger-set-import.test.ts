import { deepEqual, equal, rejects, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { datasetTriggerCases, importTriggerJson } from '../../../../../apps/web/src/lib/api/modules/evaluation/trigger-set-import';
import { createSpecializedEvaluationApi } from '../../../../../apps/web/src/lib/api/modules/evaluation/specialized-evaluation';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('trigger JSON upload handles root arrays and items envelopes', () => {
  const items = [{ query: '  review request ', shouldTrigger: false, rationale: ' negative ', source: 'trace-mined' }, null];
  const expected = [{ query: 'review request', shouldTrigger: false, rationale: 'negative', source: 'user-added' }];
  deepEqual(importTriggerJson(JSON.stringify(items)), expected);
  deepEqual(importTriggerJson(JSON.stringify({ items })), expected);
  throws(() => importTriggerJson('{"items":[{"query":" " }]}'), /WEB_TRIGGER_UPLOAD_EMPTY/);
});

test('dataset import keeps selected unique questions and marks them as positive', () => {
  const item = { expectedOutput: '', evaluationFocus: '', tags: [], trajectory: '', values: {} };
  deepEqual(datasetTriggerCases([
    { ...item, id: 'old', input: 'already' },
    { ...item, id: '1', input: 'question ', evaluationFocus: 'topic' },
    { ...item, id: '2', input: 'question' },
    { ...item, id: 'skip', input: 'ignored' },
  ], [{ query: 'already', shouldTrigger: false }], new Set(['old', '1', '2'])),
  [{ query: 'question', shouldTrigger: true, source: 'user-added', rationale: 'topic' }]);
});

test('trigger save scopes a historical conflict and cancellation targets the exact run', async () => {
  const path = '/v1/projects/p/evaluation/skill-eval/trigger/%E6%B5%8B%20%E8%AF%95';
  let requestCount = 0;
  const api = createSpecializedEvaluationApi(async (url, request) => {
    requestCount++;
    if (requestCount === 1) {
      equal(String(url), path);
      equal(new Headers(request?.headers).get('Idempotency-Key'), 'save-key');
      equal(JSON.parse(String(request?.body)).versionId, 'v2');
      return Response.json({ code: 'TRIGGER_SET_VERSION_CONFLICT', message: 'latest version changed', request_id: 'request', error_id: 'e', retryable: false }, { status: 409 });
    }
    equal(String(url), path + '/run/run%2F1/cancel');
    equal(request?.method, 'POST');
    return Response.json({ run: { id: 'run/1', status: 'cancelled' } });
  });
  await rejects(api.saveTriggerSet('p', '测 试', { versionId: 'v2', description: '', items: [] }, 'save-key'),
    (error: unknown) => error instanceof ApiRequestError && error.details.error_id === 'e');
  equal((await api.cancelTriggerRun('p', '测 试', 'run/1')).run.status, 'cancelled');
});
