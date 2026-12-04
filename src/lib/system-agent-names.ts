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

export const AGENT_DEBUG_AGENT_NAME = 'agent-debug';
export const AGENT_DEBUG_PREVIOUS_NAMES = ['fault-diagnosis-agent'] as const;

/**
 * 系统/内置 Agent 名称清单（纯数据,不依赖 Prisma,前后端都能 import）。
 *
 * 跟 src/lib/system-agents.ts 的 SYSTEM_AGENTS 数组**手工同步**:
 * 新加内置 agent 时同时更新这里(server side + client side 都要看见)。
 *
 * 用途:
 *   - 前端用例分析 trace 列表过滤掉这些 agent 的执行记录(它们是我们系统内部跑的,
 *     不是真实用户任务,展示给用户看会误导)
 *   - 任何其他需要区分"用户 trace vs 系统 trace"的场景
 */
export const SYSTEM_AGENT_NAMES: readonly string[] = [
  // 平台辅助功能 agent: 不是在"用 skill"业务,是在"维护 skill 元数据"。
  // 它们的 trace 出现在 case analysis 列表里会误导用户判断 skill 真实使用情况。
  'skill-generator-agent', // skill 生成对话(产 skill, 不消费 skill)
  AGENT_DEBUG_AGENT_NAME, // 故障诊断对话(专用场景, 不是用户任务)
  ...AGENT_DEBUG_PREVIOUS_NAMES,
  'skill-optimizer-chat',  // skill 优化对话(改 skill, 不消费)

  // 评测器 agent: 它们的工作是评估别的 trace, 自己产的 trace 不是"对 skill 的真实调用"。
  'ras-judge', // RAS 运行时语义判定，原始证据保留在系统轨迹。
  'trace-quality-evaluator',  // 轨迹质量评估
  'task-completion-evaluator', // 任务完成度评估
  'skill-trigger-analyzer',    // 触发分析评测 ← 用户特别提到的"做触发分析时跑的用例"
  'skill-suggestion-advisor',  // Skill 改进建议（轨迹评测的建议流，读 trace 给 SKILL.md 建议，非真实用户任务）

  // 灰度测评 (A/B) 的 agent: A/B 数据量大(N rounds × M cases),让它在 case analysis
  // 列表也冒出来会冲淡真实 user trace。用户在专门的 A/B 测评页看这些数据,这里隔离。
  'grayscale-skill-agent',
  'grayscale-baseline-agent',

  // 注意: 'skill-debug-executor' **不**在这里 —— 它是 case analysis 的"从数据集"
  // 模式 + skill debug 页面共用的"真实跑 skill"执行器,产的 trace 是对 skill+version
  // 的真实执行结果, 应该出现在 case analysis 列表里, 用户能直接拿来分析。
];

/** Set 形式,前端 has() 查重用. */
export const SYSTEM_AGENT_NAME_SET = new Set<string>(SYSTEM_AGENT_NAMES);

/** trace 是不是系统内部任务产生的(非真实用户任务). */
export function isInternalSystemAgentTrace(agentName: string | null | undefined): boolean {
  if (!agentName) return false;
  return SYSTEM_AGENT_NAME_SET.has(agentName.trim());
}

/**
 * "用例分析-从 Trace" 模式应该隐藏哪些 agent 的 trace?
 *
 * 隐藏: 平台辅助 + 各评测器(它们跟"用例分析"语义无关) + A/B 灰度执行器。
 *
 * 关于 A/B 灰度(grayscale-*-agent): 这些 trace 只属于 A/B 测试, 不该出现在用例分析里 ——
 * 否则"只跑了 A/B"的用户会发现用例分析的 trace 列表 / ②评测执行 里冒出一堆 A/B 的 trace,
 * 评测它们还会产生**不带 A/B 标记的"泄漏"评测记录**(混进用例分析历史)。A/B 的 trace / 评测
 * 一律只在 A/B 页看。(历史上曾保留它们做"复用 A/B trace"功能, 但实测造成困惑, 已去掉。)
 */
const HIDDEN_FROM_CASE_ANALYSIS = new Set<string>([
  'skill-generator-agent',
  AGENT_DEBUG_AGENT_NAME,
  ...AGENT_DEBUG_PREVIOUS_NAMES,
  'skill-optimizer-chat',
  'ras-judge',
  'trace-quality-evaluator',
  'task-completion-evaluator',
  'skill-trigger-analyzer',
  'skill-suggestion-advisor',
  // A/B 灰度执行器: 见上面注释, 不在用例分析里展示, 杜绝 A/B trace 漏进用例分析。
  'grayscale-skill-agent',
  'grayscale-baseline-agent',
]);

export function shouldHideFromCaseAnalysis(agentName: string | null | undefined): boolean {
  if (!agentName) return false;
  return HIDDEN_FROM_CASE_ANALYSIS.has(agentName.trim());
}

/**
 * 根据 trace agentName 推 trace 来源标签 (给用例分析"从 Trace"行徽章用)。
 *   - 'ab': A/B 灰度对照 (grayscale-skill-agent / grayscale-baseline-agent)
 *   - 'batch': 用例分析"从数据集"的执行器 (skill-debug-executor / batch-eval-agent)
 *   - 'real': 用户真实调用 (其他所有非系统 agent)
 *   - 'system': 平台辅助 / 评测器 (HIDDEN_FROM_CASE_ANALYSIS 命中, 实际不会展示, 兜底)
 */
export type TraceSource = 'ab' | 'batch' | 'real' | 'system';
export function classifyTraceSource(agentName: string | null | undefined): TraceSource {
  if (!agentName) return 'real';
  const a = agentName.trim();
  if (a === 'grayscale-skill-agent' || a === 'grayscale-baseline-agent') return 'ab';
  if (a === 'skill-debug-executor' || a === 'batch-eval-agent') return 'batch';
  if (HIDDEN_FROM_CASE_ANALYSIS.has(a)) return 'system';
  return 'real';
}
