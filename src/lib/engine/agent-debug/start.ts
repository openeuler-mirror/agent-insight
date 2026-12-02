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

import { withBackgroundOpencodeSlot } from '@/lib/engine/general-agent/concurrency-limiter';
import { recordUsageEvent } from '@/lib/usage-analytics/collector';

import {
  clearActiveAgentDebugBackgroundJob,
  hasActiveAgentDebugBackgroundJob,
  setActiveAgentDebugBackgroundJob,
} from './background-jobs';
import { resolveAgentDebugExecution } from './execution-resolver';
import { createDiagnosisProgress } from './progress-store';
import {
  findAgentDebugReport,
  markAgentDebugReportDone,
  markAgentDebugReportFailed,
  parseReportPayload,
  upsertRunningAgentDebugReport,
} from './report-store';
import { AGENT_DEBUG_GENERATOR, runAgentDebugDiagnosis } from './runner';
import { hashInteractions } from './trace-adapter';
import type { AgentDebugReportPayload, AgentDebugReportRow } from './types';

const STOPPED_MESSAGE = 'AgentDebug background task stopped before completion. Please retry.';

export type AgentDebugStartResult =
  | { state: 'not-found' }
  | { state: 'cached'; row: AgentDebugReportRow; report: AgentDebugReportPayload }
  | { state: 'running'; row: AgentDebugReportRow }
  | { state: 'started'; row: AgentDebugReportRow };

export function isAgentDebugJobActive(row: AgentDebugReportRow | null | undefined): boolean {
  return Boolean(row && hasActiveAgentDebugBackgroundJob('agent-debug', row.executionId, row.interactionsHash));
}

// 观测页与示例向导共用同一条启动路径：缓存命中、并发占位和后台执行必须一致。
export async function startAgentDebugDiagnosis(input: {
  executionId: string;
  user?: string;
  force?: boolean;
}): Promise<AgentDebugStartResult> {
  const resolved = await resolveAgentDebugExecution(input.executionId);
  if (!resolved) return { state: 'not-found' };

  const { execution, interactions } = resolved;
  const user = String(input.user || execution.user || '').trim();
  if (!user) throw new Error('user is required');
  const interactionsHash = hashInteractions(interactions);
  const existing = await findAgentDebugReport(execution.id);
  const existingPayload = parseReportPayload(existing);
  if (!input.force && existing?.status === 'done' && existing.generator === AGENT_DEBUG_GENERATOR && existing.interactionsHash === interactionsHash && existingPayload) {
    return { state: 'cached', row: existing, report: existingPayload };
  }
  if (existing?.status === 'running' && existing.generator === AGENT_DEBUG_GENERATOR && existing.interactionsHash === interactionsHash) {
    if (hasActiveAgentDebugBackgroundJob('agent-debug', execution.id, interactionsHash)) {
      return { state: 'running', row: existing };
    }
    await markAgentDebugReportFailed({
      executionId: execution.id,
      interactionsHash,
      errorMessage: STOPPED_MESSAGE,
    });
  }

  // Reserve before the database write becomes visible to concurrent status queries.
  setActiveAgentDebugBackgroundJob({
    kind: 'agent-debug',
    executionId: execution.id,
    interactionsHash,
    startedAt: Date.now(),
  });
  let runningRow: AgentDebugReportRow;
  try {
    runningRow = await upsertRunningAgentDebugReport({
      executionId: execution.id,
      user,
      interactionsHash,
      generator: AGENT_DEBUG_GENERATOR,
    });
  } catch (error) {
    clearActiveAgentDebugBackgroundJob('agent-debug', execution.id, interactionsHash);
    throw error;
  }

  const progress = createDiagnosisProgress({ user, executionId: execution.id, runId: runningRow.id });
  progress.emit({ key: 'accepted', kind: 'task', state: 'started', title: '诊断请求已接收', summary: '等待诊断执行资源；获得资源后开始处理。' });

  setActiveAgentDebugBackgroundJob({
    progress,
    kind: 'agent-debug',
    executionId: execution.id,
    interactionsHash,
    startedAt: Date.now(),
  });

  void withBackgroundOpencodeSlot(
    () => {
      progress.emit({ key: 'started', kind: 'task', state: 'started', title: '诊断已开始', summary: '执行资源已就绪，正在准备诊断资料。' });
      return runAgentDebugDiagnosis({ execution, interactions, user, progress });
    },
    { taskType: 'agent-debug', user, label: `agent-debug: ${execution.id}` },
  )
    .then(async report => {
      await markAgentDebugReportDone({ executionId: execution.id, interactionsHash, report });
      progress.emit({ key: 'done', kind: 'task', state: report.skippedReason ? 'skipped' : 'completed', title: report.skippedReason ? '诊断未运行' : '诊断报告已归档', summary: report.skippedReason || '最终报告已返回，以下结论以最终报告为准。' });
    })
    .catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      progress.emit({ key: 'failed', kind: 'task', state: 'failed', title: '诊断中断', summary: '已保留获得的阶段内容；这些内容不能替代最终报告。' });
      return markAgentDebugReportFailed({ executionId: execution.id, interactionsHash, errorMessage: message });
    })
    .finally(() => clearActiveAgentDebugBackgroundJob('agent-debug', execution.id, interactionsHash));

  recordUsageEvent({ user, featureKey: 'trace', eventKey: 'trace.agent.debug' });

  return { state: 'started', row: runningRow };
}

export { STOPPED_MESSAGE as AGENT_DEBUG_STOPPED_MESSAGE };
