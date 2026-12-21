import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { DiagnosisOptimizationRun, DiagnosisRunEvent } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-optimization-session';
import { diagnosisOptimizationSteps } from '../../../../../apps/web/src/lib/modules/optimization/diagnosis-optimization-progress';

const files: DiagnosisRunEvent = { kind: 'files', sequence: 1, files: [{ path: 'SKILL.md', change: 'updated' }] };
const checked: DiagnosisRunEvent = {
  kind: 'verification', sequence: 2, verification: { restoredPaths: [], missingReferences: [], blockingFindings: 0 },
};
const failedCheck: DiagnosisRunEvent = { ...checked, verification: { ...checked.verification, blockingFindings: 2 } };
const steps = (state: DiagnosisOptimizationRun['state'], ...events: DiagnosisRunEvent[]) =>
  diagnosisOptimizationSteps({ id: 'run', state, events });

test('diagnosis optimization steps advance only after persisted events or a saved report', () => {
  assert.deepEqual(steps('queued'), ['done', 'waiting', 'waiting', 'waiting']);
  assert.deepEqual(steps('running', { kind: 'tool', sequence: 1, tool: 'read', status: 'completed' }),
    ['done', 'running', 'waiting', 'waiting']);
  assert.deepEqual(steps('running', files), ['done', 'done', 'running', 'waiting']);
  assert.deepEqual(steps('running', files, checked), ['done', 'done', 'running', 'waiting']);
  assert.deepEqual(steps('succeeded', files, checked), ['done', 'done', 'done', 'done']);
});

test('diagnosis optimization retains completed stages and reports rejection separately from a saved result', () => {
  assert.deepEqual(steps('cancelled', files), ['done', 'done', 'stopped', 'waiting']);
  assert.deepEqual(steps('failed'), ['done', 'failed', 'waiting', 'waiting']);
  assert.deepEqual(steps('succeeded', files, failedCheck), ['done', 'done', 'failed', 'done']);
});

test('behavior retest keeps quality in progress until it returns and flags a regression', () => {
  const running: DiagnosisRunEvent = { kind: 'behavior', sequence: 3, status: 'running' };
  const done: DiagnosisRunEvent = {
    kind: 'behavior', sequence: 4, status: 'completed', result: { experimentId: 'experiment', sourceScore: 100, candidateScore: 0, passed: false },
  };
  assert.deepEqual(steps('running', files, checked, running), ['done', 'done', 'running', 'waiting']);
  assert.deepEqual(steps('succeeded', files, checked, running, done), ['done', 'done', 'failed', 'done']);
  const passed: DiagnosisRunEvent = { ...done, result: { ...done.result, sourceScore: 0, candidateScore: 100, passed: true } };
  assert.deepEqual(steps('running', files, checked, running, passed), ['done', 'done', 'done', 'running']);
  assert.deepEqual(steps('cancelled', files, checked, running), ['done', 'done', 'stopped', 'waiting']);
  assert.deepEqual(steps('succeeded', files, checked, { kind: 'behavior', sequence: 3, status: 'skipped', reason: 'no-source' }),
    ['done', 'done', 'done', 'done']);
});
