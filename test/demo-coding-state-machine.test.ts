/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createInitialState,
  parseState,
  transition,
  stepStatus,
  DemoStateError,
} from '@/lib/demo/coding/state-machine';

test('初始状态停在 access，所有步骤未开始', () => {
  const state = createInitialState();
  assert.equal(state.currentStep, 'access');
  assert.equal(stepStatus(state, 'access').status, 'idle');
  assert.equal(stepStatus(state, 'compare').status, 'idle');
});

test('不能跳过未完成的步骤直接运行', () => {
  const state = createInitialState();
  assert.throws(
    () => transition(state, 'baseline', { type: 'run' }),
    (error: unknown) => error instanceof DemoStateError && error.code === 'DEMO_STEP_OUT_OF_ORDER',
  );
});

test('运行 → 完成 → 确认后推进到下一步', () => {
  let state = createInitialState();
  state = transition(state, 'access', { type: 'run' }).state;
  state = transition(state, 'access', { type: 'complete' }).state;
  assert.equal(stepStatus(state, 'access').status, 'awaiting_confirmation');
  const confirmed = transition(state, 'access', { type: 'confirm' });
  assert.equal(confirmed.state.currentStep, 'model');
  assert.equal(stepStatus(confirmed.state, 'access').status, 'done');
});

test('未完成时确认会被拒绝', () => {
  const state = transition(createInitialState(), 'access', { type: 'run' }).state;
  assert.throws(
    () => transition(state, 'access', { type: 'confirm' }),
    (error: unknown) => error instanceof DemoStateError && error.code === 'DEMO_STEP_NOT_AWAITING',
  );
});

test('第 1 轮确认后直接进入诊断，不再有单独的查看执行步骤', () => {
  let state = createInitialState();
  for (const step of ['access', 'model', 'baseline', 'round1'] as const) {
    state = transition(state, step, { type: 'run' }).state;
    state = transition(state, step, { type: 'complete' }).state;
    state = transition(state, step, { type: 'confirm' }).state;
  }
  assert.equal(state.currentStep, 'diagnose');
});

test('诊断不能跳过，只有优化 Skill 可以跳过', () => {
  let state = createInitialState();
  for (const step of ['access', 'model', 'baseline', 'round1'] as const) {
    state = transition(state, step, { type: 'run' }).state;
    state = transition(state, step, { type: 'complete' }).state;
    state = transition(state, step, { type: 'confirm' }).state;
  }
  assert.throws(
    () => transition(state, 'diagnose', { type: 'skip', reason: 'test' }),
    (error: unknown) => error instanceof DemoStateError && error.code === 'DEMO_STEP_NOT_SKIPPABLE',
  );
});

test('重跑已完成步骤会让下游失效但保留跳过标记', () => {
  let state = createInitialState();
  for (const step of ['access', 'model', 'baseline', 'round1'] as const) {
    state = transition(state, step, { type: 'run' }).state;
    state = transition(state, step, { type: 'complete' }).state;
    state = transition(state, step, { type: 'confirm' }).state;
  }
  state = transition(state, 'diagnose', { type: 'run' }).state;
  state = transition(state, 'diagnose', { type: 'diagnosis', diagnosisRunId: 'diag_1' }).state;
  state = transition(state, 'diagnose', { type: 'confirm' }).state;
  state = transition(state, 'optimize', { type: 'skip', reason: 'test' }).state;
  const rerun = transition(state, 'round1', { type: 'run' }).state;
  assert.equal(rerun.currentStep, 'round1');
  assert.equal(stepStatus(rerun, 'round1').status, 'running');
  assert.equal(stepStatus(rerun, 'optimize').status, 'skipped');
  assert.equal(stepStatus(rerun, 'diagnose').status, 'idle');
  assert.equal(rerun.steps.diagnose?.invalidatedBy, 'round1');
});

test('确认 compare 后会话完成', () => {
  let state = createInitialState();
  const steps = ['access', 'model', 'baseline', 'round1', 'diagnose', 'optimize', 'round2'] as const;
  for (const step of steps) {
    state = transition(state, step, { type: 'run' }).state;
    state = transition(state, step, { type: 'complete' }).state;
    state = transition(state, step, { type: 'confirm' }).state;
  }
  assert.equal(state.currentStep, 'compare');
  assert.equal(stepStatus(state, 'compare').status, 'awaiting_confirmation');
  const done = transition(state, 'compare', { type: 'confirm' });
  assert.equal(done.sessionCompleted, true);
});

test('诊断事件记录 runId 并进入待确认', () => {
  let state = createInitialState();
  for (const step of ['access', 'model', 'baseline', 'round1'] as const) {
    state = transition(state, step, { type: 'run' }).state;
    state = transition(state, step, { type: 'complete' }).state;
    state = transition(state, step, { type: 'confirm' }).state;
  }
  state = transition(state, 'diagnose', { type: 'run' }).state;
  state = transition(state, 'diagnose', { type: 'diagnosis', diagnosisRunId: 'diag_1' }).state;
  assert.equal(stepStatus(state, 'diagnose').status, 'awaiting_confirmation');
  assert.equal(state.steps.diagnose?.runId, 'diag_1');
});

test('旧会话里的「查看执行」进度被迁移到第 1 轮或诊断', () => {
  const stored = JSON.stringify({
    schemaVersion: 1,
    currentStep: 'inspect',
    steps: {
      round1: { status: 'done' },
      inspect: { status: 'awaiting_confirmation' },
    },
  });
  const state = parseState(stored);
  assert.equal(state.currentStep, 'diagnose');
  assert.equal(Object.hasOwn(state.steps, 'inspect'), false);
});
