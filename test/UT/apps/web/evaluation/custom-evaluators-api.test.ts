import { deepEqual, equal, rejects } from 'node:assert/strict';
import { test } from 'node:test';
import { createCustomEvaluatorApi, type CustomEvaluator } from '../../../../../apps/web/src/lib/api/custom-evaluators';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

const evaluator: CustomEvaluator = {
  id: 'custom-test', name: 'case_judge', category: 'res', description: '', status: 'draft',
  evaluatorType: 'LLM', llmConfig: { systemPrompt: 'Assess {{output}}' },
};

test('publishing pins the base version and detects a concurrent edit', async () => {
  const api = createCustomEvaluatorApi(async (url, request) => {
    equal(String(url), '/v1/projects/p/evaluation/user-evaluators/custom-test/publications');
    equal(new Headers(request?.headers).get('If-Match'), '"r-3"');
    deepEqual(JSON.parse(String(request?.body)), { evaluator, baseVersion: 3, note: 'Updated' });
    return Response.json({ code: 'REVISION_MISMATCH', error_id: 'err', request_id: 'req', message: 'Conflict', retryable: false }, { status: 412 });
  });
  await rejects(api.publish('p', evaluator.id, evaluator, {
    selected: { id: 'v-3', version: 3, evaluator }, versions: [], readOnly: false, revision: '"r-3"',
  }, 'Updated'), (error: unknown) => error instanceof ApiRequestError && error.details.error_id === 'err');
});

test('saved Skill preview keeps the evaluator version and exact relative path', async () => {
  const api = createCustomEvaluatorApi(async (url, request) => {
    equal(String(url), '/v1/projects/p/evaluation/user-evaluators/custom-test/skills/a%20b/files?path=docs%2Fchecks.md&version=v-2');
    equal(request?.credentials, 'same-origin');
    return Response.json({ files: [] });
  });
  await api.savedFiles('p', 'custom-test', 'a b', 'v-2', 'docs/checks.md');
});
