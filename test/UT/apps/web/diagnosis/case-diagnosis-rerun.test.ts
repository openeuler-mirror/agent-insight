import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCaseDiagnosisApi, resolveCaseDiagnosisScores } from '../../../../../apps/web/src/lib/api/modules/diagnosis/case-diagnosis';

const target = { experimentId: 'exp / case', caseId: 'case&2', inputHash: 'frozen-hash', results: [{ id: 'score-a' }, { id: 'score-b' }] };

test('reruns the exact result set from a saved diagnosis when the evidence hash still matches', async () => {
  const calls: RequestInit[] = [];
  const api = createCaseDiagnosisApi(async (path, init) => {
    assert.equal(path, '/v1/projects/project/diagnosis/experiments/exp%20%2F%20case/cases/case%262/diagnoses');
    calls.push(init!);
    return Response.json(calls.length === 1 ? { inputHash: target.inputHash } : { id: 'new-diagnosis', state: 'queued' });
  });
  assert.deepEqual(await api.rerun('project', target, 'reviewed-rerun'), { id: 'new-diagnosis', state: 'queued' });
  assert.deepEqual(calls.map(call => JSON.parse(String(call.body))), [
    { resultIds: ['score-a', 'score-b'], preview: true },
    { resultIds: ['score-a', 'score-b'], expectedInputHash: 'frozen-hash', background: true },
  ]);
  assert.equal(new Headers(calls[1].headers).get('Idempotency-Key'), 'reviewed-rerun');
});

test('checks for changed case evidence before the rerun can write', async () => {
  let calls = 0;
  const api = createCaseDiagnosisApi(async () => {
    calls++;
    return Response.json({ inputHash: 'changed-hash' });
  });
  await assert.rejects(() => api.rerun('project', target, 'rerun'), /WEB_CASE_DIAGNOSIS_INPUT_CHANGED/);
  assert.equal(calls, 1);
});

test('a benchmark without an official score can diagnose additional scores for that case only', () => {
  const scores = [
    { id: 'no-score', evaluator: 'official', score: null },
    { id: 'extra', evaluator: 'quality', score: 80, humanScore: 0 },
  ];
  assert.deepEqual(resolveCaseDiagnosisScores('scored', scores), [
    { id: 'extra', evaluator: { key: 'quality' }, displayScore: 0 },
  ]);
  assert.deepEqual(resolveCaseDiagnosisScores([], scores), []);
  assert.deepEqual(resolveCaseDiagnosisScores('scored', undefined), []);
  const selected = [{ id: 'official', evaluator: { key: 'official' }, displayScore: 100 }];
  assert.deepEqual(resolveCaseDiagnosisScores(selected, scores), selected);
});
