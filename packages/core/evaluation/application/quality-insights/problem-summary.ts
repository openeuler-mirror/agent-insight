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

import type { QualityErrorNode, QualityProblem } from '../../interfaces/quality-insight-service';
import { MAX_PROBLEM_ITEMS } from './config';
import type { TraceLite } from './types';

type Failure = NonNullable<TraceLite['failures']>[number];
type GroupMetadata = Pick<QualityProblem, 'key' | 'desc' | 'source' | 'attribution' | 'node' | 'object'>;
type Group = GroupMetadata & { frequency: number; executionIds: Set<string> };
const severityWeight = { high: 3, medium: 2, low: 1 };

const errorCodes: readonly [RegExp, string][] = [
  [/timeout|超时|timed?\s*out/i, '工具超时'],
  [/ENOENT|not found|不存在/i, '对象不存在'],
  [/JSON|parse|解析失败|unexpected token/i, '输出解析失败'],
  [/invalid|校验|validation|参数|argument/i, '参数校验失败'],
  [/permission|denied|unauthorized|越权|未授权/i, '权限/越权'],
  [/loop|死循环|max.?steps|步数超限/i, '死循环/步数超限'],
  [/rate.?limit|限流|429/i, '限流'],
  [/\b5\d{2}\b|server error|internal error/i, '服务端错误'],
];

function classifyError(failure: Failure): GroupMetadata {
  const details = [failure.failure_type, failure.description?.slice(0, 512)].filter(Boolean).join(' ');
  const code = errorCodes.find(([pattern]) => pattern.test(details))?.[1] ?? (failure.failure_type?.trim().slice(0, 80) || '未分类错误');
  const { node = 'other', object } = failure;
  const attribution = /(timeout|超时|connection|ECONN|网络|network|503|502|unavailable|infra|限流|rate.?limit)/i.test(details) ? '工具&infra' :
    /(not found|不存在|路径|path|ENOENT|404|invalid input|输入|权限不足|permission|file)/i.test(details) ? '外部输入' :
      /(parse|解析|json|格式|hallucinat|幻觉|输出|format|schema|model)/i.test(details) ? '模型能力' : 'agent逻辑';
  return { key: 'TRACE_ERROR:' + JSON.stringify([node, code, object ?? '']), desc: object ? code + ' · ' + object : code,
    source: '错误', attribution, node, object };
}

export function summarizeQualityProblems(inputs: readonly { trace: TraceLite; resultScore?: number | null }[]) {
  const groups = new Map<string, Group>();
  const nodes = new Map<QualityErrorNode, number>();
  let errorTraceCount = 0;
  let errorEvents = 0;

  function add(problem: GroupMetadata, executionId: string) {
    const group = groups.get(problem.key) ?? { ...problem, frequency: 0, executionIds: new Set<string>() };
    group.frequency++;
    group.executionIds.add(executionId);
    groups.set(problem.key, group);
  }

  for (const { trace, resultScore } of inputs) {
    const failures = trace.failures ?? [];
    if (failures.length) errorTraceCount++;
    errorEvents += failures.length;
    for (const failure of failures) {
      const node = failure.node ?? 'other';
      nodes.set(node, (nodes.get(node) ?? 0) + 1);
      add(classifyError(failure), trace.executionId);
    }
    if (typeof resultScore === 'number' && resultScore < 0.6) {
      add({ key: 'LOW_RESULT_EVALUATION', desc: '任务完成度低于 60%', source: '评测', attribution: '结果评测' }, trace.executionId);
    }
    if (trace.trajectory && trace.trajectory.score < 0.6) {
      add({ key: 'LOW_TRAJECTORY_EVALUATION', desc: '轨迹评分低于 60%', source: '评测', attribution: '轨迹评测' }, trace.executionId);
    }
  }

  const ranked = [...groups.values()].map(({ executionIds, ...group }) => {
    const severity: QualityProblem['severity'] = group.source === '评测' ? 'medium' : group.frequency >= 8 ? 'high' : group.frequency >= 3 ? 'medium' : 'low';
    return { ...group, severity, impact: group.frequency * severityWeight[severity], affectedDimensions: ['process'] as const,
      relatedTraceCount: executionIds.size, exampleExecutionId: executionIds.values().next().value };
  }).sort((a, b) => b.impact - a.impact || b.frequency - a.frequency || a.key.localeCompare(b.key));

  const totalFrequency = ranked.reduce((sum, row) => sum + row.frequency, 0);
  const error = ranked.filter(row => row.source === '错误').length;
  const problemCounts = { total: ranked.length, error, eval: ranked.length - error, errorEvents };
  let cumulative = 0;
  const problems = ranked.slice(0, MAX_PROBLEM_ITEMS).map(row => {
    cumulative += row.frequency;
    return { ...row, cumulativePct: Math.round(cumulative * 100 / totalFrequency) };
  });
  const errorNodeDistribution = [...nodes.entries()].map(([node, count]) => ({ node, count, pct: Math.round(count * 100 / errorEvents) }))
    .sort((a, b) => b.count - a.count || a.node.localeCompare(b.node));
  return { problems, problemCounts, errorNodeDistribution, errorTraceCount };
}
