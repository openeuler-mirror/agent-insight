import type { EvaluationValue } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asStringArray, resultMetric, toScore, statusOf } from '../result-metric';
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
  const score = toScore(result.score);
  const matched = result.reason.matchedCandidateIndices[0];
  const summary = matched === undefined
    ? '标准化后的输出未与任何参考答案完全匹配。'
    : `标准化后的输出与第 ${matched + 1} 个参考答案完全匹配。`;
  return { score, evidence: {
    metric: 'Exact Match', ...result.reason, summary, verdict: score === 100 ? 'pass' : 'fail',
    points: [{ label: '完全匹配（逐字一致）', score, status: statusOf(score), evidence: { json: result.reason } }],
  } };
});

export default exactMatch;
