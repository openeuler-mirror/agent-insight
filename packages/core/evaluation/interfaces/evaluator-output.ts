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

/** Structured result and evidence produced by an evaluator. */
import { z } from 'zod';

/** 结论判定三态：达成 / 部分达成 / 未达成。 */
export const EvalVerdictSchema = z.enum(['pass', 'warn', 'fail']);
export type EvalVerdict = z.infer<typeof EvalVerdictSchema>;

export const evaluatorOutputLimits = { summary: 200, label: 120, points: 64, anchors: 32 } as const;

/** 证据：Markdown 文本或结构化 JSON，二选一。 */
export const EvidenceSchema = z.union([
  z.object({ md: z.string().min(1) }).strict(),
  z.object({ json: z.unknown() }).strict(),
]);
export type Evidence = z.infer<typeof EvidenceSchema>;

/** 评分点覆盖/严重状态：已覆盖 / 部分覆盖 / 未覆盖（用于渲染状态 chip）。 */
export const EvalPointStatusSchema = z.enum(['covered', 'partial', 'missing']);
export type EvalPointStatus = z.infer<typeof EvalPointStatusSchema>;

/**
 * 评分点：label 必填；其余全部可选、任意组合合法。
 * - score：0-100，纯定性判断点可省
 * - evidence：证据 {md}|{json}
 * - status：覆盖/严重状态 → 状态 chip
 * - skillAttributable：能否归因到某 skill → 「可归因 skill」标签（skill 优化闭环据此挑 finding）
 * - suggestion：Markdown 改进建议 → 与证据同列、独立标签化展示
 * - anchors：相关步骤锚点（step-N）→ 展开后可点跳链路观测
 * 归因四字段是 skill 侧（derive-skill-opt-points）读取用，代码评估器不填则一切不变。
 */
export const EvalPointSchema = z.object({
  label: z.string().min(1).max(evaluatorOutputLimits.label),
  score: z.number().min(0).max(100).optional(),
  evidence: EvidenceSchema.optional(),
  status: EvalPointStatusSchema.optional(),
  skillAttributable: z.boolean().optional(),
  suggestion: z.string().optional(),
  anchors: z.array(z.string()).max(evaluatorOutputLimits.anchors).optional(),
});
export type EvalPoint = z.infer<typeof EvalPointSchema>;

export const EvaluatorOutputSchema = z.object({
  verdict: EvalVerdictSchema.optional(),
  summary: z.string().min(1).max(evaluatorOutputLimits.summary).optional(),
  score: z.number().min(0).max(100).optional(),
  points: z.array(EvalPointSchema).max(evaluatorOutputLimits.points).optional(),
  evidence: EvidenceSchema.optional(),
});
export type EvaluatorOutput = z.infer<typeof EvaluatorOutputSchema>;
