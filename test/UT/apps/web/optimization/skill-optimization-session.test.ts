import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillOptimizationSessionApi, isRepairSession } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-optimization-session';

test('uses the selected version for session and plan actions including v0', async () => {
  assert.equal(isRepairSession('wb-native-repair-1'), true);
  assert.equal(isRepairSession('workbench-mock-repair-2'), true);
  assert.equal(isRepairSession('skill-opt-session-3'), false);
  const requests: [string, string | undefined, unknown][] = [];
  const api = createSkillOptimizationSessionApi(async (input, init) => {
    requests.push([String(input), init?.method, init?.body ? JSON.parse(String(init.body)) : undefined]);
    assert.equal(init?.credentials, 'same-origin');
    return Response.json(requests.length === 1 ? { kind: 'opt', sessions: [] } : { plan: null });
  });
  await api.list('team', 'demo', 0);
  await api.createPlan('team', 'opt session', 'demo', 0);
  assert.deepEqual(requests, [
    ['/v1/projects/team/optimization/skill-sessions?kind=opt&skillName=demo&baseVersion=0', undefined, undefined],
    ['/v1/projects/team/optimization/skill-opt/plan', 'POST', { sessionId: 'opt session', skillName: 'demo', baseVersion: 0 }],
  ]);
});

test('emits optimization text with an explicit terminal draft', async () => {
  const api = createSkillOptimizationSessionApi(async (input, init) => {
    assert.equal(input, '/v1/projects/team/optimization/skill-opt/chat');
    assert.deepEqual(JSON.parse(String(init?.body)), { threadId: 'opt-1', skillName: 'demo', baseVersion: 0, userFeedback: '更简洁' });
    return new Response([
      'data: {"mode":"text","payload":"建议"}\n\n',
      'data: {"mode":"done","payload":{"draft":{"summary":"已修改","files":{"SKILL.md":"new"}}}}\n\n',
    ].join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const messages: string[] = [];
  assert.deepEqual(await api.chat('team', { threadId: 'opt-1', skillName: 'demo', baseVersion: 0, userFeedback: '更简洁' },
    delta => messages.push(delta)), { summary: '已修改', files: { 'SKILL.md': 'new' } });
  assert.deepEqual(messages, ['建议']);
});
