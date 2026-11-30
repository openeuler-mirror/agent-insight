import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentRuntimeApi } from '../../../../../apps/web/src/lib/api/agent-runtime';

test('links the request from a streaming Agent to its scoped response', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const api = createAgentRuntimeApi(async (input, init) => {
    calls.push({ url: String(input), init });
    if (calls.length > 1) return Response.json({ success: true });
    return new Response(
      'event: ready\ndata: {"streamId":"stream/1"}\n\nevent: question\ndata: {"requestId":"request/1","questions":[{"question":"Which?"}]}\n\n'
        + 'event: done\ndata: {"sessionId":"session/1","output":"done"}\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
  });
  const events: unknown[] = [];
  const done = await api.stream({ projectId: 'p', query: 'ask' }, 'run', event => events.push(event));
  assert.deepEqual(done, { sessionId: 'session/1', output: 'done' });
  assert.deepEqual(events, [
    { kind: 'ready', streamId: 'stream/1' },
    { kind: 'interaction', request: { kind: 'question', requestId: 'request/1', question: undefined, questions: [{ question: 'Which?' }] } },
  ]);
  await api.respond('p', { kind: 'agent-stream', streamId: 'stream/1' },
    { kind: 'question', requestId: 'request/1', reply: [['answer']] }, 'reply');
  assert.equal(calls[1].url, '/v1/platform/agent/respond');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { projectId: 'p', scope: { kind: 'agent-stream', streamId: 'stream/1' },
    kind: 'question', requestId: 'request/1', reply: [['answer']] });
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
