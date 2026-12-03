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

import type { PresetJudge } from '../judge';
import type { EvaluatorOutput } from '../preset-output';
import type { ResultJudgeContext } from './context';
import {
  defineTextJudgeDefinition,
  runTextJudge,
  type TextDimension,
  type TextSeverity,
  type TextVerdict,
} from './text-judge-common';

export const TEXT_AI_FLAVOR_PRESET_ID = 'preset-text-ai-flavor';

export const AI_FLAVOR_POINT_SCORES = {
  safe: 100,
  minor: 80,
  moderate: 20,
  severe: 0,
} satisfies Readonly<Record<TextSeverity, number>>;

const AI_FLAVOR_RETENTION = {
  safe: 1,
  minor: 0.8,
  moderate: 0.5,
  severe: 0.3,
} satisfies Readonly<Record<TextSeverity, number>>;

export function aggregateTextAiFlavorScore(verdicts: readonly TextVerdict[]): number {
  if (!verdicts.length) return 100;
  if (verdicts.every((verdict) => verdict.severity === 'severe')) return 0;
  const score = verdicts.reduce(
    (product, verdict) => product * AI_FLAVOR_RETENTION[verdict.severity],
    100,
  );
  return Math.max(1, Math.min(100, Math.round(score)));
}

const DEFINITION = defineTextJudgeDefinition({
  id: 'text-ai-flavor',
  title: '文本 AI 味检查评估器',
  dimensions: [
    { key: 'template_opening', label: '模板化开篇', description: '脱离具体语境的固定套话、泛化背景铺垫或重复开场句。' },
    { key: 'template_closing', label: '模板化结尾', description: '不增加信息的机械总结、祝福、邀约式固定收束句。' },
    { key: 'mechanical_transitions', label: '机械连接词堆砌', description: '序列、递进或宣告性元话语使结构公式化；即使只出现一次，若仅用于宣布后文重要且删除后信息不变，也属于该维度。' },
    { key: 'generic_names', label: '泛化人物名称', description: '示例角色反复使用占位式默认姓名，缺乏语境、真实感和多样性。' },
    { key: 'empty_summary', label: '空洞总结与冗余收束', description: '不增加新信息、只重复前文或凑字数的总结段落。' },
    { key: 'politeness_overuse', label: '语气词与过度礼貌', description: '不合场景地堆叠语气词、礼貌用语、祝福或讨好式表达。' },
  ] satisfies readonly TextDimension[],
  rules: [
    '只评价 agent_output；user_question 仅用于理解文体与服务场景。',
    '模板句偶尔且符合语境时可判 minor；多个模板开头、连接词和结尾叠加时提高严重度。',
    '当回复开头和结尾都各有一整句或一整段可删除的公式化铺垫/收束，template_opening 与 template_closing 都至少判 moderate；不得只因正文包含有效信息就把两端模板降为 minor。',
    '孤立出现一次、可删除且不增加事实信息、只用于宣布后文重要或提醒读者注意的公式化元话语，mechanical_transitions 必须判 minor；不得因其余文本自然就判 safe。',
    '任何用于引导读者注意后续命题、但删除后命题含义与信息量完全不变的宣告性元话语都命中上述 minor 锚点；不要求重复出现，也不要求形成连接词堆砌。',
    '同类公式化信号反复出现或明显支配段落结构时判 moderate；多个维度共同主导全文时，相应维度可判 severe。',
    '叙事或示例把占位式默认姓名作为主要人物并反复使用、人物没有可区分语境时，generic_names 必须判 severe；只有单次、附带且不承担主要角色的占位名称才可判 minor。',
    '问题频率、覆盖范围和对读者的实际影响共同决定严重度，不因单个关键词自动扣分。',
  ],
  boundaryRules: [
    '客服场景的适度礼貌、技术文档、自然俗语引用和真实人物不属于 AI 味。',
    '短回复没有可识别风格信号时判 safe；一旦存在符合维度定义的明确公式化信号，文本较短不能覆盖该信号或把它降为 safe。',
    '本评估器只评模板化风格，不评价观点新颖性或文采；后两者由创造性评估器负责。',
  ],
  buildInput: (ctx) => JSON.stringify({ user_question: ctx.caseInput, agent_output: ctx.actualOutput }, null, 2),
  aggregate: aggregateTextAiFlavorScore,
  pointScore: AI_FLAVOR_POINT_SCORES,
});

export function runTextAiFlavorPreset(judge: PresetJudge, ctx: ResultJudgeContext): Promise<EvaluatorOutput> {
  return runTextJudge(DEFINITION, judge, ctx);
}
