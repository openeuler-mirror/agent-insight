import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentRuntimeApi } from '../../../../../apps/web/src/lib/api/modules/foundation/agent-runtime/agent-runtime';

test('sends Skill generator replies scoped to the session and project', async () => {
  const api = createAgentRuntimeApi(async (input, init) => {
    assert.equal(input, '/v1/platform/agent/respond');
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'reply');
    assert.deepEqual(JSON.parse(String(init?.body)), { projectId: 'p', scope: { kind: 'generator', sessionId: 'session/1' },
      kind: 'question', requestId: 'request/1', reply: [['answer']] });
    return Response.json({ success: true });
  });
  await api.respond('p', { kind: 'generator', sessionId: 'session/1' },
    { kind: 'question', requestId: 'request/1', reply: [['answer']] }, 'reply');
});

test('tracks v0 background task counters inside the selected project', async () => {
  const api = createAgentRuntimeApi(async (input) => {
    const url = new URL(String(input), 'https://web.test');
    assert.equal(url.pathname, '/v1/platform/background-tasks');
    assert.deepEqual(Object.fromEntries(url.searchParams), { projectId: 'p', skill: 'test', version: '0', taskType: 'trajectory-eval' });
    return Response.json({ counts: { queued: 1, running: 2, done: 0, failed: 0 }, tasks: [] });
  });
  assert.equal((await api.background('p', { skill: 'test', version: 0, taskType: 'trajectory-eval' })).counts.running, 2);
});
