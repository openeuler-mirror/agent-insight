import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillCandidateClient } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-candidates';

test('scope review to the selected version and require an inactive publication', async () => {
  const seen: [string, string | undefined, unknown][] = [];
  const candidate = {
    id: 'candidate-1', baseVersion: 3, sourceDiagnosisId: 'diagnosis-7', status: 'pending_retest',
    hasRetestableSource: true, sourceExperimentId: 'experiment-7',
    verification: { restoredPaths: [], missingReferences: [], blockingFindings: 0 },
  };
  const api = createSkillCandidateClient(async (path, init) => {
    seen.push([String(path), init?.method, init?.body ? JSON.parse(String(init.body)) : undefined]);
    if (String(path).includes('diagnosisId=')) return Response.json({ records: [candidate] });
    if (String(path).includes('downloadCandidate')) return new Response('PK', { headers: { 'Content-Type': 'application/zip' } });
    if (String(path).endsWith('/confirm-manual')) return Response.json({ record: { id: 'candidate #1',
      status: 'manual_verified', verificationMode: 'manual' } });
    return init?.method === 'POST' ? Response.json({ version: { version: 4 } }) : Response.json({ records: [] });
  });
  await api.list('demo', 'sample tool', 3);
  assert.deepEqual(await api.list('demo', 'sample tool', 3, { diagnosisId: 'diagnosis-7' }), [candidate]);
  const invalid = createSkillCandidateClient(async () => Response.json({ records: [{ ...candidate,
    verification: { ...candidate.verification, blockingFindings: -1 },
  }] }));
  await assert.rejects(invalid.list('demo', 'sample tool', 3, { diagnosisId: 'diagnosis-7' }), /WEB_API_RESPONSE_ERROR/);
  assert.equal(await (await api.download('demo', 'sample tool', 3, { candidateId: 'candidate-1' })).text(), 'PK');
  await assert.rejects(createSkillCandidateClient(async () => Response.json({ records: [] })).download('demo', 'sample', 3, { candidateId: 'candidate-1' }));
  assert.equal((await api.confirmManual('demo', 'sample tool', 'candidate #1')).status, 'manual_verified');
  await assert.rejects(api.confirmManual('demo', 'sample tool', 'mismatch'));
  await api.publish('demo', 'sample tool', 'candidate #1');
  const route = '/v1/projects/demo/optimization/skill-workbench/skills/sample%20tool/optimizations';
  assert.deepEqual(seen, [
    [route + '?version=3', undefined, undefined],
    [route + '?version=3&diagnosisId=diagnosis-7', undefined, undefined],
    [route + '?version=3&downloadCandidate=candidate-1', undefined, undefined],
    [route + '/candidate%20%231/confirm-manual', 'POST', { confirmed: true }],
    [route + '/mismatch/confirm-manual', 'POST', { confirmed: true }],
    [route + '/candidate%20%231/publish', 'POST', { confirmed: true, verificationMode: 'external', activate: false }],
  ]);
});

test('preserves the diagnosis candidate retest outcome and normalized numeric scores', async () => {
  const api = createSkillCandidateClient(async (path, init) => {
    assert.equal(path, '/v1/projects/demo/optimization/skill-workbench/skills/sample/optimizations/candidate/retest');
    assert.equal(init?.method, 'POST');
    return Response.json({ experimentId: 'exp-1', sourceScore: 0.7, candidateScore: 0.8, passed: true });
  });
  const outcome = await api.retest('demo', 'sample', 'candidate');
  assert.deepEqual(outcome, { experimentId: 'exp-1', sourceScore: 0.7, candidateScore: 0.8, passed: true });
});
