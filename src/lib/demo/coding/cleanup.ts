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
import { listDemoTraceTree, readDemoCore } from './core';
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
    const references = [...new Set<string>(loaded.runs.flatMap(run => [run.taskId, run.executionId]).filter(Boolean))];
    const sources = await listDemoTraceTree(user, references);
    counts.executions = 0;
    for (const execution of sources.reverse()) {
      const result = await readDemoCore<{ count: number }>('observe/data', {}, 'DELETE', { upload_id: execution.id });
      counts.executions += result.count;
    }
    notes.push('Trace 由 Storage Core 删除，相关数据按平台清理流程处理。');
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
