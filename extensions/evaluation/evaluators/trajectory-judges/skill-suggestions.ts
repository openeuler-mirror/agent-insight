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

import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { KeyActionTraceAnalysisResult, TrajectoryDimensionScores } from './trajectory-quality-output';
import { parseLooseJson } from '../result-judges/task-completion-json';
import { redactAgentTrajectoryPromptValue } from './agent-trajectory-facts';
import type { PresetJudge } from '../judge';
import type { FaithfulPresetContext } from './context';
export const SKILL_SUGGESTION_CATEGORIES = [
  '指令缺失',
  '指令模糊',
  '缺少护栏',
  '过度约束',
  '顺序不当',
  '缺少示例',
  '其他',
] as const;
export type SkillSuggestionCategory = (typeof SKILL_SUGGESTION_CATEGORIES)[number];

const SUGGESTION_AGENT_NAME = 'skill-suggestion-advisor';

/** 建议 agent 的产物——一条 skill 归因 ↔ 一条改进建议（+ trace 证据）。 */
export interface SkillSuggestion {
  /** 问题分类 → SkillIssue.category */
  category: SkillSuggestionCategory;
  /** high | medium | low → SkillIssue.severity */
  severity: 'high' | 'medium' | 'low';
  /** 归因：skill 哪里不足（一句话结论）→ SkillIssue.summary */
  summary: string;
  /** trace 凭据：用「trace 中……」自然语言描述现象，≤200字、无节点编号 → SkillIssue.evidence */
  evidence: string;
  /** 改进建议：改 SKILL.md 哪里、补/改什么 → SkillIssue.suggestedFix */
  improvementSuggestion: string;
}

/**
 * 门控（改进二）：只对「有信号」的 case 跑贵的建议 agent。
 *  - 失败 case
 *  - 有关键动作 partial / missing（覆盖不全）
 *  - completeness 偏低
 * 全覆盖且通过 → 跳过，省掉这次深读。
 */
const COMPLETENESS_GATE = 0.999;

export function shouldRunSuggestionAgent(args: {
  keyActionResults?: KeyActionTraceAnalysisResult[] | null;
  completeness?: TrajectoryDimensionScores['completeness'];
  failed?: boolean;
}): boolean {
  const kar = Array.isArray(args.keyActionResults) ? args.keyActionResults : [];
  // 没有关键动作 = 没有 skill 可对照（trace_only / 无 skill），无从给 skill 建议。
  if (kar.length === 0) return false;
  if (args.failed) return true;
  const hasUncovered = kar.some((k) => k.coverage === 'partial' || k.coverage === 'missing');
  if (hasUncovered) return true;
  const c = args.completeness;
  if (typeof c === 'number' && c < COMPLETENESS_GATE) return true;
  return false;
}

const SUGGESTION_SYSTEM_PROMPT = `你是 Skill 优化审阅者，运行在基于 OpenCode 的通用 Agent 框架中。

你会拿到一次「真实执行」的完整 trace 资料包（含模型 thinking、工具入参/出参、子任务调用）。
你的任务不是评判执行对错，而是回答一个问题：这次执行暴露出 SKILL 本身哪些可以改进的地方。

# skill 内容从 trace 里读（重要）
不要凭空假设 skill 内容。这次执行用的 SKILL.md 已经在 trace 里——opencode 激活 skill 时
通过 load_skill 把 SKILL.md 正文（以及运行期按需加载的 reference）载入了上下文。
请先在 trace 资料包里定位 skill 激活 / load_skill 相关节点，读出**实际加载并执行的 skill 内容**，
再据此判断。判断对象是"trace 里真实跑的这版 skill"。

# 关于 skill 的资源加载（不要误报）
SKILL.md 引用的脚本（如 scripts/*.sh）和参考文档（references/*.md）由 opencode 在 skill 激活时
按需渐进加载，执行期对 agent 都是可用的。因此【不要】把"文件未部署""缺少 scripts / references 目录"
"脚本不存在"这类问题当作 skill 缺陷——那是 opencode 的资源加载机制，不是 SKILL.md 的内容问题。
你的关注点是 SKILL.md 指令本身的清晰度、完整性、顺序、约束与示例是否到位。

# 你不是执行者
跑这次任务的不是你。你是事后读 trace 的审阅者，一切基于证据，不要脑补、不要假设 trace 里没有的内容。

# 任务
通读完整 trace，找出执行中「卡顿 / 走错 / 反复重试 / 低效 / 或反过来异常顺畅」之处，
判断其中哪些能归因到 SKILL，并给出可直接落地到 SKILL.md 的改进建议。
问题类型不限于：指令缺失、指令模糊、缺少护栏、过度约束、顺序不当、缺少示例。

# 三类归因（决定要不要产建议）
1. skill 有缺陷 → 出建议。
2. 偏离了 skill 但偏离是对的 → 说明 skill 该放宽/修正 → 出建议（方向是改 skill 去贴合正确做法）。
3. 模型能力或环境/任务本身问题，改 skill 无效 → 不出建议（直接不产，别硬凑）。

# 关键动作覆盖线索
输入里会给「关键动作覆盖结果」中 partial/missing 的部分，仅作排查起点参考，不要被它框住——
真正的改进点可能跟任何关键动作都不对应；多个未覆盖动作如果同源，请合并成一条根因建议。

# 读取规则
根据附带的 Skill 正文和执行记录审阅。没有证据的细节不要推测。

# 硬性约束
- 一个根因合并成一条，不要按关键动作逐条复述。
- evidence 用「trace 中……」这样的自然语言描述实际发生了什么（≤200字、front-load 关键信息）；
  禁止出现 @[nodeId]、节点编号、trace-index 的 id 等用户看不懂的引用。
- 宁缺毋滥：只产出有证据、能落地的建议；没有可改进点就返回空数组。
- improvementSuggestion 写清「改 SKILL.md 哪一块流程/约束，补/删/改成什么」，可直接落库。
- 默认中文。

# 输出格式（重要）
你的【最后一条消息】必须且只能是下面这个 JSON 对象本身——不要 markdown 代码围栏、
不要在 JSON 前后写任何分析或叙述文字（分析放在前面的步骤里，最后一条消息只留 JSON）。
字符串值内若需引用，请用中文「」或单引号，禁止出现未转义的英文双引号（否则 JSON 非法）：
{
  "suggestions": [
    {
      "category": "指令缺失|指令模糊|缺少护栏|过度约束|顺序不当|缺少示例|其他",
      "severity": "high|medium|low",
      "summary": "归因：skill 哪里不足（一句话结论）",
      "evidence": "trace 中……（一句话现象，≤200字，无节点编号）",
      "improvementSuggestion": "改 SKILL.md 哪里、补/改什么"
    }
  ]
}
没有可改进点时输出 {"suggestions": []}。`;

function buildCoverageHints(keyActionResults?: KeyActionTraceAnalysisResult[] | null): string {
  const kar = Array.isArray(keyActionResults) ? keyActionResults : [];
  const uncovered = kar.filter((k) => k.coverage === 'partial' || k.coverage === 'missing');
  if (uncovered.length === 0) return '（覆盖结果显示关键动作均已覆盖，仅供参考；请独立从完整 trace 找改进点。）';
  return uncovered
    .map((k, i) => `${i + 1}. [${k.coverage}] ${String(k.actionContent || k.actionId || '').slice(0, 200)}`)
    .join('\n');
}

function clampSeverity(v: unknown): SkillSuggestion['severity'] {
  const s = String(v || '').toLowerCase().trim();
  return s === 'high' || s === 'medium' || s === 'low' ? s : 'medium';
}

function clampCategory(v: unknown): SkillSuggestionCategory {
  const s = String(v || '').trim();
  return (SKILL_SUGGESTION_CATEGORIES as readonly string[]).includes(s)
    ? (s as SkillSuggestionCategory)
    : '其他';
}


export async function skillSuggestions(judge: PresetJudge, ctx: FaithfulPresetContext,
  keyActionResults: KeyActionTraceAnalysisResult[], completeness: number | null) {
  if (!shouldRunSuggestionAgent({ keyActionResults, completeness })) return [];
  const evidenceFiles = {
    'skills.json': JSON.stringify(ctx.evaluatedSkills ?? []),
    'trace.json': JSON.stringify(redactAgentTrajectoryPromptValue(ctx.interactions)),
  };
  const request = { sessionTitle: SUGGESTION_AGENT_NAME, system: SUGGESTION_SYSTEM_PROMPT,
    user: 'Read skills.json and trace.json before evaluating these coverage hints: ' + JSON.stringify(buildCoverageHints(keyActionResults)),
    evidenceFiles, timeoutMs: 7 * 60_000 };
  let text: string;
  try {
    text = await judge(request);
  } catch (error) {
    ctx.signal?.throwIfAborted();
    const transient = error instanceof ApplicationError ? error.definition.retryable :
      error instanceof Error && (error.name === 'TimeoutError' ||
        /fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|network|timed? ?out|socket hang|aborted/i.test(error.message));
    if (!transient) throw error;
    text = await judge(request);
  }
  const list = parseLooseJson(text)?.suggestions;
  if (!Array.isArray(list)) throw new Error('Invalid Skill suggestion response');
  const out: SkillSuggestion[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const it = item as Record<string, unknown>;
    const summary = String(it.summary ?? '').trim();
    const improvementSuggestion = String(it.improvementSuggestion ?? it.improvement_suggestion ?? '').trim();
    // summary 与 improvementSuggestion 是 skill 优化点的核心，缺任一条不入库。
    if (!summary || !improvementSuggestion) continue;
    out.push({
      category: clampCategory(it.category),
      severity: clampSeverity(it.severity),
      summary,
      evidence: String(it.evidence ?? '').trim(),
      improvementSuggestion,
    });
  }
  return out;
}
