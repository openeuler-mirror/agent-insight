import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeBehavior } from '../../../../packages/core/optimization/application/verification-summary';

test('an average improvement cannot hide a regression or an unmet target', () => {
  const summary = summarizeBehavior([
    { caseId: 'regressed', base: 80, cand: 70, delta: -10, reason: '' },
    { caseId: 'target', base: 0, cand: 100, delta: 100, reason: 'Target was unmet', targetMet: false },
  ], 2, 1);
  assert.equal(summary.ok, false);
  assert.equal(summary.delta, 45);
  assert.equal(summary.reused, 1);
  assert.deepEqual(summary.regressions.map(item => item.caseId), ['regressed']);
  assert.deepEqual(summary.targetFailures.map(item => item.caseId), ['target']);
  assert.equal(summary.incomplete, undefined);
});

test('a real zero counts while a failed run is flagged as missing evidence', () => {
  const summary = summarizeBehavior([
    { caseId: 'zero', base: 0, cand: 0, delta: 0, reason: '' },
    { caseId: 'unavailable', base: 30, cand: null, delta: null, reason: 'Execution timed out' },
  ], 2);
  assert.equal(summary.measured, 1);
  assert.equal(summary.baseMean, 0);
  assert.equal(summary.candMean, 0);
  assert.match(summary.incomplete ?? '', /1\/2/);
});
