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
import { freezeTraceReport } from '@/lib/diagnosis/service';
import { parseReportPayload } from '@/lib/engine/agent-debug/report-store';
import { loadDemoSession, markDemoDiagnosis, demoError } from './service';

export interface DemoDiagnosisResult {
  mode: 'frozen' | 'manual' | 'reused';
  diagnosisRunId?: string;
  executionId: string;
  href?: string;
  findings?: number;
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

export async function runDemoDiagnosis(
  user: string,
  sessionId: string,
  input: { reuse?: boolean } = {},
): Promise<DemoDiagnosisResult> {
  const { executionId } = await resolveRound1Execution(user, sessionId);
  const reportRow = await prisma.agentDebugReport.findUnique({ where: { executionId } });
  const report = reportRow && reportRow.status === 'done' ? parseReportPayload(reportRow as any) : null;
  if (!report?.generatedAt) {
    return {
      mode: 'manual',
      executionId,
      href: `/fault?taskId=${encodeURIComponent(executionId)}`,
    };
  }

  const existing = await prisma.diagnosisRun.findFirst({
    where: { user, executionId, status: 'done' },
    orderBy: { createdAt: 'desc' },
    select: { id: true, reportJson: true },
  });
  if (existing && (input.reuse ?? true)) {
    await markDemoDiagnosis(user, sessionId, existing.id);
    return { mode: 'reused', executionId, diagnosisRunId: existing.id, findings: countFindings(existing.reportJson) };
  }

  try {
    const frozen = await freezeTraceReport(user, executionId, report.generatedAt);
    await markDemoDiagnosis(user, sessionId, frozen.runId);
    const row = await prisma.diagnosisRun.findUnique({ where: { id: frozen.runId }, select: { reportJson: true } });
    return { mode: 'frozen', executionId, diagnosisRunId: frozen.runId, findings: countFindings(row?.reportJson) };
  } catch (error) {
    const value = error as { code?: string; message?: string; status?: number };
    throw demoError(value.code || 'DEMO_DIAGNOSIS_FAILED', value.message || '诊断报告冻结失败', value.status || 409);
  }
}

export async function demoDiagnosisHref(user: string, sessionId: string): Promise<{ executionId: string; href: string; ready: boolean }> {
  const { executionId } = await resolveRound1Execution(user, sessionId);
  const row = await prisma.agentDebugReport.findUnique({ where: { executionId }, select: { status: true } });
  return { executionId, href: `/fault?taskId=${encodeURIComponent(executionId)}`, ready: row?.status === 'done' };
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
