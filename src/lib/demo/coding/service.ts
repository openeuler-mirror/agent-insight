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

import { randomBytes } from 'node:crypto';
import { demoExecution, demoTraceRequest, exportAgentDebugTraceBundle } from './trace';
import { requireCoreExperimentContext } from '@/lib/storage-core/experiments';
import type { DemoRun, DemoSession, SkillVersion } from '@prisma/client';

import { prisma } from '@/lib/storage/prisma';
import { computeSkillSnapshotHash } from '@/lib/skill-workbench/domain';
import { ReliabilityError, requireOwnedClient } from '@/lib/reliability/client-registry';
import { createCommand, markSent } from '@/lib/reliability/command-bus';
import { dispatchCommand } from '@/lib/reliability/control-dispatch';
import {
  ensureDemoSkill,
  publishDemoSkillVersion,
  readDemoSkillImprovedSource,
} from './skill-asset';
import { buildComparison, type ComparisonExecution, type ComparisonRun } from './comparison';
import { extractSuggestions, readDemoDiagnosis } from './suggestions';
import { publishedFindings } from '@/lib/diagnosis/presentation';
import {
  createInitialState,
  isDetectionStep,
  isDisplayStep,
  parseState,
  transition,
  DemoStateError,
  type DemoEvent,
} from './state-machine';
import {
  DEMO_ASSETS_VERSION,
  DEMO_RUN_STEPS,
  DEMO_SCENARIO,
  DEMO_SKILL_NAME,
  DEMO_STEPS,
  type DemoAcceptance,
  type DemoComparison,
  type DemoRunStep,
  type DemoRunView,
  type DemoSessionView,
  type DemoSkillComparison,
  type DemoSkillVersionView,
  type DemoState,
  type DemoStep,
} from './types';
import { buildReadiness, pickDemoClient } from './readiness';

const COMMAND_TTL_MS = 30 * 60 * 1000;

// 命令 payload 与客户端执行器按 demo_/run_ 前缀校验，创建时直接生成同形 ID。
function demoId(prefix: 'demo' | 'run'): string {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}

const RUN_VERSION: Record<DemoRunStep, string> = {
  baseline: 'none',
  round1: 'v1',
  round2: 'v2',
  verify: 'none',
};

export function demoError(code: string, message: string, status = 409): ReliabilityError {
  return new ReliabilityError(code, message, status);
}

export function toDemoError(error: unknown): ReliabilityError {
  if (error instanceof ReliabilityError) return error;
  if (error instanceof DemoStateError) return new ReliabilityError(error.code, error.message, error.status);
  const value = error as { code?: string; message?: string; status?: number };
  return new ReliabilityError(value?.code || 'DEMO_INTERNAL_ERROR', value?.message || '示例执行失败', value?.status || 500);
}

function parseAcceptance(raw: string | null | undefined): DemoAcceptance | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      schemaVersion: Number(parsed.schemaVersion) || 1,
      passed: Boolean(parsed.passed),
      assertions: Array.isArray(parsed.assertions) ? parsed.assertions : [],
      passedCount: Number(parsed.passedCount) || 0,
      failedCount: Number(parsed.failedCount) || 0,
      symptomIds: Array.isArray(parsed.symptomIds) ? parsed.symptomIds.map(String) : [],
      regressions: Array.isArray(parsed.regressions) ? parsed.regressions.map(String) : [],
      ...(Number.isFinite(parsed.durationMs) ? { durationMs: Number(parsed.durationMs) } : {}),
      ...(parsed.harnessError ? { harnessError: String(parsed.harnessError) } : {}),
    };
  } catch {
    return null;
  }
}

export function toRunView(row: DemoRun): DemoRunView {
  return {
    id: row.id,
    step: row.step as DemoRunStep,
    version: row.version,
    skillName: row.skillName || null,
    skillVersion: row.skillVersion ?? null,
    taskId: row.taskId || null,
    executionId: row.executionId || null,
    commandId: row.commandId || null,
    status: row.status,
    acceptance: parseAcceptance(row.acceptanceJson),
    errorCode: row.errorCode || null,
    errorMessage: row.errorMessage || null,
    startedAt: row.startedAt instanceof Date ? row.startedAt.toISOString() : String(row.startedAt),
    completedAt: row.completedAt instanceof Date ? row.completedAt.toISOString() : row.completedAt || null,
  };
}

export function toSessionView(row: DemoSession, runs: DemoRun[]): DemoSessionView {
  return {
    id: row.id,
    scenario: row.scenario,
    status: row.status,
    clientId: row.clientId || null,
    currentStep: row.currentStep as DemoStep,
    state: parseState(row.stateJson),
    baseline: parseAcceptance(row.baselineJson),
    skillName: row.skillName || null,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    runs: runs.map(toRunView),
  };
}

export async function loadDemoSession(user: string, sessionId: string): Promise<{ row: DemoSession; state: DemoState; runs: DemoRun[] }> {
  const row = await prisma.demoSession.findFirst({ where: { id: sessionId, user } });
  if (!row) throw demoError('DEMO_SESSION_NOT_FOUND', '示例会话不存在', 404);
  const runs = await prisma.demoRun.findMany({
    where: { sessionId, user },
    orderBy: { startedAt: 'asc' },
  });
  return { row, state: parseState(row.stateJson), runs };
}

// 旧会话在引入工作台优化记录之前发布过版本：读取时补一次记录，保证跳转有数据。
async function backfillOptimizationLink(user: string, row: DemoSession, state: DemoState): Promise<DemoState> {
  const publishedVersion = state.optimizePublishedVersion;
  if (!publishedVersion || state.skillWorkbenchSessionId) return state;
  try {
    const skill = await ensureDemoSkill(user);
    const link = await ensureDemoOptimizationRecord({
      user,
      skillId: skill.skillId,
      baseVersion: Math.max(1, state.initialSkillVersion ?? 1),
      publishedVersion,
      summary: 'Coding Agent 示例：按诊断建议自动发布的改进版本',
    });
    const next: DemoState = {
      ...state,
      skillWorkbenchSessionId: link.sessionId,
      optimizationRecordId: link.recordId,
    };
    await saveState(row, next);
    return next;
  } catch {
    return state;
  }
}

export async function getDemoSessionView(user: string, sessionId: string): Promise<DemoSessionView> {
  let loaded = await loadDemoSession(user, sessionId);
  if (await reconcileDemoCommands(user, loaded.row, loaded.runs)) loaded = await loadDemoSession(user, sessionId);
  // Trace 入库可能晚于命令回执；读取会话时做一次惰性解析，顺便补示例标签。
  for (const run of loaded.runs.slice(-5)) {
    if (run.executionId || !run.taskId) continue;
    const execution = await resolveRunExecution(user, run.taskId);
    if (!execution) continue;
    run.executionId = execution.id;
    try { await prisma.demoRun.update({ where: { id: run.id }, data: { executionId: execution.id } }); } catch {}
    await markDemoExecution(user, execution.id).catch(() => {});
  }
  const view = toSessionView(loaded.row, loaded.runs);
  const state = await backfillOptimizationLink(user, loaded.row, view.state);
  return state === view.state ? view : { ...view, state };
}

export async function getCurrentDemoSession(user: string): Promise<DemoSessionView | null> {
  let row = await prisma.demoSession.findFirst({
    where: { user, scenario: DEMO_SCENARIO, status: { in: ['active', 'completed'] } },
    orderBy: { updatedAt: 'desc' },
  });
  if (!row) return null;
  let runs = await prisma.demoRun.findMany({ where: { sessionId: row.id, user }, orderBy: { startedAt: 'asc' } });
  if (await reconcileDemoCommands(user, row, runs)) {
    const loaded = await loadDemoSession(user, row.id);
    row = loaded.row;
    runs = loaded.runs;
  }
  const view = toSessionView(row, runs);
  const state = await backfillOptimizationLink(user, row, view.state);
  return state === view.state ? view : { ...view, state };
}

async function readDemoRunReceipt(user: string, run: DemoRun, statuses: string[]) {
  if (!run.commandId || !run.clientId) return null;
  const command = await prisma.reliabilityCommand.findFirst({ where: {
    commandId: run.commandId, user, clientId: run.clientId, action: 'RUN_DEMO_STEP',
    status: { in: statuses },
  } });
  if (!command) return null;
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(command.payloadJson); } catch { return null; }
  return payload?.sessionId === run.sessionId && payload.runId === run.id && payload.step === run.step ? command : null;
}

export async function loadDemoSessionForTraceDeletion(user: string, sessionId: string) {
  const loaded = await loadDemoSession(user, sessionId);
  for (const run of loaded.runs) {
    if (run.executionId || run.taskId) continue;
    const command = await readDemoRunReceipt(user, run, ['SUCCEEDED']);
    if (!command) continue;
    let result: unknown;
    try { result = JSON.parse(command.resultJson || '{}'); } catch { continue; }
    if (!result || typeof result !== 'object' || !('taskId' in result) || typeof result.taskId !== 'string' || !result.taskId) continue;
    const updated = await saveCompletedRun(user, run, result);
    run.taskId = updated.taskId;
    run.executionId = updated.executionId;
  }
  return loaded;
}

async function reconcileDemoCommands(user: string, row: DemoSession, runs: DemoRun[]): Promise<boolean> {
  if (row.status === 'reset') return false;
  const state = parseState(row.stateJson);
  let settled = false;
  for (const run of new Map(runs.map(run => [run.step, run])).values()) {
    const unfinished = ['pending', 'running'].includes(run.status)
      || state.steps[run.step as DemoStep]?.status === 'running'
      || (run.step === 'baseline' && run.status === 'succeeded' && !row.baselineJson);
    if (!unfinished) continue;
    const command = await readDemoRunReceipt(user, run, ['SUCCEEDED', 'FAILED', 'EXPIRED', 'DELIVERY_FAILED']);
    if (!command) continue;
    // 命令回执与示例状态分开持久化；只用已保存且绑定一致的终态回执补齐中断的同步。
    if (command.status === 'SUCCEEDED') {
      let result: unknown = null;
      try { result = JSON.parse(command.resultJson || '{}'); } catch {}
      await completeRun({ user, run, result });
    } else {
      await failRun({ user, run, code: command.errorCode || command.status,
        message: command.errorMessage || '命令未完成或已超时' });
    }
    settled = true;
  }
  return settled;
}

export async function createDemoSession(user: string, input: { clientId?: string | null } = {}): Promise<DemoSessionView> {
  const clientId = input.clientId ? String(input.clientId).trim() : null;
  if (clientId) await requireOwnedClient(user, clientId);
  const skill = await ensureDemoSkill(user);
  // 示例的初始版本固定为内置 v1：上一轮优化过的版本不能成为新会话的起点。
  const seed = await prisma.skillVersion.findFirst({ where: { skillId: skill.skillId, version: 1 }, select: { version: true } });
  const initialSkillVersion = seed?.version ?? skill.activeVersion;
  if (initialSkillVersion !== skill.activeVersion) {
    try { await prisma.skill.update({ where: { id: skill.skillId }, data: { activeVersion: initialSkillVersion } }); } catch {}
  }
  const state: DemoState = { ...createInitialState(), initialSkillVersion };
  const row = await prisma.demoSession.create({
    data: {
      id: demoId('demo'),
      user,
      scenario: DEMO_SCENARIO,
      clientId,
      skillName: DEMO_SKILL_NAME,
      currentStep: state.currentStep,
      stateJson: JSON.stringify(state),
    },
  });
  return toSessionView(row, []);
}

async function saveState(row: DemoSession, state: DemoState, status?: string): Promise<void> {
  await prisma.demoSession.update({
    where: { id: row.id },
    data: {
      stateJson: JSON.stringify(state),
      currentStep: state.currentStep,
      ...(status ? { status } : {}),
    },
  });
}

async function applyEvent(row: DemoSession, state: DemoState, step: DemoStep, event: DemoEvent): Promise<{ state: DemoState; sessionCompleted: boolean }> {
  const result = transition(state, step, event);
  await saveState(row, result.state, result.sessionCompleted ? 'completed' : undefined);
  return result;
}

export function buildFallbackCommand(sessionId: string, step: DemoRunStep, runId: string, skillVersion?: number | null): string {
  const parts = ['agent-insight', 'demo', 'coding', '--session', sessionId, '--step', step, '--run', runId];
  if ((step === 'round1' || step === 'round2') && Number.isInteger(skillVersion)) {
    parts.push('--skill-version', String(skillVersion));
  }
  return parts.join(' ');
}

async function resolveRunExecution(user: string, taskId: string | null | undefined) {
  if (!taskId) return null;
  return demoExecution({ taskId });
}

const DEMO_TAG_NAME = '示例数据';

async function ensureDemoTag(user: string): Promise<string> {
  if (requireCoreExperimentContext().actor.username !== user) throw demoError('DEMO_OWNER_MISMATCH', '示例用户不匹配', 403);
  const tags = await demoTraceRequest('/v1/compat/tags');
  const existing = tags.find((tag: { name: string; kind: string }) => tag.name === DEMO_TAG_NAME && tag.kind === 'business');
  if (existing) return existing.id;
  const created = await demoTraceRequest('/v1/compat/tags', 'POST', { name: DEMO_TAG_NAME, description: 'Coding Agent 示例产生的 Trace', kind: 'business', color: '#7c3aed' });
  return created.id;
}

export async function markDemoExecution(user: string, executionId: string | null | undefined): Promise<void> {
  if (!executionId) return;
  await demoTraceRequest('/v1/compat/executions/' + encodeURIComponent(executionId) + '/tags', 'POST', { tagIds: [await ensureDemoTag(user)] });
}

async function saveCompletedRun(user: string, run: DemoRun, result: Record<string, unknown>): Promise<DemoRun> {
  const taskId = typeof result.taskId === 'string' ? result.taskId : null;
  const acceptance = result.acceptance && typeof result.acceptance === 'object' ? result.acceptance : null;
  const execution = await resolveRunExecution(user, taskId);
  return prisma.demoRun.update({
    where: { id: run.id },
    data: {
      status: 'succeeded',
      taskId: taskId || run.taskId || null,
      executionId: execution?.id || run.executionId || null,
      acceptanceJson: acceptance ? JSON.stringify(acceptance) : null,
      skillVersion: Number.isInteger(result.skillVersion) ? Number(result.skillVersion) : run.skillVersion,
      completedAt: new Date(),
      errorCode: null,
      errorMessage: null,
    },
  });
}

async function completeRun(input: { user: string; run: DemoRun; result: unknown }): Promise<DemoRunView> {
  const { user, run } = input;
  const result = input.result && typeof input.result === 'object' ? input.result as Record<string, unknown> : {};
  const updated = await saveCompletedRun(user, run, result);
  try {
    const loaded = await loadDemoSession(user, run.sessionId);
    const step = run.step === 'verify' ? null : run.step as DemoStep;
    if (step && loaded.state.steps[step]?.status === 'running') {
      await applyEvent(loaded.row, loaded.state, step, { type: 'complete', runId: run.id, commandId: run.commandId || undefined });
    }
  } catch {
    // 状态机已推进或会话被重置时，运行记录仍需保留。
  }
  if (updated.executionId) {
    await markDemoExecution(user, updated.executionId).catch(() => {});
  }
  if (run.step === 'baseline' && updated.acceptanceJson) {
    try { await prisma.demoSession.update({ where: { id: run.sessionId }, data: { baselineJson: updated.acceptanceJson } }); } catch {}
  }
  return toRunView(updated);
}

async function failRun(input: { user: string; run: DemoRun; code?: string; message?: string }): Promise<DemoRunView> {
  const { user, run } = input;
  const code = input.code || 'DEMO_STEP_FAILED';
  const message = input.message || '示例步骤执行失败';
  const updated = await prisma.demoRun.update({
    where: { id: run.id },
    data: { status: 'failed', errorCode: code, errorMessage: message, completedAt: new Date() },
  });
  try {
    const loaded = await loadDemoSession(user, run.sessionId);
    const step = run.step === 'verify' ? null : run.step as DemoStep;
    if (step && loaded.state.steps[step]?.status === 'running') {
      await applyEvent(loaded.row, loaded.state, step, { type: 'fail', errorCode: code, errorMessage: message });
    }
  } catch {
    // 同上，历史运行记录不被状态机错误回滚。
  }
  return toRunView(updated);
}

export interface RunStepResult {
  session: DemoSessionView;
  run: DemoRunView | null;
  fallbackCommand?: string;
  commandId?: string;
  readiness?: Awaited<ReturnType<typeof buildReadiness>>;
}

export async function runDemoStep(
  user: string,
  sessionId: string,
  step: DemoStep,
  options: { clientId?: string | null } = {},
): Promise<RunStepResult> {
  if (!DEMO_STEPS.includes(step)) throw demoError('DEMO_STEP_INVALID', '未知的示例步骤', 400);
  if (isDisplayStep(step)) throw demoError('DEMO_STEP_NOT_RUNNABLE', '该步骤只需查看后继续，无需运行', 400);
  const loaded = await loadDemoSession(user, sessionId);
  if (loaded.row.status === 'reset') throw demoError('DEMO_SESSION_RESET', '示例会话已重置', 409);
  const state = loaded.state;

  if (isDetectionStep(step)) {
    await applyEvent(loaded.row, state, step, { type: 'run' });
    let readiness: Awaited<ReturnType<typeof buildReadiness>>;
    try {
      readiness = await buildReadiness(user, options.clientId ?? loaded.row.clientId);
    } catch (error) {
      const failure = toDemoError(error);
      const broken = await loadDemoSession(user, sessionId);
      await applyEvent(broken.row, broken.state, step, { type: 'fail', errorCode: failure.code, errorMessage: failure.message }).catch(() => {});
      throw failure;
    }
    const ready = step === 'access' ? readiness.access.ready : readiness.model.ready;
    const fresh = await loadDemoSession(user, sessionId);
    if (ready) {
      await applyEvent(fresh.row, fresh.state, step, { type: 'complete' });
    } else {
      const reason = step === 'access' ? readiness.access.reason : readiness.model.reason;
      await applyEvent(fresh.row, fresh.state, step, { type: 'fail', errorCode: 'DEMO_READINESS_FAILED', errorMessage: reason || '环境检查未通过' });
    }
    const view = await getDemoSessionView(user, sessionId);
    return { session: view, run: null, readiness };
  }

  const runStep = step as DemoRunStep;
  if (!DEMO_RUN_STEPS.includes(runStep)) throw demoError('DEMO_STEP_INVALID', '未知的运行步骤', 400);

  let clientId = options.clientId ?? loaded.row.clientId;
  let clientError: ReliabilityError | null = null;
  try {
    const client = await pickDemoClient(user, clientId);
    clientId = client.clientId;
  } catch (error) {
    clientError = toDemoError(error);
    if (clientError.code === 'DEMO_CLIENT_REQUIRED' || clientError.code === 'DEMO_CLIENT_NOT_FOUND') {
      throw clientError;
    }
  }

  const skill = await ensureDemoSkill(user);
  const skillVersion = runStep === 'round1'
    ? (state.initialSkillVersion ?? skill.activeVersion)
    : runStep === 'round2' ? skill.activeVersion : null;

  if (runStep !== 'verify') await applyEvent(loaded.row, state, runStep as DemoStep, { type: 'run' });
  const run = await prisma.demoRun.create({
    data: {
      id: demoId('run'),
      sessionId,
      user,
      clientId: clientId || null,
      step: runStep,
      version: RUN_VERSION[runStep],
      skillName: skillVersion === null ? null : DEMO_SKILL_NAME,
      skillVersion,
      status: 'pending',
    },
  });
  const payload: Record<string, unknown> = {
    sessionId,
    scenario: DEMO_SCENARIO,
    step: runStep,
    runId: run.id,
    assetsVersion: DEMO_ASSETS_VERSION,
    ...(skillVersion === null ? {} : { skillName: DEMO_SKILL_NAME, skillVersion }),
  };
  const fallbackCommand = buildFallbackCommand(sessionId, runStep, run.id, skillVersion);

  if (clientError || !clientId) {
    const view = await getDemoSessionView(user, sessionId);
    return { session: view, run: toRunView(run), fallbackCommand };
  }

  try {
    const command = await createCommand({
      user,
      clientId,
      action: 'RUN_DEMO_STEP',
      payload,
      ttlMs: COMMAND_TTL_MS,
    });
    await prisma.demoRun.update({ where: { id: run.id }, data: { commandId: command.commandId } });
    const dispatched = await dispatchCommand(clientId, command);
    if (dispatched.delivered) await markSent(command.commandId, 'wss');
    const view = await getDemoSessionView(user, sessionId);
    return { session: view, run: toRunView({ ...run, commandId: command.commandId }), commandId: command.commandId };
  } catch (error) {
    const failure = toDemoError(error);
    await failRun({ user, run, code: failure.code, message: failure.message });
    throw failure;
  }
}

export async function handleDemoCommandReceipt(input: {
  commandId: string;
  status: string;
  resultJson?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}): Promise<void> {
  if (!['SUCCEEDED', 'FAILED', 'EXPIRED', 'DELIVERY_FAILED'].includes(input.status)) return;
  const run = await prisma.demoRun.findFirst({ where: { commandId: input.commandId } });
  if (!run) return;
  const user = run.user;
  if (input.status === 'SUCCEEDED') {
    let result: unknown = null;
    try { result = JSON.parse(input.resultJson || '{}'); } catch { result = null; }
    await completeRun({ user, run, result });
    return;
  }
  if (['FAILED', 'EXPIRED', 'DELIVERY_FAILED'].includes(input.status)) {
    await failRun({
      user,
      run,
      code: input.errorCode || (input.status === 'FAILED' ? 'DEMO_STEP_FAILED' : input.status),
      message: input.errorMessage || (input.status === 'FAILED' ? '示例步骤执行失败' : '命令未送达或已超时'),
    });
  }
}

export async function reportDemoRun(input: {
  user: string;
  sessionId: string;
  runId: string;
  result: unknown;
  clientId?: string | null;
}): Promise<DemoRunView> {
  const run = await prisma.demoRun.findFirst({
    where: { id: input.runId, sessionId: input.sessionId, user: input.user },
  });
  if (!run) throw demoError('DEMO_RUN_NOT_FOUND', '示例运行不存在', 404);
  if (input.clientId && run.clientId && input.clientId !== run.clientId) {
    throw demoError('DEMO_CLIENT_MISMATCH', '运行不属于当前客户端', 403);
  }
  if (run.status === 'succeeded') return toRunView(run);
  return completeRun({ user: input.user, run, result: input.result });
}

export async function beginDemoStep(user: string, sessionId: string, step: DemoStep): Promise<void> {
  const loaded = await loadDemoSession(user, sessionId);
  if (loaded.state.steps[step]?.status === 'running') return;
  await applyEvent(loaded.row, loaded.state, step, { type: 'run' });
}

export async function completeDemoStep(user: string, sessionId: string, step: DemoStep): Promise<void> {
  const loaded = await loadDemoSession(user, sessionId);
  if (loaded.state.steps[step]?.status !== 'running') return;
  await applyEvent(loaded.row, loaded.state, step, { type: 'complete' });
}

export async function failDemoStep(
  user: string,
  sessionId: string,
  step: DemoStep,
  code: string,
  message: string,
): Promise<void> {
  const loaded = await loadDemoSession(user, sessionId);
  if (loaded.state.steps[step]?.status !== 'running') return;
  await applyEvent(loaded.row, loaded.state, step, { type: 'fail', errorCode: code, errorMessage: message });
}

export async function recordDemoDiagnosisRun(user: string, sessionId: string, diagnosisRunId: string): Promise<void> {
  const loaded = await loadDemoSession(user, sessionId);
  if (loaded.state.steps.diagnose?.status !== 'running') return;
  await saveState(loaded.row, { ...loaded.state, diagnosisRunId });
}

export async function markDemoDiagnosis(user: string, sessionId: string, diagnosisRunId: string): Promise<DemoSessionView> {
  const loaded = await loadDemoSession(user, sessionId);
  const status = loaded.state.steps.diagnose?.status;
  if (status === 'awaiting_confirmation' || status === 'done') {
    return getDemoSessionView(user, sessionId);
  }
  const nextState: DemoState = { ...loaded.state, diagnosisRunId };
  await applyEvent(loaded.row, nextState, 'diagnose', { type: 'diagnosis', diagnosisRunId });
  return getDemoSessionView(user, sessionId);
}

export async function confirmDemoStep(
  user: string,
  sessionId: string,
  step: DemoStep,
  input: { skillVersion?: number } = {},
): Promise<DemoSessionView> {
  const loaded = await loadDemoSession(user, sessionId);
  let skillVersion = input.skillVersion;
  if (step === 'optimize') {
    skillVersion = (await ensureDemoSkill(user)).activeVersion;
  }
  await applyEvent(loaded.row, loaded.state, step, { type: 'confirm', skillVersion });
  return getDemoSessionView(user, sessionId);
}

export async function skipDemoStep(user: string, sessionId: string, step: DemoStep, reason?: string): Promise<DemoSessionView> {
  const loaded = await loadDemoSession(user, sessionId);
  await applyEvent(loaded.row, loaded.state, step, { type: 'skip', reason });
  return getDemoSessionView(user, sessionId);
}

function latestRun(runs: DemoRun[], step: DemoRunStep): DemoRun | null {
  const matches = runs.filter(run => run.step === step && run.status === 'succeeded');
  return matches.length ? matches[matches.length - 1] : null;
}

async function executionMetrics(user: string, run: DemoRun | null): Promise<ComparisonExecution | null> {
  if (!run) return null;
  let execution = null;
  if (run.executionId) {
    execution = await demoExecution({ executionId: run.executionId });
  }
  if (!execution && run.taskId) {
    const found = await resolveRunExecution(user, run.taskId);
    if (found) {
      await prisma.demoRun.update({ where: { id: run.id }, data: { executionId: found.id } });
      execution = found;
    }
  }
  if (!execution) return null;
  if ((execution as { id?: string }).id) {
    await markDemoExecution(user, (execution as { id?: string }).id).catch(() => {});
  }
  const bundle = await exportAgentDebugTraceBundle(execution.id);
  const subagentCount = bundle.executions.filter(node => node.execution.id !== bundle.rootExecutionId).length;
  return {
    tokens: execution.tokens === null || execution.tokens === undefined ? null : Number(execution.tokens),
    cost: typeof execution.cost === 'number' ? execution.cost : null,
    latency: typeof execution.latency === 'number' ? execution.latency : null,
    toolCallErrors: typeof execution.toolCallErrorCount === 'number' ? execution.toolCallErrorCount : null,
    subagentCount,
  };
}

async function runFindings(user: string, run: DemoRun | null) {
  if (!run?.executionId) return null;
  const diagnosis = await readDemoDiagnosis(user, run.executionId);
  if (!diagnosis) return null;
  const findings = publishedFindings(diagnosis.artifacts.output);
  return {
    total: findings.length,
    risk: findings.filter(({ f }) => f.impacts?.some(impact => impact.kind === 'risk')).length,
    cost: null,
  };
}

async function comparisonRun(user: string, run: DemoRun | null): Promise<ComparisonRun | null> {
  if (!run) return null;
  const [execution, findings] = await Promise.all([executionMetrics(user, run), runFindings(user, run)]);
  return {
    id: run.id,
    version: run.version,
    taskId: run.taskId || null,
    executionId: run.executionId || null,
    acceptance: parseAcceptance(run.acceptanceJson),
    execution,
    findings,
    ...(run.taskId && !run.executionId ? { missingReason: 'Trace 尚未入库' } : {}),
  };
}

export async function compareDemoSession(
  user: string,
  sessionId: string,
  input: { baselineRunId?: string | null; round1RunId?: string | null; round2RunId?: string | null } = {},
): Promise<DemoComparison> {
  const loaded = await loadDemoSession(user, sessionId);
  const byId = (id?: string | null) => (id ? loaded.runs.find(run => run.id === id && run.status === 'succeeded') || null : null);
  const baseline = byId(input.baselineRunId) || latestRun(loaded.runs, 'baseline');
  const v1 = byId(input.round1RunId) || latestRun(loaded.runs, 'round1');
  const v2 = byId(input.round2RunId) || latestRun(loaded.runs, 'round2');
  const [baselineRun, v1Run, v2Run] = await Promise.all([
    comparisonRun(user, baseline),
    comparisonRun(user, v1),
    comparisonRun(user, v2),
  ]);
  return buildComparison({ baseline: baselineRun, v1: v1Run, v2: v2Run });
}

function toSkillVersionView(row: SkillVersion, initialVersion: number | null): DemoSkillVersionView {
  const content = row.content || '';
  return {
    version: row.version,
    label: row.version === initialVersion ? `v${row.version} · 初始版本` : `v${row.version} · 优化版本`,
    content,
    files: [{ path: 'SKILL.md', content }],
    changeLog: row.changeLog || null,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt || null,
  };
}

export async function getDemoSkillComparison(user: string, sessionId: string): Promise<DemoSkillComparison> {
  const loaded = await loadDemoSession(user, sessionId);
  const state = loaded.state;
  const skill = await ensureDemoSkill(user);
  const initialVersion = state.initialSkillVersion ?? null;
  const currentVersion = skill.activeVersion ?? null;
  const wanted = [...new Set([initialVersion, currentVersion].filter(value => Number.isInteger(value) && (value as number) > 0))] as number[];
  const rows: SkillVersion[] = wanted.length
    ? await prisma.skillVersion.findMany({ where: { skillId: skill.skillId, version: { in: wanted } }, orderBy: { version: 'asc' } })
    : [];
  return {
    skillName: DEMO_SKILL_NAME,
    initialVersion,
    currentVersion,
    optimized: initialVersion !== null && currentVersion !== null && currentVersion > initialVersion,
    publishedVersion: state.optimizePublishedVersion ?? null,
    versions: rows.map(row => toSkillVersionView(row, initialVersion)),
  };
}

function parseSkillFiles(files: string | null, content: string | null): Record<string, string> {
  if (files) {
    try {
      const parsed = JSON.parse(files);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entries = Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
        if (entries.length) return Object.fromEntries(entries);
      }
    } catch {
      // 旧版本可能只有 content，解析失败时回退。
    }
  }
  return content ? { 'SKILL.md': content } : {};
}

// 持续优化的「Skill 工作台」按工作区会话展示优化记录；示例发布版本时补一条
// 已发布的优化记录，用户从示例跳转过去就能看到本次优化的前后内容。
async function ensureDemoOptimizationRecord(input: {
  user: string;
  skillId: string;
  baseVersion: number;
  publishedVersion: number;
  summary: string;
}): Promise<{ sessionId: string; recordId: string }> {
  const skillName = DEMO_SKILL_NAME;
  const [before, after] = await Promise.all([
    prisma.skillVersion.findUnique({ where: { skillId_version: { skillId: input.skillId, version: input.baseVersion } } }),
    prisma.skillVersion.findUnique({ where: { skillId_version: { skillId: input.skillId, version: input.publishedVersion } } }),
  ]);
  const baseFiles = parseSkillFiles(before?.files ?? null, before?.content ?? null);
  const candidateFiles = parseSkillFiles(after?.files ?? null, after?.content ?? null);

  let session = await prisma.skillWorkbenchSession.findFirst({
    where: { user: input.user, skillName, workVersion: input.baseVersion, source: 'management' },
    orderBy: { updatedAt: 'desc' },
  });
  if (!session) {
    session = await prisma.skillWorkbenchSession.create({
      data: {
        user: input.user,
        title: 'Coding 示例 · patchCodingAgent 优化',
        skillName,
        workVersion: input.baseVersion,
        source: 'management',
        activeView: 'optimization',
        stage: 'ready',
        filesJson: JSON.stringify(baseFiles),
      },
    });
  } else if (session.activeView !== 'optimization') {
    await prisma.skillWorkbenchSession.update({ where: { id: session.id }, data: { activeView: 'optimization' } });
  }

  const existing = await prisma.skillOptimizationRecord.findFirst({
    where: { user: input.user, skillName, baseVersion: input.baseVersion, publishedVersion: input.publishedVersion },
  });
  if (existing) return { sessionId: existing.sessionId, recordId: existing.id };

  const record = await prisma.skillOptimizationRecord.create({
    data: {
      sessionId: session.id,
      user: input.user,
      skillName,
      baseVersion: input.baseVersion,
      candidateVersionLabel: `v${input.publishedVersion} 优化版本`,
      candidateFilesJson: JSON.stringify(candidateFiles),
      candidateContentHash: computeSkillSnapshotHash(candidateFiles),
      summary: input.summary,
      diffJson: JSON.stringify([{
        path: 'SKILL.md',
        before: baseFiles['SKILL.md'] ?? '',
        after: candidateFiles['SKILL.md'] ?? '',
        changeType: 'modified',
      }]),
      sourceKind: 'user',
      status: 'published',
      publishedVersion: input.publishedVersion,
      publishedAt: new Date(),
      completedAt: new Date(),
    },
  });
  return { sessionId: record.sessionId, recordId: record.id };
}

// 优化 Skill 步骤不再要求用户去工作台手写：按诊断结论直接发布内置改进版本。
// 用户已经手动发布过新版本时保留用户版本，只把结果标记为已优化。
export async function publishDemoOptimization(
  user: string,
  sessionId: string,
): Promise<{ version: number; previousVersion: number; published: boolean; skillName: string }> {
  const loaded = await loadDemoSession(user, sessionId);
  const state = loaded.state;
  const stepStatus = state.steps.optimize?.status;
  if (stepStatus !== 'awaiting_confirmation' && stepStatus !== 'done') {
    throw demoError('DEMO_OPTIMIZE_NOT_READY', '请先完成诊断再优化 Skill', 409);
  }
  const skill = await ensureDemoSkill(user);
  const initialVersion = Math.max(1, state.initialSkillVersion ?? skill.activeVersion ?? 1);
  const latest = await prisma.skillVersion.findFirst({
    where: { skillId: skill.skillId },
    orderBy: { version: 'desc' },
  });
  const changeLog = 'Coding Agent 示例：按诊断建议自动发布的改进版本';

  const markPublished = async (version: number) => {
    const link = await ensureDemoOptimizationRecord({
      user,
      skillId: skill.skillId,
      baseVersion: initialVersion,
      publishedVersion: version,
      summary: changeLog,
    });
    const nextState: DemoState = {
      ...state,
      optimizePublishedVersion: version,
      skillWorkbenchSessionId: link.sessionId,
      optimizationRecordId: link.recordId,
    };
    await saveState(loaded.row, nextState);
    return link;
  };

  if (latest && latest.version > initialVersion) {
    // 新会话的初始版本会被重置为 v1；这里重新激活已有的优化版本，避免重复生成。
    if (skill.activeVersion !== latest.version) {
      await prisma.skill.update({ where: { id: skill.skillId }, data: { activeVersion: latest.version } });
    }
    const link = await markPublished(latest.version);
    return {
      version: latest.version,
      previousVersion: latest.version - 1,
      published: false,
      skillName: DEMO_SKILL_NAME,
      ...link,
    };
  }

  const result = await publishDemoSkillVersion(user, {
    content: readDemoSkillImprovedSource(),
    changeLog,
  });
  const link = await markPublished(result.version);
  return { ...result, published: true, skillName: DEMO_SKILL_NAME, ...link };
}

export async function getDemoSuggestions(user: string, sessionId: string) {
  const loaded = await loadDemoSession(user, sessionId);
  const round1 = latestRun(loaded.runs, 'round1');
  const diagnosis = round1?.executionId
    ? await readDemoDiagnosis(user, round1.executionId, loaded.state.diagnosisRunId)
    : null;
  if (!diagnosis) return { findings: [], reason: '诊断步骤尚未生成可用的诊断报告' };
  return { ...extractSuggestions(diagnosis.artifacts), diagnosisRunId: diagnosis.run.runId };
}
