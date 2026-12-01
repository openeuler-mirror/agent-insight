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
import { createInitialState } from './state-machine';
import { loadDemoSession, demoError } from './service';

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
  const loaded = await loadDemoSession(user, sessionId);
  const deleteTraces = Boolean(input.deleteTraces);
  // 页面用确认弹窗表达用户意图，提交 confirm: true；旧客户端仍可用确认短语。
  const confirmed = input.confirm === true || String(input.confirm || '').trim() === DEMO_DELETE_CONFIRMATION;
  if (deleteTraces && !confirmed) {
    throw demoError('DEMO_DELETE_CONFIRM_REQUIRED', '删除示例 Trace 需要用户确认', 400);
  }
  const counts: Record<string, number> = {};
  const notes: string[] = [];
  if (deleteTraces) {
    const taskIds = Array.from(new Set(loaded.runs.map(run => run.taskId).filter(Boolean) as string[]));
    const seedExecutionIds = Array.from(new Set(loaded.runs.map(run => run.executionId).filter(Boolean) as string[]));
    const roots = await prisma.execution.findMany({
      where: {
        user,
        OR: [
          ...(seedExecutionIds.length ? [{ id: { in: seedExecutionIds } }] : []),
          ...(taskIds.length ? [{ taskId: { in: taskIds }, isSubagent: false }] : []),
        ],
      },
      select: { id: true, taskId: true, rootExecutionId: true },
    });
    const rootIds = roots.map((row: any) => row.id);
    const children = rootIds.length
      ? await prisma.execution.findMany({
        where: { user, OR: [{ rootExecutionId: { in: rootIds } }, { parentExecutionId: { in: rootIds } }] },
        select: { id: true },
      })
      : [];
    const executionIds = Array.from(new Set([...rootIds, ...children.map((row: any) => row.id)]));
    const allTaskIds = Array.from(new Set([
      ...taskIds,
      ...roots.map((row: any) => row.taskId).filter(Boolean) as string[],
    ]));

    if (executionIds.length) {
      const [diagnosis, reports, analyses, traceEvaluations, executionTags, executionSkills, evaluations] = await Promise.all([
        prisma.diagnosisRun.deleteMany({ where: { user, executionId: { in: executionIds } } }),
        prisma.agentDebugReport.deleteMany({ where: { executionId: { in: executionIds } } }),
        prisma.agentDebugSkillsAnalysis.deleteMany({ where: { executionId: { in: executionIds } } }),
        prisma.traceEvaluation.deleteMany({ where: { executionId: { in: executionIds } } }),
        prisma.executionTag.deleteMany({ where: { executionId: { in: executionIds } } }),
        prisma.executionSkill.deleteMany({ where: { executionId: { in: executionIds } } }),
        prisma.evaluation.deleteMany({ where: { executionId: { in: executionIds } } }),
      ]);
      counts.diagnosisRuns = diagnosis.count;
      counts.agentDebugReports = reports.count;
      counts.agentDebugSkillsAnalyses = analyses.count;
      counts.traceEvaluations = traceEvaluations.count;
      counts.executionTags = executionTags.count;
      counts.executionSkills = executionSkills.count;
      counts.evaluations = evaluations.count;
    }
    if (allTaskIds.length) {
      const sessions = await prisma.session.deleteMany({ where: { taskId: { in: allTaskIds } } });
      counts.sessions = sessions.count;
    }
    if (executionIds.length) {
      const executions = await prisma.execution.deleteMany({ where: { id: { in: executionIds } } });
      counts.executions = executions.count;
    }
    notes.push('TraceThread 没有现有清理路径，本次保留。');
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
