import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillLibraryClient } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-library';

test('uploads a Skill directory and carries its paths and target name without supplying an owner', async () => {
  const api = createSkillLibraryClient(async (input, init) => {
    assert.equal(input, '/v1/projects/demo/optimization/skills/upload');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.headers, undefined);
    assert.ok(init?.body instanceof FormData);
    assert.deepEqual(init.body.getAll('paths'), ['sample/SKILL.md', 'sample/examples/input.txt']);
    assert.equal(init.body.get('targetSkillName'), 'sample');
    assert.equal(init.body.get('user'), null);
    return Response.json({ name: 'sample', version: 0 }, { status: 201 });
  });
  const result = await api.upload('demo', [
    { path: 'sample/SKILL.md', file: new File(['hello'], 'SKILL.md') },
    { path: 'sample/examples/input.txt', file: new File(['example'], 'input.txt') },
  ], 'sample');
  assert.deepEqual(result, { name: 'sample', version: 0 });
});

test('rejects ambiguous or escaping package paths before upload', async () => {
  const api = createSkillLibraryClient(async () => {
    assert.fail('invalid package made a network request');
  });
  const file = new File(['hello'], 'SKILL.md');
  await assert.rejects(api.upload('demo', [{ path: '../SKILL.md', file }]), /WEB_INVALID_SKILL_DIRECTORY/);
  await assert.rejects(api.upload('demo', [{ path: 'sample/docs/SKILL.md', file }]), /WEB_INVALID_SKILL_DIRECTORY/);
});

test('acts on the requested Skill and version using encoded path segments and authenticated session', async () => {
  const calls: { path: string; method?: string; body: unknown }[] = [];
  const api = createSkillLibraryClient(async (input, init) => {
    assert.equal(init?.credentials, 'same-origin');
    calls.push({ path: String(input), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ name: 'test+skill', version: 0 });
  });
  await api.activate('my team', 'test+skill', 0);
  await api.deleteVersion('my team', 'test+skill', 1);
  await api.deleteSkill('my team', 'test+skill');
  assert.deepEqual(calls, [
    { path: '/v1/projects/my%20team/optimization/skills/test%2Bskill/activate', method: 'POST', body: { version: 0 } },
    { path: '/v1/projects/my%20team/optimization/skills/test%2Bskill/versions/1', method: 'DELETE', body: undefined },
    { path: '/v1/projects/my%20team/optimization/skills?name=test%2Bskill', method: 'DELETE', body: undefined },
  ]);
});

test('parses only the selected skill version then publishes only the current generator session', async () => {
  const paths: string[] = [];
  const api = createSkillLibraryClient(async (input, init) => {
    paths.push(String(input));
    return String(input).endsWith('parse-flow')
      ? Response.json({ parsed: true, flow: { steps: [] } })
      : Response.json({ skill: { name: 'sample' }, version: { version: 0 }, isNewSkill: true });
  });
  assert.deepEqual(await api.parseFlow('demo', 'sample', 0), { parsed: true, flow: { steps: [] } });
  assert.deepEqual(await api.publishGenerated('demo', 'session-1'), { name: 'sample', version: 0, isNewSkill: true });
  assert.deepEqual(paths, [
    '/v1/projects/demo/optimization/skills/sample/versions/0/parse-flow',
    '/v1/projects/demo/optimization/skills/publish',
  ]);
});

test('uses only the authenticated project session for enterprise synchronization', async () => {
  let call = 0;
  const api = createSkillLibraryClient(async (input, init) => {
    assert.equal(input, '/v1/projects/demo/optimization/skills/sync-enterprise');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.body, undefined);
    if (!call++) return Response.json({ enabled: true, isSyncing: false });
    assert.equal(init?.method, 'POST');
    return Response.json({ totalSkills: 1, successCount: 1, failedCount: 0, results: [{ success: true, skillName: 'shared' }] });
  });
  assert.deepEqual(await api.enterpriseSyncStatus('demo'), { enabled: true, isSyncing: false });
  assert.equal((await api.syncEnterprise('demo')).successCount, 1);
});
