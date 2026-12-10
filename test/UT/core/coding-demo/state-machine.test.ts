import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialState, DemoStateError, stepStatus, transition, type DemoEvent,
} from '../../../../packages/core/coding-demo/application/state-machine';
import type { DemoState, DemoStep } from '../../../../packages/core/coding-demo/interfaces/types';

const context = 'state-machine-test';

function rejected(code: string) {
  return (error: unknown) => error instanceof DemoStateError && error.code === code;
}

function advance(state: DemoState, step: DemoStep, event: DemoEvent) {
  return transition(state, step, event).state;
}

test('rejects out-of-order runs, confirms and skips', () => {
  const initial = createInitialState();
  assert.throws(() => transition(initial, 'baseline', { type: 'run' }), rejected('DEMO_STEP_OUT_OF_ORDER'));
  assert.throws(() => transition(initial, 'access', { type: 'confirm' }), rejected('DEMO_STEP_NOT_AWAITING'));
  assert.throws(() => transition(initial, 'access', { type: 'skip' }), rejected('DEMO_STEP_NOT_SKIPPABLE'));
  assert.throws(() => transition(initial, 'access', { type: 'complete' }), rejected('DEMO_STEP_NOT_RUNNING'));

  const running = advance(initial, 'access', { type: 'run' });
  assert.equal(stepStatus(running, 'access').status, 'running');
  assert.throws(() => transition(running, 'access', { type: 'run' }), rejected('DEMO_RUN_IN_PROGRESS'));
});

test('walks the full demo state machine including the optimize confirmation', () => {
  let state = createInitialState();
  for (const step of ['access', 'model', 'baseline', 'round1', 'diagnose'] as const) {
    state = advance(state, step, { type: 'run' });
    state = advance(state, step, { type: 'complete', runId: 'run_' + step });
    state = advance(state, step, { type: 'confirm' });
  }
  assert.equal(state.currentStep, 'optimize');
  assert.equal(stepStatus(state, 'optimize').status, 'awaiting_confirmation');

  const confirmed = transition(state, 'optimize', { type: 'confirm', skillVersion: 2 });
  assert.equal(confirmed.sessionCompleted, false);
  assert.equal(confirmed.state.currentStep, 'round2');
  assert.equal(confirmed.state.optimizedSkillVersion, 2);

  state = advance(confirmed.state, 'round2', { type: 'run' });
  state = advance(state, 'round2', { type: 'complete', runId: 'run_round2' });
  state = advance(state, 'round2', { type: 'confirm' });
  assert.equal(state.currentStep, 'compare');
  assert.equal(stepStatus(state, 'compare').status, 'awaiting_confirmation');

  const completed = transition(state, 'compare', { type: 'confirm' });
  assert.equal(completed.sessionCompleted, true);
  assert.equal(stepStatus(completed.state, 'compare').status, 'done');
});

test('only the optimize step may be skipped and skipping advances to round2', () => {
  const state: DemoState = { schemaVersion: 1, currentStep: 'optimize',
    steps: { optimize: { status: 'awaiting_confirmation' } } };
  const skipped = transition(state, 'optimize', { type: 'skip', reason: context });
  assert.equal(skipped.sessionCompleted, false);
  assert.equal(skipped.state.currentStep, 'round2');
  assert.equal(stepStatus(skipped.state, 'optimize').status, 'skipped');

  const later: DemoState = { schemaVersion: 1, currentStep: 'round2',
    steps: { optimize: { status: 'skipped' }, round2: { status: 'awaiting_confirmation' } } };
  assert.throws(() => transition(later, 'round2', { type: 'skip' }), rejected('DEMO_STEP_NOT_SKIPPABLE'));
});

test('rerunning an earlier step invalidates later progress but keeps skipped steps', () => {
  const state: DemoState = {
    schemaVersion: 1, currentStep: 'compare', initialSkillVersion: 1, optimizedSkillVersion: 2,
    steps: {
      access: { status: 'done' }, model: { status: 'done' }, baseline: { status: 'done' },
      round1: { status: 'done' }, diagnose: { status: 'done' }, optimize: { status: 'skipped' },
      round2: { status: 'done' }, compare: { status: 'awaiting_confirmation' },
    },
  };
  const rerun = transition(state, 'round1', { type: 'run' });
  assert.equal(rerun.state.currentStep, 'round1');
  assert.equal(stepStatus(rerun.state, 'round1').status, 'running');
  assert.equal(stepStatus(rerun.state, 'diagnose').status, 'idle');
  assert.equal(stepStatus(rerun.state, 'diagnose').invalidatedBy, 'round1');
  assert.equal(stepStatus(rerun.state, 'round2').status, 'idle');
  assert.equal(stepStatus(rerun.state, 'optimize').status, 'skipped');
  assert.equal(stepStatus(rerun.state, 'compare').status, 'idle');
});

test('rerunning an earlier step clears stale diagnosis and optimization binding', () => {
  const state: DemoState = {
    schemaVersion: 1, currentStep: 'compare',
    diagnosisRunId: 'old-report', diagnosisAttemptKey: 'old-key', diagnosisForce: true,
    diagnosisExecutionId: 'execution-1', optimizedSkillVersion: 2, optimizePublishedVersion: 2,
    steps: {
      baseline: { status: 'done' }, round1: { status: 'done' }, diagnose: { status: 'done' },
      optimize: { status: 'done' }, round2: { status: 'done' }, compare: { status: 'awaiting_confirmation' },
    },
  };
  const rerun = transition(state, 'round1', { type: 'run' }).state;
  assert.equal(rerun.diagnosisRunId, undefined);
  assert.equal(rerun.diagnosisAttemptKey, undefined);
  assert.equal(rerun.diagnosisForce, undefined);
  assert.equal(rerun.diagnosisExecutionId, undefined);
  assert.equal(rerun.optimizedSkillVersion, undefined);
  assert.equal(rerun.optimizePublishedVersion, undefined);
  assert.equal(stepStatus(rerun, 'diagnose').status, 'idle');
  assert.equal(stepStatus(rerun, 'optimize').status, 'idle');
});

test('rerunning round2 keeps the diagnosis and published Skill', () => {
  const state: DemoState = {
    schemaVersion: 1, currentStep: 'compare', diagnosisRunId: 'current-report',
    diagnosisAttemptKey: 'current-key', diagnosisExecutionId: 'execution-1',
    optimizedSkillVersion: 2, optimizePublishedVersion: 2,
    steps: {
      baseline: { status: 'done' }, round1: { status: 'done' }, diagnose: { status: 'done' },
      optimize: { status: 'done' }, round2: { status: 'done' }, compare: { status: 'awaiting_confirmation' },
    },
  };
  const rerun = transition(state, 'round2', { type: 'run' }).state;
  assert.equal(rerun.diagnosisRunId, 'current-report');
  assert.equal(rerun.diagnosisAttemptKey, 'current-key');
  assert.equal(rerun.diagnosisExecutionId, 'execution-1');
  assert.equal(rerun.optimizedSkillVersion, 2);
});

test('failure records the error code and a failed run may be retried', () => {
  const running = advance(createInitialState(), 'access', { type: 'run' });
  const failed = advance(running, 'access', { type: 'fail', errorCode: 'DEMO_READINESS_FAILED' });
  assert.equal(stepStatus(failed, 'access').status, 'failed');
  assert.equal(stepStatus(failed, 'access').errorCode, 'DEMO_READINESS_FAILED');
  assert.equal(advance(failed, 'access', { type: 'run' }).steps.access?.status, 'running');
});
