import type { EvaluationValue } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asStringArray, resultMetric, toScore } from '../result-metric';
import { gradeF1Match, type F1MatchConfig } from './grader';

function entities(input: EvaluationValue | undefined): string[] | undefined {
  if (typeof input !== 'string') return asStringArray(input);
  try {
    return asStringArray(JSON.parse(input) as EvaluationValue);
  } catch {
    return undefined;
  }
}

export const entityF1 = resultMetric('preset-text-entity-f1', ({ output, reference, matching }) => {
  const expected = entities(reference);
  if (!expected) return { reason: '参考答案必须是 JSON 字符串数组。' };
  const actual = entities(output);
  if (!actual) {
    return { score: 0, evidence: { metric: 'Entity F1', parseError: 'Agent 输出必须是 JSON 字符串数组。' } };
  }
  if (expected.length > 500 || actual.length > 500) return { reason: '实体列表超过 500 项限制。' };
  const result = gradeF1Match(actual, expected, matching as F1MatchConfig | undefined);
  return {
    score: toScore(result.score),
    evidence: {
      metric: 'Entity F1', ...result.reason,
      precision: toScore(result.reason.precision), recall: toScore(result.reason.recall), f1: toScore(result.reason.f1),
    },
  };
});

export default entityF1;
