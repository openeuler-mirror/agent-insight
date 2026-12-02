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

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildComparison } from '@/lib/demo/coding/comparison';
import { extractSuggestions } from '@/lib/demo/coding/suggestions';
import type { DemoAcceptance } from '@/lib/demo/coding/types';

function acceptance(passed: boolean, symptomIds: string[], regressions: string[] = []): DemoAcceptance {
  return {
    schemaVersion: 1,
    passed,
    assertions: [],
    passedCount: passed ? 4 : 0,
    failedCount: passed ? 0 : symptomIds.length,
    symptomIds,
    regressions,
  };
}

test('三方对比包含基线、v1、v2 三列且缺失显示为空值', () => {
  const comparison = buildComparison({ baseline: null, v1: null, v2: null });
  assert.equal(comparison.columns.length, 3);
  assert.equal(comparison.columns[0].acceptance.passed, null);
  assert.equal(comparison.columns[0].usage.tokens, null);
  assert.ok(comparison.invalidConsumptionRule.includes('无效消耗'));
});

test('未通过轮次计入无效消耗，通过轮次为 0', () => {
  const comparison = buildComparison({
    baseline: {
      id: 'run_b',
      version: 'none',
      taskId: null,
      executionId: null,
      acceptance: acceptance(false, ['B1', 'B2', 'B3', 'B4']),
    },
    v1: {
      id: 'run_v1',
      version: 'v1',
      taskId: 'ses_1',
      executionId: 'exec_1',
      acceptance: acceptance(false, ['B3', 'B4'], ['S0']),
      execution: { tokens: 1000, cost: 0.02, latency: 90000, toolCallErrors: 2, subagentCount: 0 },
      findings: { total: 3, risk: 1, cost: 1 },
    },
    v2: {
      id: 'run_v2',
      version: 'v2',
      taskId: 'ses_2',
      executionId: 'exec_2',
      acceptance: acceptance(true, []),
      execution: { tokens: 800, cost: 0.015, latency: 70000, toolCallErrors: 0, subagentCount: 1 },
    },
  });
  const [baseline, v1, v2] = comparison.columns;
  assert.equal(baseline.trace.rootCount, 0);
  assert.deepEqual(v1.acceptance.regressions, ['S0']);
  assert.equal(v1.usage.invalidTokens, 1000);
  assert.equal(v1.usage.invalidCost, 0.02);
  assert.equal(v2.usage.invalidTokens, 0);
  assert.equal(v2.usage.invalidCost, 0);
  assert.equal(v1.findings.total, 3);
  assert.equal(v2.trace.subagentCount, 1);
  assert.equal(v1.trace.rootCount, 1);
});

test('诊断建议优先风险类，忽略无建议条目', () => {
  const report = JSON.stringify({
    findings: [
      { id: 'f1', impact: 'quality_degrading', summary: '普通问题', evidence: 'e', correctionGuidance: 'g1' },
      { id: 'f2', impact: 'risk', summary: '风险', evidence: 'e', correctionGuidance: 'g2' },
      { id: 'f3', impact: 'recovered_cost', summary: '消耗', evidence: 'e', correctionGuidance: 'g3' },
      { id: 'f4', impact: 'risk', summary: '无建议', evidence: 'e', correctionGuidance: '   ' },
    ],
  });
  const result = extractSuggestions(report);
  assert.deepEqual(result.findings.map(item => item.id), ['f2', 'f3', 'f1']);
});

test('没有报告或没有建议时给出明确原因', () => {
  assert.ok(extractSuggestions(null).reason);
  const result = extractSuggestions(JSON.stringify({ findings: [] }));
  assert.equal(result.findings.length, 0);
  assert.ok(result.reason);
});
