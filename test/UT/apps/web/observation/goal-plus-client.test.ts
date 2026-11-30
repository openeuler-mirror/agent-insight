import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGoalPlusClient } from '../../../../../apps/web/src/lib/api/goal-plus';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

test('reads sources, filtered goals and exact goal identity with project credentials', async () => {
  const paths: string[] = [];
  const signal = new AbortController().signal;
  const api = createGoalPlusClient(async (path, init) => {
    paths.push(String(path));
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.signal, signal);
    if (paths.length === 1) return Response.json({ sources: [] });
    if (paths.length === 2) return Response.json({ goals: [] });
    return Response.json({ goal: { goalPlusId: 'goal/1', completeness: {}, workItems: [], finalChecks: [], runs: [], links: [] } });
  });
  await api.sources('project/1', signal);
  await api.goals('project/1', 'source a', signal);
  await api.detail('project/1', 'goal/1', 'source a', signal);
  assert.deepEqual(paths, [
    '/v1/projects/project%2F1/observation/goal-plus/sources',
    '/v1/projects/project%2F1/observation/goal-plus/goals?sourceId=source+a',
    '/v1/projects/project%2F1/observation/goal-plus/goals/goal%2F1?sourceId=source+a',
  ]);
});

test('does not turn missing Goals into a successful empty response', async () => {
  const api = createGoalPlusClient(async () => Response.json({
    code: 'GOAL_PLUS_NOT_FOUND', error_id: 'err', request_id: 'req', message: '目标不存在。', retryable: false,
  }, { status: 404 }));
  await assert.rejects(api.detail('project', 'goal', 'source'), (error: unknown) =>
    error instanceof ApiRequestError && error.details.request_id === 'req');
});
