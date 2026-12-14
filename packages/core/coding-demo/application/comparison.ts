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

import type { DemoAcceptance, DemoComparison, DemoComparisonColumn } from '../interfaces/types';

export const INVALID_CONSUMPTION_RULE = '验收未通过的修复轮次，其 token 与成本全额计入无效消耗；通过的轮次不计。';

export interface ComparisonExecution {
  tokens: number | null;
  cost: number | null;
  latency: number | null;
  toolCallErrors: number | null;
  subagentCount: number;
}

export interface ComparisonRun {
  id: string;
  version: string;
  taskId: string | null;
  executionId: string | null;
  acceptance: DemoAcceptance | null;
  execution?: ComparisonExecution | null;
  findings?: { total: number; risk: number; cost: number | null } | null;
  missingReason?: string;
}

export interface ComparisonInput {
  baseline: ComparisonRun | null;
  v1: ComparisonRun | null;
  v2: ComparisonRun | null;
}

function column(key: 'baseline' | 'v1' | 'v2', label: string, run: ComparisonRun | null, emptyVersion: string): DemoComparisonColumn {
  if (!run) {
    return {
      key,
      label,
      runId: null,
      version: emptyVersion,
      acceptance: { passed: null, failedCount: null, symptomIds: [], regressions: [] },
      findings: { total: null, risk: null, cost: null, reason: '尚未运行' },
      usage: { tokens: null, cost: null, latencyMs: null, toolCallErrors: null, invalidTokens: null, invalidCost: null },
      trace: { executionId: null, rootCount: 0, subagentCount: 0 },
      note: '尚未运行',
    };
  }
  const acceptance = run.acceptance;
  const failed = acceptance ? acceptance.failedCount : null;
  const passed = acceptance ? acceptance.passed : null;
  const execution = run.execution || null;
  const invalid = failed !== null && failed > 0;
  return {
    key,
    label,
    runId: run.id,
    version: run.version,
    acceptance: {
      passed,
      failedCount: failed,
      symptomIds: acceptance?.symptomIds || [],
      regressions: acceptance?.regressions || [],
    },
    findings: run.findings
      ? { total: run.findings.total, risk: run.findings.risk, cost: run.findings.cost }
      : { total: null, risk: null, cost: null, reason: '本次未诊断' },
    usage: {
      tokens: execution?.tokens ?? null,
      cost: execution?.cost ?? null,
      latencyMs: execution?.latency ?? null,
      toolCallErrors: execution?.toolCallErrors ?? null,
      invalidTokens: invalid ? execution?.tokens ?? null : execution ? 0 : null,
      invalidCost: invalid ? execution?.cost ?? null : execution ? 0 : null,
    },
    trace: {
      executionId: run.executionId,
      rootCount: run.executionId ? 1 : 0,
      subagentCount: execution?.subagentCount ?? 0,
    },
    ...(run.missingReason ? { note: run.missingReason } : {}),
  };
}

export function buildComparison(input: ComparisonInput): DemoComparison {
  return {
    columns: [
      column('baseline', '初始', input.baseline, 'none'),
      column('v1', 'v1 修复后', input.v1, 'v1'),
      column('v2', 'v2 修复后', input.v2, 'v2'),
    ],
    invalidConsumptionRule: INVALID_CONSUMPTION_RULE,
  };
}
