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

test('故障诊断建议仅采纳有根因证据的 Skill 修复，按严重程度排序', () => {
  const finding = (name: string, level: string, mode = 'plan.test', dimension = 'skill', root = true) => ({
    name, fm_type: mode, level, confidence: '高', silent: false, lifecycle: 'active' as const,
    development: { manifestation: { step_index: 0, event_id: 'e0', note: '表现' },
      root_cause: root ? { step_index: 0, event_id: 'e0', note: '根因' } : null },
    evidence: [{ event_id: 'e0', quote: '原始证据' }],
    fix: { actions: [{ dimension, action: '修改 Skill' }], verification: '复测' },
  });
  const artifacts = { trajectory: { goal: '任务', events: [{ step_index: 0, event_id: 'e0' }] }, output: [{ step_index: 0, fm_list: [
    finding('低风险', '低'), finding('高风险', '高'), finding('工具故障', '高', 'tool.test'),
    finding('无证据', '高', 'plan.missing', 'skill', false), finding('非 Skill 修复', '高', 'plan.other', 'runtime'),
  ] }] };
  assert.deepEqual(extractSuggestions(artifacts as any).findings.map(item => item.summary), ['高风险', '低风险']);
});
test('没有诊断报告或没有建议时给出明确原因', () => {
  assert.ok(extractSuggestions(null).reason);
  assert.ok(extractSuggestions({ output: [] }).reason);
});
