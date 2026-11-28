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
import { findAgentDebugReport, parseReportPayload } from '@/lib/engine/agent-debug/report-store';
import {
  AGENT_DEBUG_STOPPED_MESSAGE,
  isAgentDebugJobActive,
  startAgentDebugDiagnosis,
} from '@/lib/engine/agent-debug/start';
import type { AgentDebugReportPayload } from '@/lib/engine/agent-debug/types';
import { completeDemoStep, failDemoStep, loadDemoSession, markDemoDiagnosis, demoError } from './service';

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
    const found = await prisma.execution.findMany({
      where: { user, taskId: run.taskId, isSubagent: false },
      orderBy: { timestamp: 'desc' },
      take: 1,
      select: { id: true },
    });
    executionId = found[0]?.id || null;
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
  const existing = await prisma.diagnosisRun.findFirst({
    where: { user, executionId, status: 'done' },
    orderBy: { createdAt: 'desc' },
    select: { id: true, reportJson: true },
  });
  if (existing) {
    await markDemoDiagnosis(user, sessionId, existing.id);
    return { mode: 'reused', executionId, diagnosisRunId: existing.id, findings: countFindings(existing.reportJson) };
  }
  if (!report.findings?.length) return completeWithoutFindings(user, sessionId, executionId);
  try {
    const frozen = await freezeTraceReport(user, executionId, report.generatedAt);
    await markDemoDiagnosis(user, sessionId, frozen.runId);
    const row = await prisma.diagnosisRun.findUnique({ where: { id: frozen.runId }, select: { reportJson: true } });
    return { mode: 'frozen', executionId, diagnosisRunId: frozen.runId, findings: countFindings(row?.reportJson) };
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
  const started = await startAgentDebugDiagnosis({ executionId, user });
  if (started.state === 'not-found') {
    throw demoError('DEMO_TRACE_NOT_FOUND', '未找到第 1 轮 Trace 对应的执行记录', 409);
  }
  if (started.state === 'running' || started.state === 'started') {
    return { mode: 'generating', executionId };
  }
  return freezeReport(user, sessionId, executionId, started.report);
}

// 诊断在后台生成，页面轮询这里：报告就绪即冻结，任务中断则把步骤标为失败。
export async function pollDemoDiagnosis(user: string, sessionId: string): Promise<DemoDiagnosisResult> {
  const loaded = await loadDemoSession(user, sessionId);
  if (loaded.state.steps.diagnose?.status !== 'running') {
    return { mode: 'idle', executionId: '' };
  }
  const { executionId } = await resolveRound1Execution(user, sessionId);
  const row = await findAgentDebugReport(executionId);
  const report = row?.status === 'done' ? parseReportPayload(row) : null;
  if (report?.generatedAt) {
    return freezeReport(user, sessionId, executionId, report);
  }
  if (row?.status === 'failed' || (row?.status === 'running' && !isAgentDebugJobActive(row))) {
    const message = row?.errorMessage || AGENT_DEBUG_STOPPED_MESSAGE;
    await failDemoStep(user, sessionId, 'diagnose', 'DEMO_DIAGNOSIS_FAILED', message);
    return { mode: 'failed', executionId, message };
  }
  return { mode: 'generating', executionId };
}

function countFindings(reportJson: string | null | undefined): number {
  if (!reportJson) return 0;
  try {
    const parsed = JSON.parse(reportJson);
    return Array.isArray(parsed?.findings) ? parsed.findings.length : 0;
  } catch {
    return 0;
  }
}
