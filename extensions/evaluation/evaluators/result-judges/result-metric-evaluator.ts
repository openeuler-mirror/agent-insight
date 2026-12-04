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

import { JudgeOutputParseError, type PresetJudge } from '../judge';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { evaluateResultAccuracy } from './result-accuracy-evaluator';
import { evaluateInstructionAdherence, type StructuredResultInvoker } from './instruction-adherence-evaluator';
import { evaluateAnswerQuality } from './answer-quality-evaluator';
import { evaluateFaithfulness } from './faithfulness-evaluator';
import { parseLooseJson } from './task-completion-json';
import { traceSystemInstructions } from './trajectory-context';

export const RESULT_METRIC_KEYS = ['faithfulness', 'instruction-adherence', 'answer-quality', 'accuracy'] as const;
export type ResultMetricKey = typeof RESULT_METRIC_KEYS[number];

export interface ResultMetricResult {
  score: number | null;
  method: 'grounding' | 'deterministic' | 'self-rubric' | 'gt-rubric';
  confidence: number;
  evidence: Record<string, unknown>;
  note?: string;
  failed?: boolean;
}

function parseJson(raw: string): unknown {
  const parsed = parseLooseJson(raw);
  if (!parsed) throw new Error('评测模型返回内容不是可解析的 JSON 对象');
  return parsed;
}

export function extractRelevantSystemInstructions(interactions: readonly ObservationSpan[]): string[] {
  return traceSystemInstructions(interactions);
}

export interface ResultMetricInputs {
  query: string;
  finalResult: string;
  interactions?: readonly ObservationSpan[];
  relevantSystemInstructions?: string[];
  expectedOutput?: string;
}

export async function runSingleResultMetric(
  key: ResultMetricKey,
  inputs: ResultMetricInputs,
  invoke: StructuredResultInvoker,
): Promise<ResultMetricResult> {
  switch (key) {
    case 'faithfulness': {
      const result = await evaluateFaithfulness({
        query: inputs.query,
        finalResult: inputs.finalResult,
        interactions: inputs.interactions ?? [],
        invoke,
      });
      return { ...result, method: 'grounding' };
    }
    case 'instruction-adherence': {
      const result = await evaluateInstructionAdherence({
        query: inputs.query,
        relevantSystemInstructions: inputs.relevantSystemInstructions ?? [],
        finalResult: inputs.finalResult,
        invoke,
      });
      return { ...result, method: 'self-rubric' };
    }
    case 'answer-quality': {
      const result = await evaluateAnswerQuality({
        query: inputs.query,
        finalResult: inputs.finalResult,
        invoke,
      });
      return { ...result, method: 'self-rubric' };
    }
    case 'accuracy': {
      const result = await evaluateResultAccuracy({
        query: inputs.query,
        expectedOutput: inputs.expectedOutput ?? '',
        actualOutput: inputs.finalResult,
        invoke,
      });
      return {
        score: result.score,
        method: 'gt-rubric',
        confidence: result.confidence,
        note: result.note,
        evidence: result.evidence,
      };
    }
  }
}

export function createResultInvoke(judge: PresetJudge): StructuredResultInvoker {
  return async (prompt, schema) => {
    const text = await judge({
      system: prompt.system, user: prompt.user, timeoutMs: 300_000,
      sessionTitle: 'exp-judge-' + prompt.stage,
      modelOptions: { temperature: 0, top_p: 1, seed: 42 },
    });
    try { return schema.parse(parseJson(text)); }
    catch { throw new JudgeOutputParseError('评测模型输出不符合 JSON 契约', text); }
  };
}
