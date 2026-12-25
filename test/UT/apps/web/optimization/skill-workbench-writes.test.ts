import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillWorkbenchClient } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-workbench';

const session = {
  id: 'my session', title: '试验', skillName: 'sample', workVersion: 0, source: 'uploaded',
  stage: 'ready', updatedAt: '2026-11-28T00:00:00Z', files: { 'SKILL.md': 'draft' }, messages: [], tasks: [],
};

test('creates a workbench and sends explicit base version and publish confirmation', async () => {
  const calls: [input: string, method: string | undefined, inputBody: unknown][] = [];
  const api = createSkillWorkbenchClient(async (input, init) => {
    assert.equal(init?.credentials, 'same-origin');
    calls.push([String(input), init?.method, JSON.parse(String(init?.body))]);
    return Response.json({ session });
  });
  assert.equal((await api.create('demo', '试验')).id, session.id);
  await api.bind('demo', session.id, 'sample', 0);
  await api.publish('demo', session.id, true);
  assert.deepEqual(calls, [
    ['/v1/projects/demo/optimization/skill-workbench/sessions', 'POST', { title: '试验' }],
    ['/v1/projects/demo/optimization/skill-workbench/sessions/my%20session/context', 'PUT', { skillName: 'sample', version: 0 }],
    ['/v1/projects/demo/optimization/skill-workbench/sessions/my%20session/publish', 'POST', { confirmed: true }],
  ]);
});

test('links generated output to the same workbench session for explicit sync', async () => {
  let call = 0;
  const api = createSkillWorkbenchClient(async (input, init) => {
    assert.equal(input, '/v1/projects/demo/optimization/skill-workbench/sessions/my%20session/generation');
    assert.deepEqual(JSON.parse(String(init?.body)), call++ ? { action: 'sync' } : {});
    return Response.json({ generatorSessionId: 'generator-1', session });
  });
  assert.equal((await api.beginGeneration('demo', session.id)).generatorSessionId, 'generator-1');
  assert.deepEqual(await api.syncGeneration('demo', session.id), session);
});
