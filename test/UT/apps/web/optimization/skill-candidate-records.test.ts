import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canRecheckStaticQuality, createSkillCandidateClient } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-candidates';

test('scope review to the selected version and require an inactive publication', async () => {
  assert.equal(canRecheckStaticQuality({ hasRetestableSource: true, sourceExperimentId: 'exp-1' }), false);
  assert.equal(canRecheckStaticQuality({ hasRetestableSource: true, sourceDiagnosisId: 'diagnosis-1' }), false);
  assert.equal(canRecheckStaticQuality({ hasRetestableSource: false }), false);
  assert.equal(canRecheckStaticQuality({ hasRetestableSource: true, sourceExperimentId: null }), true);
  const seen: [string, string | undefined, unknown][] = [];
  const api = createSkillCandidateClient(async (path, init) => {
    seen.push([String(path), init?.method, init?.body ? JSON.parse(String(init.body)) : undefined]);
    if (String(path).includes('downloadCandidate')) return new Response('PK', { headers: { 'Content-Type': 'application/zip' } });
    return init?.method === 'POST' ? Response.json({ version: { version: 4 } }) : Response.json({ records: [] });
  });
  await api.list('demo', 'sample tool', 3, { sessionId: 'draft-42' });
  await api.list('demo', 'sample tool', 3, { diagnosisId: 'diagnosis-7' });
  assert.equal(await (await api.download('demo', 'sample tool', 3, { candidateId: 'candidate-1' })).text(), 'PK');
  await assert.rejects(createSkillCandidateClient(async () => Response.json({ records: [] })).download('demo', 'sample', 3, { candidateId: 'candidate-1' }));
  await api.publish('demo', 'sample tool', 'candidate #1');
  const route = '/v1/projects/demo/optimization/skill-workbench/skills/sample%20tool/optimizations';
  assert.deepEqual(seen, [
    [route + '?version=3&sessionId=draft-42', undefined, undefined],
    [route + '?version=3&diagnosisId=diagnosis-7', undefined, undefined],
    [route + '?version=3&downloadCandidate=candidate-1', undefined, undefined],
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
