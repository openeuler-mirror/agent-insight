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

import type { EvalPoint, EvalPointStatus } from '../preset-output';
import { JudgeOutputParseError, type PresetJudge } from '../judge';
import { normalizeResultIssues, parseLooseJson } from '../result-judges/task-completion-json';
import { deriveTaskCompletionScoreFromFindings, stripSkillAttributionFromKeyPointFindings } from './task-completion-scoring';

interface RootCauseItem { content: string }
interface TaskCompletionEvalInput {
    signal?: AbortSignal;
    caseInput: string;
    expectedOutput: string;
    actualOutput: string;
    traceSummaryText?: string;
    skillAttributionMode?: 'skill-aware' | 'no-skill';
    skillContext?: {
        invokedSkills?: Array<{
            name: string;
            version?: number | null;
            content?: string;
        }>;
    };
}
function buildCoordinatorSystemPrompt(mode: NonNullable<TaskCompletionEvalInput['skillAttributionMode']>): string {
    const skillBranch = mode === 'skill-aware'
        ? `【Skill 归因分支】
本 trace 关联了 Skill。你会收到真实的 Skill 上下文，必须基于该 SKILL.md 内容判断每条未覆盖 / 部分覆盖 / 错误覆盖的关键观点是否可通过修改 Skill 降低复现概率。
- 如果可归因到 Skill，输出 is_skill_attributable=true，并给出 attribution_reason 与 improvement_suggestion。
- improvement_suggestion 必须具体到"在 SKILL.md 的哪类流程、规则、检查清单、输出约束或反例约束中补什么"。
- 如果主要不是 Skill 文档能解决的问题，输出 is_skill_attributable=false，attribution_reason 简述原因，improvement_suggestion 置空。`
        : `【无 Skill 分支】
本 trace 未关联任何 Skill。本次结果评测只评估任务完成度、关键观点覆盖情况和 trace 根因定位。
- 禁止输出有效的 Skill 归因和 Skill 改进建议。
- 每条 key_point_findings 必须设置 is_skill_attributable=false。
- attribution_reason 必须为空字符串。
- improvement_suggestion 必须为空字符串。`;

    return `你是「Agent 任务完成度 + 关键观点根因分析」评估器。你会收到用户输入、预期结果、实际输出、从标准答案中提取的关键观点、压缩执行轨迹 Trace Summary，以及可选的 Skill 上下文。

【必须遵循的工作流程】
1. 你必须自己逐条检查每个关键观点是否被实际输出覆盖，不要跳过任何一条。
2. 禁止派发、调用或生成任何 subagent / task；本次评测只能由你这个主评估器独立完成。
3. 综合预期结果、实际输出、关键观点覆盖情况，判断任务完成度。
4. 原因 reason 是**给人看的一句话结论**，界面上默认只展示它、明细全部折叠，所以它必须能独立说清问题：
   - 说人话，不要用"覆盖率/维度/评分点/整体完成度偏低"这类评测术语，就当是在跟同事口头汇报；
   - 先说任务到底成没成，再说卡在哪；问题只挑最要命的一条讲，不要把每个关键观点逐条塞进来（那些进 key_point_findings）；
   - 讲具体的东西（少了哪个数、答错成什么、漏了哪一步），不要"不够完整""质量欠佳"这种空话；
   - ≤80 字，不要复述任务描述，不要解释你的打分过程。
   反例：「关键观点覆盖率偏低，多个维度未达标，整体任务完成度不足。」——等于什么都没说。
   正例：「攻击类型判对了，但没给出来源 IP，也漏了 root 爆破次数，运维拿着没法直接处置。」
5. 把关键观点覆盖情况、覆盖依据、未覆盖根因放进独立字段 key_point_findings，供前端单独展示。
6. 只输出严格 JSON，不要输出 Markdown 或额外解释：

{
  "score": 0.86,
  "is_correct": true,
  "reason": "一句话中文结论，说人话、讲具体问题，≤80 字（见工作流程第 4 条）。",
  "key_point_findings": [
    {
      "content": "...",
      "score": 0.85,
      "covered": true,
      "coverage_status": "covered|partial|missing|wrong",
      "severity": "low|medium|high",
      "explanation": "...",
      "coverage_reason": "covered=true 时说明实际输出如何覆盖该观点；否则为空",
      "missing_reason": "未覆盖/部分覆盖/错误覆盖时说明最终输出缺了什么或错了什么；否则为空",
      "evidence": {
        "actual": "实际输出中的相关片段，没有则为空",
        "expected": "预期结果中的相关片段，没有则为空"
      },
      "trace_root_cause": {
        "failure_stage": "evidence_collection|tool_usage|reasoning|final_answer|model_or_environment|unknown",
        "failure_reason": "结合压缩轨迹说明问题发生原因；无证据时说明无法定位",
        "related_steps": [
          {
            "step_index": 5,
            "kind": "tool",
            "name": "read",
            "evidence": "该步骤与问题相关的简短证据"
          }
        ]
      },
      "is_skill_attributable": false,
      "attribution_reason": "为什么这个问题可/不可通过修改 Skill 降低复现概率",
      "improvement_suggestion": "仅当 is_skill_attributable=true 时填，写到 SKILL.md 具体小节级"
    }
  ],
  "key_point_summary": "中文总结关键观点整体覆盖情况",
  "result_issues": [
    {
      "kind": "incorrect_fact|extra_content|verbosity|format|other",
      "summary": "一句话描述这个【不对应任何预期关键观点、但实际输出自身存在】的结果层问题",
      "severity": "low|medium|high",
      "is_skill_attributable": false,
      "attribution_reason": "为什么这个问题可/不可通过修改 Skill 降低复现概率",
      "improvement_suggestion": "仅当 is_skill_attributable=true 时填，具体到 SKILL.md 小节 / scripts 文件级"
    }
  ]
}

【评分规则】
- 每条关键观点都必须输出显式 score，范围 0.0～1.0，可连续取值。
- 顶层 score 只作为参考输出；系统会按 key_point_findings[].score 做等权平均，重算最终任务完成度分数。
- 不要隐含权重；每个关键观点的权重完全相同。

【内部分析步骤】
你必须按以下步骤进行内部分析，但不要输出完整 Chain-of-Thought：
Step 1. 对比 expectedOutput 与 actualOutput，判断整体任务完成度。
Step 2. 对每条关键观点，判断 actualOutput 是否覆盖。
Step 3. 对每条关键观点给出显式 score（0.0～1.0），要求与 coverage_status、证据、解释保持一致。
Step 4. 如果 covered=true，给出 coverage_reason，并在 evidence.actual 中摘录实际输出中的覆盖依据。
Step 5. 如果 covered=false 或 coverage_status 不为 covered，说明最终输出缺了什么或错了什么。
Step 6. 查看 Trace Summary，判断问题发生阶段：
- evidence_collection：证据收集不足，如没读到关键文件、关键区域、关键日志。
- tool_usage：工具选择、参数、顺序或补救策略有问题。
- reasoning：trace 中已有证据，但推理归纳错了。
- final_answer：trace 中已有正确分析，但最终输出漏写或组织错误。
- model_or_environment：主要来自模型能力、外部环境、工具失败等，难以通过 Skill 修复。
- unknown：压缩轨迹中没有足够证据定位。
Step 7. 按下方 Skill 归因分支要求填写 is_skill_attributable / attribution_reason / improvement_suggestion。
Step 8. 单独检查【不对应任何预期关键观点、但实际输出自身就有】的结果层问题，逐条放进 result_issues：
- incorrect_fact：实际输出里与证据/事实矛盾的系统性错误（如时间/年份、数量、IP 等算错或写错）。
- extra_content：实际输出**编造**了预期结果与证据中都不存在的内容（如凭空多出的来源 IP、事件）——这类"多出来的错"不会体现在关键观点覆盖里，必须靠 result_issues 抓。
- verbosity / format / other：明显冗余或格式问题（保守判定，拿不准就不报）。
没有这类问题时 result_issues 输出空数组 []；每条按下方 Skill 归因分支规则填 is_skill_attributable / attribution_reason / improvement_suggestion。

${skillBranch}

【重要约束】
- result_issues 只装"关键观点覆盖之外"的结果层问题（事实错 / 编造 / 冗余）；已在 key_point_findings 里报过的覆盖问题不要重复塞进 result_issues。
- 不要编造 trace 证据。Trace Summary 中找不到证据时，related_steps 为空，failure_stage 使用 "unknown"。
- 每条关键观点都必须输出一条 key_point_findings。
- 每条关键观点都必须输出显式 score，范围 0.0～1.0。
- covered=true 的关键观点必须给 coverage_reason。
- covered=false / partial / wrong 的关键观点必须给 missing_reason、trace_root_cause.failure_stage、trace_root_cause.failure_reason。
`;
}
function buildUserMessage(input: TaskCompletionEvalInput, rootCauses: RootCauseItem[]): string {
    const keyPointsText = rootCauses.length > 0
        ? rootCauses.map((item, index) => `${index + 1}. ${item.content}`).join('\n')
        : '（未提取到关键观点，可仅按任务完成度评判）';
    const skillContextText = formatSkillContext(input.skillContext);

    return [
        '# Agent 任务完成度评测输入',
        '',
        `## Skill 归因模式\n${input.skillAttributionMode === 'skill-aware'
            ? 'skill-aware：本 trace 关联了 Skill，允许基于 Skill 上下文输出 Skill 归因和改进建议。'
            : 'no-skill：本 trace 未关联任何 Skill，禁止输出 Skill 归因和 Skill 改进建议。'}`,
        '',
        `## 用户输入\n${input.caseInput}`,
        '',
        `## 预期结果\n${input.expectedOutput}`,
        '',
        `## 实际输出\n${input.actualOutput}`,
        '',
        `## 关键观点\n${keyPointsText}`,
        '',
        `## 压缩执行轨迹\n${input.traceSummaryText?.trim() || '（无可用轨迹）'}`,
        '',
        `## Skill 上下文\n${skillContextText}`,
        '',
        '请你自行逐条检查关键观点覆盖情况，并在不派发任何子代理的前提下完成任务完成度评测和关键观点根因分析。',
    ].join('\n');
}

function formatSkillContext(skillContext: TaskCompletionEvalInput['skillContext']): string {
    const skills = Array.isArray(skillContext?.invokedSkills) ? skillContext.invokedSkills : [];
    if (skills.length === 0) return '（无）';
    return skills.map((skill, index) => [
        `### Skill ${index + 1}: ${skill.name}${skill.version != null ? ` v${skill.version}` : ''}`,
        skill.content?.trim() || '（无 SKILL.md 内容）',
    ].join('\n')).join('\n\n');
}

const generateRootCauseExtractionPrompt = (query: string, standardAnswer: string) => `
You are an expert in building evaluation criteria for AI agent outcomes.

Your task is to extract ONLY the expected key points (root_causes) from the standard answer.

Definition:
- root_causes are the business-facing conclusions, facts, judgments, or domain-specific points that the final answer should contain.
- They are scenario-dependent and may vary across different queries for the same skill.
- They come from the user-provided standard answer or business document, not from generic skill procedure inference.

User Query / Scenario:
"""
${query}
"""

Standard Answer:
"""
${standardAnswer}
"""

Return the result in the following JSON format:
{
  "root_causes": [
    { "content": "Description of key point", "weight": 1.0 }
  ]
}

Guidelines:
- Create 0-5 distinct key points.
- If the standard answer mainly describes process steps and does not contain obvious scenario-specific business points, it is valid to return an empty array.
- Each item's "content" should be concise but descriptive (one sentence).
- Weights should default to 1.0 unless a point is optional (0.5) or critical (2.0).
- Only extract points that are explicitly present or clearly implied by the standard answer.
- Do not turn generic workflow steps into key points unless they are business conclusions required in the final answer.
- The "content" field must follow the same language as the query or standard answer.
`;

const to100 = (v: number | null | undefined): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v * 1000) / 10)) : undefined;
/** coverage_status（含 wrong）→ 契约 status；covered/partial/missing/wrong，其它→不设 */
function coverageToStatus(cov: unknown): EvalPointStatus | undefined {
  if (typeof cov !== 'string') return undefined;
  const s = cov.trim().toLowerCase();
  if (s === 'covered') return 'covered';
  if (s === 'partial') return 'partial';
  if (s === 'missing' || s === 'wrong') return 'missing';
  return undefined;
}

/** related_steps[].step_index → step-N 锚点 */
function stepsToAnchors(steps: unknown): string[] | undefined {
  if (!Array.isArray(steps)) return undefined;
  const out: string[] = [];
  for (const s of steps) {
    const idx = s && typeof s === 'object' ? (s as Record<string, unknown>).step_index : undefined;
    if (typeof idx === 'number') out.push(`step-${idx}`);
  }
  return out.length ? out : undefined;
}

export async function gradeTaskCompletion(judge: PresetJudge, input: TaskCompletionEvalInput, cachedPoints?: readonly string[],
  recordPoints?: (points: readonly string[]) => Promise<readonly string[]>, fallback?: PresetJudge) {
  let rootCauses: RootCauseItem[] = (cachedPoints ?? []).map(content => ({ content }));
  if (!cachedPoints && input.expectedOutput.trim()) {
    try {
      const text = await judge({ system: '', user: generateRootCauseExtractionPrompt(input.caseInput, input.expectedOutput),
        sessionTitle: 'task-completion-key-points' });
      const extracted = parseLooseJson(text)?.root_causes;
      rootCauses = Array.isArray(extracted) ? extracted.filter((item): item is RootCauseItem =>
        typeof item?.content === 'string' && !!item.content.trim()) : [];
      if (rootCauses.length && recordPoints) {
        try {
          rootCauses = (await recordPoints(rootCauses.map(item => item.content))).map(content => ({ content }));
        } catch {
          input.signal?.throwIfAborted();
          // Keep the extracted points when the cache write fails.
        }
      }
      if (!rootCauses.length) rootCauses.push({ content: input.expectedOutput.trim() });
    } catch {
      input.signal?.throwIfAborted();
      rootCauses = [];
    }
  }
  const mode = input.skillAttributionMode ?? 'no-skill';
  const request = { system: buildCoordinatorSystemPrompt(mode), user: buildUserMessage(input, rootCauses),
    sessionTitle: 'exp-judge-preset-agent-task-completion' };
  try {
    return taskCompletionResult(await judge(request), mode);
  } catch (error) {
    input.signal?.throwIfAborted();
    if (!fallback) throw error;
    return taskCompletionResult(await fallback(request), mode);
  }
}

function clampTaskScore(value: unknown): number {
    const score = typeof value === 'number'
        ? value
        : typeof value === 'string'
        ? Number(value)
        : NaN;
    if (!Number.isFinite(score)) return 0;
    return Math.max(0, Math.min(1, score));
}

function taskCompletionResult(text: string, mode: 'skill-aware' | 'no-skill') {
  const parsed = parseLooseJson(text);
  try {
    const graded = deriveTaskCompletionScoreFromFindings(mode === 'no-skill'
      ? stripSkillAttributionFromKeyPointFindings(parsed?.key_point_findings) : parsed?.key_point_findings);
    const findings = graded.findings;
    const points: EvalPoint[] = [];
    for (const f of findings) {
      if (!f || typeof f !== 'object') continue;
      const r = f as Record<string, unknown>;
      const label = typeof r.content === 'string' ? r.content : '';
      if (!label.trim()) continue;
      const rootCause = (r.trace_root_cause ?? {}) as Record<string, unknown>;
      const md = [r.explanation, r.coverage_reason, r.missing_reason, rootCause.failure_reason]
        .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
        .join('\n');
      points.push({
        label: label.slice(0, 120),
        ...(to100(r.score as number) !== undefined ? { score: to100(r.score as number) } : {}),
        ...(coverageToStatus(r.coverage_status) ? { status: coverageToStatus(r.coverage_status) } : {}),
        ...(typeof r.is_skill_attributable === 'boolean' ? { skillAttributable: r.is_skill_attributable } : {}),
        ...(typeof r.improvement_suggestion === 'string' && r.improvement_suggestion.trim()
          ? { suggestion: r.improvement_suggestion.trim() } : {}),
        ...(stepsToAnchors(rootCause.related_steps) ? { anchors: stepsToAnchors(rootCause.related_steps) } : {}),
        ...(md ? { evidence: { md } } : {}),
      });
    }

    const { result_issues, resultIssues, ...fields } = parsed ?? {};
    const rawAnalysis = {
      ...fields, key_point_findings: findings, result_issues: normalizeResultIssues(result_issues ?? resultIssues, mode),
      score: graded.score, is_correct: graded.score >= 0.8, skillAttributionMode: mode,
      llm_reported_score: parsed?.score === undefined ? undefined : clampTaskScore(parsed.score),
      score_computation: { method: 'equal_weight_average', item_count: graded.itemCount },
    };
    const score = to100(graded.score)!;
    const summary = String(parsed?.reason || '').trim() || '任务完成度评测已完成，但未返回理由。';
    return { verdict: graded.score >= 0.8 ? 'pass' : score >= 60 ? 'warn' : 'fail',
      rawAnalysis, score, summary, points: points.slice(0, 64), evidence: { md: summary } };
  } catch (error) {
    throw new JudgeOutputParseError(error instanceof Error ? error.message : 'Invalid task completion findings', text);
  }
}
