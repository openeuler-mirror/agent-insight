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

import { createHash } from 'node:crypto';
import { prisma } from '@/lib/storage/prisma';
import { checkAccess, getRun, history, resolveTraceTask, startRun, uuid } from '@/lib/diagnosis/runs';
import { reusableTraceRunId } from '@/lib/diagnosis/presentation';
import { extractSuggestions, readDemoDiagnosis } from './suggestions';
import { completeDemoStep, failDemoStep, loadDemoSession, markDemoDiagnosis, recordDemoDiagnosisRun, demoError } from './service';

export type DemoDiagnosisMode = 'frozen' | 'reused' | 'generating' | 'failed' | 'empty' | 'idle';
export interface DemoDiagnosisResult {
  mode: DemoDiagnosisMode;
  executionId: string;
  diagnosisRunId?: string;
  findings?: number;
  message?: string;
}

async function resolveRound1Execution(user: string, sessionId: string) {
  const loaded = await loadDemoSession(user, sessionId);
  const run = loaded.runs.findLast(run => run.step === 'round1' && run.status === 'succeeded');
  if (!run) throw demoError('DEMO_ROUND1_MISSING', '请先完成第 1 轮修复', 409);
  let executionId = run.executionId;
  if (!executionId && run.taskId) {
    executionId = await resolveTraceTask(run.taskId);
    await prisma.demoRun.update({ where: { id: run.id }, data: { executionId } });
  }
  if (!executionId) throw demoError('DEMO_TRACE_PENDING', 'Trace 尚未入库，请稍后刷新', 409);
  return { loaded, executionId };
}

async function resultOf(user: string, sessionId: string, executionId: string, runId: string, reused = false): Promise<DemoDiagnosisResult> {
  const run = getRun(user, runId);
  if (run.executionId !== executionId || run.evaluation || run.anchors.length) {
    throw demoError('DEMO_DIAGNOSIS_INVALID', '诊断与本次示例执行不匹配', 409);
  }
  await checkAccess([executionId, run.rootId]);
  if (run.status === 'failed' || run.status === 'stopped') {
    const message = run.error || '本次诊断已终止，请重新发起诊断。';
    await failDemoStep(user, sessionId, 'diagnose', 'DEMO_DIAGNOSIS_FAILED', message);
    return { mode: 'failed', executionId, diagnosisRunId: runId, message };
  }
  if (run.status !== 'done') return { mode: 'generating', executionId, diagnosisRunId: runId };
  const report = await readDemoDiagnosis(user, executionId, runId);
  if (!report) throw demoError('DEMO_DIAGNOSIS_INVALID', '诊断报告不可读', 409);
  const findings = extractSuggestions(report.artifacts).findings.length;
  if (!findings) {
    await completeDemoStep(user, sessionId, 'diagnose');
    return { mode: 'empty', executionId, diagnosisRunId: runId, findings: 0,
      message: '诊断已完成，但本次 Trace 没有可用于优化 Skill 的发现；示例会继续下一步。' };
  }
  await markDemoDiagnosis(user, sessionId, runId);
  return { mode: reused ? 'reused' : 'frozen', executionId, diagnosisRunId: runId, findings };
}

export async function startDemoDiagnosis(user: string, sessionId: string): Promise<DemoDiagnosisResult> {
  const { loaded, executionId } = await resolveRound1Execution(user, sessionId);
  const reusable = reusableTraceRunId(history(user, executionId));
  // Concurrent requests for the same Demo attempt must address the same run.
  const hash = createHash('sha256').update(JSON.stringify([user, sessionId, executionId, loaded.state.steps.diagnose?.startedAt])).digest('hex');
  const id = reusable ?? `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  await startRun(user, executionId, [], id);
  await recordDemoDiagnosisRun(user, sessionId, id);
  return resultOf(user, sessionId, executionId, id, Boolean(reusable));
}

export async function pollDemoDiagnosis(user: string, sessionId: string): Promise<DemoDiagnosisResult> {
  const { loaded, executionId } = await resolveRound1Execution(user, sessionId);
  if (loaded.state.steps.diagnose?.status !== 'running') return { mode: 'idle', executionId };
  const id = loaded.state.diagnosisRunId;
  if (!id || !uuid.test(id)) {
    const message = '诊断任务不存在，请重新发起诊断。';
    await failDemoStep(user, sessionId, 'diagnose', 'DEMO_DIAGNOSIS_MISSING', message);
    return { mode: 'failed', executionId, message };
  }
  return resultOf(user, sessionId, executionId, id);
}
