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

/**
 * Agent 专项评估器共享的 Judge 调用、离散评分、轨迹统计与 Prompt 输入整理工具。
 * 这里只放跨评估器复用的机制；各评估器的 schema、维度和聚合规则留在各自文件。
 */
import type { PresetJudge } from '../judge';
import type { ZodType } from 'zod';
import type { EvalPointStatus } from '../preset-output';
import { JudgeOutputParseError } from '../judge';

export const SPECIALIZED_RUBRIC_VERSION = '1.0.0';

export const VERDICTS = ['met', 'partial', 'missing'] as const;
export type RubricVerdict = (typeof VERDICTS)[number];
export const VERDICT_SCORE: Record<RubricVerdict, 0 | 50 | 100> = {
  met: 100,
  partial: 50,
  missing: 0,
};
export const VERDICT_STATUS: Record<RubricVerdict, EvalPointStatus> = {
  met: 'covered',
  partial: 'partial',
  missing: 'missing',
};

export interface DimensionJudgment<K extends string> {
  dimension: K;
  verdict: RubricVerdict;
  reason: string;
  suggestion: string;
}

interface SpecializedJudgePrompt {
  stage?: string;
  system: string;
  user: string;
}

function parseStructuredJudgeOutput<T>(rawText: string, schema: ZodType<T>): T {
  const text = rawText.replace(/```(?:json)?/gi, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new JudgeOutputParseError('judge 输出中未找到 JSON 对象', rawText);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    throw new JudgeOutputParseError(
      `judge 输出 JSON 解析失败: ${error instanceof Error ? error.message : String(error)}`,
      rawText,
    );
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    const details = result.error.issues
      .slice(0, 8)
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new JudgeOutputParseError(`judge 输出不符合专项评估器契约: ${details}`, rawText);
  }
  return result.data;
}

export async function invokeSpecializedJudge<T>(
  judge: PresetJudge,
  prompt: SpecializedJudgePrompt,
  schema: ZodType<T>,
): Promise<T> {
  const rawText = await judge({
    system: prompt.system,
    user: prompt.user,
    sessionTitle: `exp-judge-${prompt.stage ?? 'specialized'}`,
  });
  return parseStructuredJudgeOutput(rawText, schema);
}

export function indexCompleteDimensions<K extends string, T extends { dimension: K }>(
  expected: readonly K[],
  judgments: readonly T[],
): Map<K, T> {
  const expectedSet = new Set<string>(expected);
  const byDimension = new Map<K, T>();
  const duplicate = new Set<string>();
  const unexpected = new Set<string>();

  for (const judgment of judgments) {
    if (!expectedSet.has(judgment.dimension)) unexpected.add(judgment.dimension);
    if (byDimension.has(judgment.dimension)) duplicate.add(judgment.dimension);
    byDimension.set(judgment.dimension, judgment);
  }

  const missing = expected.filter((key) => !byDimension.has(key));
  if (missing.length || duplicate.size || unexpected.size || judgments.length !== expected.length) {
    const parts = [
      missing.length ? `缺少 ${missing.join(', ')}` : '',
      duplicate.size ? `重复 ${[...duplicate].join(', ')}` : '',
      unexpected.size ? `未知 ${[...unexpected].join(', ')}` : '',
    ].filter(Boolean);
    throw new JudgeOutputParseError(
      `judge 维度集合不完整: ${parts.join('; ') || `期望 ${expected.length} 项，收到 ${judgments.length} 项`}`,
      JSON.stringify(judgments),
    );
  }
  return byDimension;
}

export function roundScore(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}

export function scoreDimensions<K extends string>(
  definitions: readonly { key: K; weight: number }[],
  judgments: Map<K, { verdict: RubricVerdict }>,
): number {
  return roundScore(definitions.reduce((sum, definition) => {
    const judgment = judgments.get(definition.key);
    if (!judgment) {
      throw new JudgeOutputParseError(
        `judge 缺少维度 ${definition.key}`,
        JSON.stringify([...judgments.values()]),
      );
    }
    return sum + VERDICT_SCORE[judgment.verdict] * definition.weight;
  }, 0));
}

export function uniqueStrings(values: Array<string | undefined>): string[] {
  return [...new Set(values.map((value) => value?.trim() ?? '').filter(Boolean))];
}
