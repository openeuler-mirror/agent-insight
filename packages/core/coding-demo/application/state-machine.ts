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

import { DEMO_STEPS, type DemoState, type DemoStep, type DemoStepState } from '../interfaces/types';

export class DemoStateError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 409) {
    super(message);
    this.name = 'DemoStateError';
    this.code = code;
    this.status = status;
  }
}

export type DemoEvent =
  | { type: 'run' }
  | { type: 'complete'; runId?: string; commandId?: string }
  | { type: 'fail'; errorCode?: string; errorMessage?: string }
  | { type: 'confirm'; skillVersion?: number }
  | { type: 'skip'; reason?: string }
  | { type: 'diagnosis'; diagnosisRunId: string };

export interface DemoTransitionResult {
  state: DemoState;
  sessionCompleted: boolean;
}

// optimize 需要用户在工作台完成编辑，进入即视为「已完成待确认」，确认时读取当前激活版本。
const DISPLAY_STEPS: readonly DemoStep[] = ['optimize', 'compare'];
const DETECTION_STEPS: readonly DemoStep[] = ['access', 'model'];
// 诊断是示例的核心闭环，必须真实跑一次；只有优化 Skill 允许跳过。
const SKIPPABLE_STEPS: readonly DemoStep[] = ['optimize'];

export function createInitialState(): DemoState {
  return { schemaVersion: 1, currentStep: 'access', steps: {} };
}

export function stepStatus(state: DemoState, step: DemoStep): DemoStepState {
  return state.steps[step] || { status: 'idle' };
}

export function stepIndex(step: DemoStep): number {
  return DEMO_STEPS.indexOf(step);
}

export function nextStep(step: DemoStep): DemoStep | null {
  const index = stepIndex(step);
  return index >= 0 && index < DEMO_STEPS.length - 1 ? DEMO_STEPS[index + 1] : null;
}

export function isDetectionStep(step: DemoStep): boolean {
  return DETECTION_STEPS.includes(step);
}

export function isDisplayStep(step: DemoStep): boolean {
  return DISPLAY_STEPS.includes(step);
}

export function isSkippableStep(step: DemoStep): boolean {
  return SKIPPABLE_STEPS.includes(step);
}

function clone(state: DemoState): DemoState {
  return { ...state, steps: { ...state.steps } };
}

function advance(state: DemoState, from: DemoStep): boolean {
  const next = nextStep(from);
  if (!next) return true;
  state.currentStep = next;
  if (isDisplayStep(next)) {
    state.steps[next] = { status: 'awaiting_confirmation', completedAt: new Date().toISOString() };
  } else if (state.steps[next]?.status === 'running') {
    // 保持进行中的状态，不把正在执行的步骤重置。
  } else {
    state.steps[next] = { status: 'idle' };
  }
  return false;
}

function clearDiagnosis(state: DemoState): void {
  state.diagnosisRunId = undefined;
  state.diagnosisAttemptKey = undefined;
  state.diagnosisForce = undefined;
  state.diagnosisExecutionId = undefined;
}

function clearOptimization(state: DemoState): void {
  state.optimizedSkillVersion = undefined;
  state.optimizePublishedVersion = undefined;
}

function invalidateAfter(state: DemoState, step: DemoStep): void {
  const from = stepIndex(step);
  for (const later of DEMO_STEPS.slice(from + 1)) {
    const current = state.steps[later];
    if (!current) continue;
    if (current.status === 'skipped') continue;
    state.steps[later] = { status: 'idle', invalidatedBy: step };
  }
}

export function transition(state: DemoState, step: DemoStep, event: DemoEvent): DemoTransitionResult {
  const next = clone(state);
  const current = stepStatus(next, step);
  const currentIndex = stepIndex(next.currentStep);
  const targetIndex = stepIndex(step);

  if (event.type === 'run') {
    if (targetIndex > currentIndex) {
      throw new DemoStateError('DEMO_STEP_OUT_OF_ORDER', '只能运行当前步骤或重跑已完成步骤');
    }
    if (current.status === 'running') {
      throw new DemoStateError('DEMO_RUN_IN_PROGRESS', '本步骤正在执行');
    }
    if (targetIndex < currentIndex && !['done', 'awaiting_confirmation', 'failed', 'skipped'].includes(current.status)) {
      throw new DemoStateError('DEMO_STEP_OUT_OF_ORDER', '前置步骤尚未完成');
    }
    if (targetIndex < currentIndex) invalidateAfter(next, step);
    // Re-running or invalidating diagnose/optimize must not keep the previous report or Skill.
    if (targetIndex <= stepIndex('diagnose')) clearDiagnosis(next);
    if (targetIndex <= stepIndex('optimize')) clearOptimization(next);
    next.currentStep = step;
    next.steps[step] = { ...current, status: 'running', startedAt: new Date().toISOString(), completedAt: undefined, errorCode: undefined, errorMessage: undefined, invalidatedBy: undefined };
    return { state: next, sessionCompleted: false };
  }

  if (event.type === 'complete') {
    if (current.status !== 'running') {
      throw new DemoStateError('DEMO_STEP_NOT_RUNNING', '步骤不在执行中');
    }
    next.steps[step] = {
      ...current,
      status: 'awaiting_confirmation',
      completedAt: new Date().toISOString(),
      ...(event.runId ? { runId: event.runId } : {}),
      ...(event.commandId ? { commandId: event.commandId } : {}),
    };
    return { state: next, sessionCompleted: false };
  }

  if (event.type === 'fail') {
    if (current.status !== 'running') {
      throw new DemoStateError('DEMO_STEP_NOT_RUNNING', '步骤不在执行中');
    }
    next.steps[step] = {
      ...current,
      status: 'failed',
      completedAt: new Date().toISOString(),
      errorCode: event.errorCode || 'DEMO_STEP_FAILED',
      errorMessage: event.errorMessage || '步骤执行失败',
    };
    return { state: next, sessionCompleted: false };
  }

  if (event.type === 'diagnosis') {
    if (current.status !== 'running') {
      throw new DemoStateError('DEMO_STEP_NOT_RUNNING', '步骤不在执行中');
    }
    next.steps[step] = {
      ...current,
      status: 'awaiting_confirmation',
      runId: event.diagnosisRunId,
      completedAt: new Date().toISOString(),
    };
    return { state: next, sessionCompleted: false };
  }

  if (event.type === 'confirm') {
    if (step !== next.currentStep) {
      throw new DemoStateError('DEMO_STEP_OUT_OF_ORDER', '只能确认当前步骤');
    }
    if (current.status !== 'awaiting_confirmation') {
      throw new DemoStateError('DEMO_STEP_NOT_AWAITING', '步骤尚未完成，不能继续');
    }
    const completed: DemoStepState = { ...current, status: 'done' };
    next.steps[step] = completed;
    if (step === 'optimize' && Number.isInteger(event.skillVersion)) {
      next.optimizedSkillVersion = event.skillVersion;
    }
    const sessionCompleted = advance(next, step);
    return { state: next, sessionCompleted };
  }

  if (event.type === 'skip') {
    if (step !== next.currentStep) {
      throw new DemoStateError('DEMO_STEP_OUT_OF_ORDER', '只能跳过当前步骤');
    }
    if (!isSkippableStep(step)) {
      throw new DemoStateError('DEMO_STEP_NOT_SKIPPABLE', '该步骤不支持跳过');
    }
    if (current.status === 'running') {
      throw new DemoStateError('DEMO_RUN_IN_PROGRESS', '步骤正在执行，不能跳过');
    }
    next.steps[step] = {
      ...current,
      status: 'skipped',
      completedAt: new Date().toISOString(),
      skippedReason: event.reason,
    };
    const sessionCompleted = advance(next, step);
    return { state: next, sessionCompleted };
  }

  throw new DemoStateError('DEMO_EVENT_INVALID', '未知的步骤事件');
}

export function parseState(raw: string | null | undefined): DemoState {
  if (!raw) return createInitialState();
  try {
    const parsed = JSON.parse(raw);
    if (
      !parsed
      || parsed.schemaVersion !== 1
      || typeof parsed.currentStep !== 'string'
      || (parsed.currentStep !== 'inspect' && !DEMO_STEPS.includes(parsed.currentStep))
    ) {
      throw new Error('invalid shape');
    }
    const steps = parsed.steps && typeof parsed.steps === 'object' ? { ...parsed.steps } : {};
    // 旧会话里「查看执行」已并入第 1 轮修复：丢弃该步骤并把进度落到第 1 轮或诊断。
    const currentIsInspect = parsed.currentStep === 'inspect';
    if (steps.inspect) delete steps.inspect;
    const currentStep: DemoStep = currentIsInspect
      ? (steps.round1?.status === 'done' ? 'diagnose' : 'round1')
      : parsed.currentStep as DemoStep;
    return {
      schemaVersion: 1,
      currentStep,
      steps,
      ...(Number.isInteger(parsed.initialSkillVersion) ? { initialSkillVersion: parsed.initialSkillVersion } : {}),
      ...(Number.isInteger(parsed.optimizedSkillVersion) ? { optimizedSkillVersion: parsed.optimizedSkillVersion } : {}),
      ...(Number.isInteger(parsed.optimizePublishedVersion) ? { optimizePublishedVersion: parsed.optimizePublishedVersion } : {}),
      ...(typeof parsed.diagnosisRunId === 'string' ? { diagnosisRunId: parsed.diagnosisRunId } : {}),
      ...(typeof parsed.diagnosisAttemptKey === 'string' ? { diagnosisAttemptKey: parsed.diagnosisAttemptKey } : {}),
      ...(typeof parsed.diagnosisForce === 'boolean' ? { diagnosisForce: parsed.diagnosisForce } : {}),
      ...(typeof parsed.diagnosisExecutionId === 'string' ? { diagnosisExecutionId: parsed.diagnosisExecutionId } : {}),
      ...(typeof parsed.skillWorkbenchSessionId === 'string' ? { skillWorkbenchSessionId: parsed.skillWorkbenchSessionId } : {}),
      ...(typeof parsed.optimizationRecordId === 'string' ? { optimizationRecordId: parsed.optimizationRecordId } : {}),
    };
  } catch {
    throw new DemoStateError('DEMO_STATE_CORRUPT', '示例进度已损坏，请重置后重试', 500);
  }
}
