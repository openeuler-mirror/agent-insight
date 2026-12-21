import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillWorkflowApi } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-workflows';

test('reads Skill execution history with the authenticated project scope', async () => {
  const api = createSkillWorkflowApi(async (input, init) => {
    const url = new URL(String(input), 'http://test');
    assert.equal(url.pathname, '/v1/projects/project/observation/observation-data');
    assert.equal(url.searchParams.get('skill'), '中文 / Skill');
    assert.equal(url.searchParams.get('fields'), 'light');
    assert.equal(url.searchParams.get('cursor'), 'opaque+');
    assert.equal(init?.credentials, 'same-origin');
    return Response.json({ items: [] });
  });
  assert.deepEqual((await api.history('project', '中文 / Skill', 'opaque+')).items, []);
});

test('loads a bookmarked execution within the selected Skill and project', async () => {
  const selectors = [{ executionId: 'execution+' }, { taskId: 'task/1' }] as const;
  const expected = [...selectors];
  const api = createSkillWorkflowApi(async input => {
    const url = new URL(String(input), 'http://test');
    assert.equal(url.pathname, '/v1/projects/project/observation/observation-data');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      skill: '中文 / Skill', fields: 'light', limit: '1', ...expected.shift(),
    });
    return Response.json({ items: [{ executionId: 'execution+' }] });
  });
  for (const selector of selectors) {
    assert.equal((await api.historyExecution('project', '中文 / Skill', selector))?.executionId, 'execution+');
  }
});

test('handles fragmented server-sent chat text and requires a terminal event', async () => {
  const encoder = new TextEncoder();
  const parts = ['data: {"mode":"text","pay', 'load":"Ready"}\r\n\r\n', 'data: {"mode":"done"}\n\n'];
  const api = createSkillWorkflowApi(async (_url, init) => {
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'message');
    const stream = new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(encoder.encode(part));
        controller.close();
      },
    });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const chunks: string[] = [];
  await api.chat('test', 'session', 'Make a useful Skill', 'message', value => chunks.push(value));
  assert.deepEqual(chunks, ['Ready']);

  parts.pop();
  await assert.rejects(api.chat('test', 'session', 'Make a useful Skill', 'message', () => {}),
    /WEB_GENERATOR_STREAM_INTERRUPTED/);
});

test('generator chat exposes the same pending request ID through question acknowledgement', async () => {
  const api = createSkillWorkflowApi(async () => new Response(
    [
      { mode: 'question', payload: { id: 'request/1', question: 'Which?', choices: [{ question: 'Choose' }] } },
      { mode: 'question_answered', payload: { id: 'request/1', status: 'answered' } },
      { mode: 'done' },
    ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
    { headers: { 'Content-Type': 'text/event-stream' } },
  ));
  const events: unknown[] = [];
  assert.equal(await api.chat('p', 'session/1', 'test', 'key', () => {}, undefined, event => events.push(event)), 'done');
  assert.deepEqual(events, [
    { kind: 'question', requestId: 'request/1', question: 'Which?', questions: [{ question: 'Choose' }] },
    { kind: 'resolved', requestId: 'request/1' },
  ]);
});
