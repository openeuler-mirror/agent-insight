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

import { demoExecution, demoTraceRequest, exportAgentDebugTraceBundle } from './trace';
import { prisma } from '@/lib/storage/prisma';
import { history, deleteHistoryRuns } from '@/lib/diagnosis/runs';
import { isActiveRun } from '@/lib/diagnosis/storage';
import { createInitialState } from './state-machine';
import { loadDemoSession, loadDemoSessionForTraceDeletion, demoError } from './service';

export const DEMO_DELETE_CONFIRMATION = 'DELETE DEMO TRACES';

export interface DemoResetResult {
  sessionId: string;
  deletedTraces: boolean;
  counts: Record<string, number>;
  notes: string[];
}

export async function resetDemoSession(
  user: string,
  sessionId: string,
  input: { deleteTraces?: boolean; confirm?: string | boolean } = {},
): Promise<DemoResetResult> {
  const deleteTraces = Boolean(input.deleteTraces);
  // 页面用确认弹窗表达用户意图，提交 confirm: true；旧客户端仍可用确认短语。
  const confirmed = input.confirm === true || String(input.confirm || '').trim() === DEMO_DELETE_CONFIRMATION;
  if (deleteTraces && !confirmed) {
    throw demoError('DEMO_DELETE_CONFIRM_REQUIRED', '删除示例 Trace 需要用户确认', 400);
  }
  const counts: Record<string, number> = {};
  const notes: string[] = [];
  const loaded = deleteTraces ? await loadDemoSessionForTraceDeletion(user, sessionId) : await loadDemoSession(user, sessionId);
  if (deleteTraces) {
    const taskIds = Array.from(new Set(loaded.runs.map(run => run.taskId).filter(Boolean) as string[]));
    const seedExecutionIds = Array.from(new Set(loaded.runs.map(run => run.executionId).filter(Boolean) as string[]));
    const roots = new Set(seedExecutionIds);
    for (const taskId of taskIds) {
      const execution = await demoExecution({ taskId });
      if (execution) roots.add(execution.id);
    }
    const plans = await Promise.all([...roots].map(async id => {
      const ids = new Set([id]);
      try {
        const bundle = await exportAgentDebugTraceBundle(id);
        for (const node of bundle.executions) ids.add(node.execution.id);
      } catch (error) {
        if ((error as { status?: number }).status !== 404) throw error;
      }
      const runs = [...ids].flatMap(executionId => history(user, executionId, true));
      if (runs.some(run => isActiveRun(run.status))) {
        throw demoError('DEMO_DIAGNOSIS_ACTIVE', '请先终止诊断后再删除示例 Trace', 409);
      }
      return { id, runIds: [...new Set(runs.map(run => run.runId))] };
    }));
    counts.diagnosisRuns = 0;
    counts.executions = 0;
    for (const { id, runIds } of plans) {
      try {
        const result = await demoTraceRequest('/v1/compat/observe/data', 'DELETE', { upload_id: id });
        counts.executions += Number(result.count) || 0;
      } catch (error) {
        if ((error as { status?: number }).status !== 404) throw error;
      }
      const deleted = deleteHistoryRuns(user, runIds);
      if (!deleted) throw demoError('DEMO_DIAGNOSIS_ACTIVE', '请先终止诊断后再删除示例 Trace', 409);
      counts.diagnosisRuns += deleted.deletedRunIds.length;
    }
    notes.push('评测 Case 等用户资产不受影响，仅解除与本次 Trace 的关联。');
  }

  await prisma.demoSession.update({
    where: { id: sessionId },
    data: {
      status: 'reset',
      currentStep: 'access',
      stateJson: JSON.stringify(createInitialState()),
    },
  });
  notes.push('示例 Run 历史与本地工作区保留；下次进入会创建新会话。');
  return { sessionId, deletedTraces: deleteTraces, counts, notes };
}
