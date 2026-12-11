import type { EvaluationValue } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asStringArray, resultMetric, toScore } from '../result-metric';
import { gradeExactMatch, type ExactMatchConfig } from './grader';

function candidates(reference: EvaluationValue | undefined): string | string[] | undefined {
  if (typeof reference !== 'string') return asStringArray(reference);
  if (reference.trimStart().startsWith('[')) {
    try {
      return asStringArray(JSON.parse(reference) as EvaluationValue) ?? reference;
    } catch {
      return reference;
    }
  }
  return reference;
}

export const exactMatch = resultMetric('preset-text-exact-match', ({ output, reference, matching }) => {
  if (typeof output !== 'string') return { reason: '完全匹配需要文本输出。' };
  const expected = candidates(reference);
  if (expected === undefined) return { reason: '参考答案必须是文本或字符串数组。' };
  const result = gradeExactMatch(output, expected, matching as ExactMatchConfig | undefined);
  return { score: toScore(result.score), evidence: { metric: 'Exact Match', ...result.reason } };
});

export default exactMatch;
