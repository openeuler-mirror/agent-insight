import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillCandidateClient } from '../../../../../apps/web/src/lib/api/skill-candidates';

test('scope review to the selected version and require an inactive publication', async () => {
  const seen: [string, string | undefined, unknown][] = [];
  const api = createSkillCandidateClient(async (path, init) => {
    seen.push([String(path), init?.method, init?.body ? JSON.parse(String(init.body)) : undefined]);
    return init?.method === 'POST' ? Response.json({ version: { version: 4 } }) : Response.json({ records: [] });
  });
  await api.list('demo', 'sample tool', 3, { sessionId: 'draft-42' });
  await api.list('demo', 'sample tool', 3, { diagnosisId: 'diagnosis-7' });
  await api.publish('demo', 'sample tool', 'candidate #1');
  const route = '/v1/projects/demo/optimization/skill-workbench/skills/sample%20tool/optimizations';
  assert.deepEqual(seen, [
    [route + '?version=3&sessionId=draft-42', undefined, undefined],
    [route + '?version=3&diagnosisId=diagnosis-7', undefined, undefined],
    [route + '/candidate%20%231/publish', 'POST', { confirmed: true, verificationMode: 'external', activate: false }],
  ]);
});

test('preserves the workbench retest outcome and normalized numeric scores', async () => {
  const api = createSkillCandidateClient(async (path, init) => {
    assert.equal(path, '/v1/projects/demo/optimization/skill-workbench/skills/sample/optimizations/candidate/retest');
    assert.equal(init?.method, 'POST');
    return Response.json({ experimentId: 'exp-1', sourceScore: 0.7, candidateScore: 0.8, passed: true });
  });
  const outcome = await api.retest('demo', 'sample', 'candidate');
  assert.deepEqual(outcome, { experimentId: 'exp-1', sourceScore: 0.7, candidateScore: 0.8, passed: true });
});
