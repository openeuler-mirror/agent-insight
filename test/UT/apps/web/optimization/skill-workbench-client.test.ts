import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { createSkillWorkbenchClient } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-workbench';

test('uses the common project-scoped Workbench list and the selected session detail', async () => {
  const controller = new AbortController();
  const row = { id: 'session/1', title: '排查', skillName: null, workVersion: null, source: null, stage: 'empty', updatedAt: '2026-11-28T00:00:00Z' };
  const detail = { ...row, files: { 'SKILL.md': '# Example' }, messages: [], tasks: [
    { id: 'repair', type: 'optimization', status: 'running', repairProgress: {
      stage: 'editing', attempt: 2, batch: 1, batches: 2, recovery: 'length', issueCount: 2,
      calls: [{ maxOutputTokens: 16384, model: 'fixture', result: 'truncated', finishReason: 'length', durationMs: 10 },
        { model: 'fixture', result: 'completed', finishReason: 'stop', durationMs: 15 }],
    } },
  ] };
  const calls: string[] = [];
  const client = createSkillWorkbenchClient(async (url, init) => {
    calls.push(String(url));
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.signal, controller.signal);
    return Response.json(calls.length === 1 ? { kind: 'workbench', sessions: [row] } : { session: detail });
  });
  assert.deepEqual(await client.listSessions('p/1', controller.signal), [row]);
  assert.deepEqual(await client.getSession('p/1', row.id, controller.signal), detail);
  assert.deepEqual(calls, [
    '/v1/projects/p%2F1/optimization/skill-sessions?kind=workbench',
    '/v1/projects/p%2F1/optimization/skill-workbench/sessions/session%2F1',
  ]);
});

test('rejects a different session kind and preserves server error identifiers', async () => {
  const wrongKind = createSkillWorkbenchClient(async () => Response.json({ kind: 'generator', sessions: [] }));
  await assert.rejects(wrongKind.listSessions('p'), /WEB_API_RESPONSE_ERROR/);
  const failure = { code: 'WORKBENCH_SESSION_FORBIDDEN', message: '会话禁止访问', request_id: 'r1', error_id: 'e1', retryable: false };
  const forbidden = createSkillWorkbenchClient(async () => Response.json(failure, { status: 403 }));
  await assert.rejects(forbidden.getSession('p', 's'), (error: unknown) =>
    error instanceof ApiRequestError && error.details.request_id === failure.request_id);
});
