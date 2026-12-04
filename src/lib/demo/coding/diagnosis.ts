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

import { prisma } from '@/lib/storage/prisma';
import { DiagnosisError } from '@/lib/diagnosis/contracts';
import { freezeTraceReport } from '@/lib/diagnosis/service';
import { handleCoreReport } from '@/lib/storage-core/report-handlers';
import { requireCoreControlContext } from '@/lib/storage-core/control-context';
import { readCoreDiagnosis } from '@/lib/storage-core/diagnosis-consumer';
import { demoCoreRequest, findDemoDiagnosis, readDemoCore, withDemoDiagnosis } from './core';
import type { AgentDebugReportPayload } from '@/lib/engine/agent-debug/types';
import { completeDemoStep, failDemoStep, loadDemoSession, markDemoDiagnosis, demoError, resolveRunExecution } from './service';

export type DemoDiagnosisMode = 'frozen' | 'reused' | 'generating' | 'failed' | 'empty' | 'idle';

const NO_ACTIONABLE_MESSAGE = '诊断已完成，但本次 Trace 没有可用于优化 Skill 的发现；示例会继续下一步。';

export interface DemoDiagnosisResult {
  mode: DemoDiagnosisMode;
  executionId: string;
  diagnosisRunId?: string;
  findings?: number;
  message?: string;
}

async function resolveRound1Execution(user: string, sessionId: string) {
  const loaded = await loadDemoSession(user, sessionId);
  const runs = loaded.runs.filter(run => run.step === 'round1' && run.status === 'succeeded');
  const run = runs[runs.length - 1];
  if (!run) throw demoError('DEMO_ROUND1_MISSING', '请先完成第 1 轮修复', 409);
  let executionId = run.executionId;
  if (!executionId && run.taskId) {
    executionId = (await resolveRunExecution(user, run.taskId))?.id || null;
    if (executionId) {
      await prisma.demoRun.update({ where: { id: run.id }, data: { executionId } });
    }
  }
  if (!executionId) throw demoError('DEMO_TRACE_PENDING', 'Trace 尚未入库，请稍后刷新', 409);
  return { run, executionId };
}

async function completeWithoutFindings(user: string, sessionId: string, executionId: string): Promise<DemoDiagnosisResult> {
  await completeDemoStep(user, sessionId, 'diagnose');
  return { mode: 'empty', executionId, message: NO_ACTIONABLE_MESSAGE };
}

async function freezeReport(
  user: string,
  sessionId: string,
  executionId: string,
  report: AgentDebugReportPayload,
): Promise<DemoDiagnosisResult> {
  if (!report.generatedAt) throw demoError('DEMO_DIAGNOSIS_INVALID', '诊断报告缺少生成时间', 409);
  const existing = await findDemoDiagnosis(executionId, true);
  if (existing) {
    await markDemoDiagnosis(user, sessionId, existing.id);
    return { mode: 'reused', executionId, diagnosisRunId: existing.id, findings: existing.report?.findings?.length ?? 0 };
  }
  if (!report.findings?.length) return completeWithoutFindings(user, sessionId, executionId);
  try {
    const diagnosis = await withDemoDiagnosis(async () => {
      const frozen = await freezeTraceReport(user, executionId, report.generatedAt);
      return readCoreDiagnosis(frozen.runId);
    });
    await markDemoDiagnosis(user, sessionId, diagnosis.id);
    return { mode: 'frozen', executionId, diagnosisRunId: diagnosis.id, findings: diagnosis.report?.findings?.length ?? 0 };
  } catch (error) {
    // 报告可读但缺少可绑定的 Skill 调用时，诊断本身仍算完成，示例继续走到优化步骤。
    if (error instanceof DiagnosisError && error.message.includes('没有可用于优化')) {
      return completeWithoutFindings(user, sessionId, executionId);
    }
    throw error;
  }
}

// 点击「开始诊断」即触发平台智能诊断；已有报告直接复用，没有报告则马上启动后台生成。
export async function startDemoDiagnosis(user: string, sessionId: string): Promise<DemoDiagnosisResult> {
  const { executionId } = await resolveRound1Execution(user, sessionId);
  const response = await handleCoreReport(demoCoreRequest('POST'), executionId, 'agent-debug', requireCoreControlContext().options);
  const result = await response.json();
  if (response.status === 202 || (response.status === 409 && result.status === 'running')) {
    return { mode: 'generating', executionId };
  }
  if (!response.ok) throw demoError('DEMO_DIAGNOSIS_FAILED', result.error || '示例诊断启动失败', response.status);
  if (result.report?.generatedAt) return freezeReport(user, sessionId, executionId, result.report);
  return completeWithoutFindings(user, sessionId, executionId);
}

// 诊断在后台生成，页面轮询这里：报告就绪即冻结，任务中断则把步骤标为失败。
export async function pollDemoDiagnosis(user: string, sessionId: string): Promise<DemoDiagnosisResult> {
  const loaded = await loadDemoSession(user, sessionId);
  if (loaded.state.steps.diagnose?.status !== 'running') {
    return { mode: 'idle', executionId: '' };
  }
  const { executionId } = await resolveRound1Execution(user, sessionId);
  const { row, payload } = await readDemoCore<{
    row: { status: string; errorMessage?: string } | null;
    payload: AgentDebugReportPayload | null;
  }>('observe/reports/agent-debug', { executionId });
  if (row?.status === 'done' && payload?.generatedAt) return freezeReport(user, sessionId, executionId, payload);
  if (row?.status === 'skipped') return completeWithoutFindings(user, sessionId, executionId);
  if (row?.status === 'failed') {
    const message = row.errorMessage || '示例诊断中断，请重试';
    await failDemoStep(user, sessionId, 'diagnose', 'DEMO_DIAGNOSIS_FAILED', message);
    return { mode: 'failed', executionId, message };
  }
  return { mode: 'generating', executionId };
}
