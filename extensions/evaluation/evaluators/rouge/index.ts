import { resultMetric, toScore } from '../result-metric';
import { gradeRouge } from './grader';

export const rouge = resultMetric('preset-text-rouge', ({ output, reference }) => {
  if (typeof output !== 'string' || typeof reference !== 'string') {
    return { reason: 'ROUGE 需要文本输出和参考答案。' };
  }
  // ROUGE-L compares two token sequences in quadratic time.
  if (output.length > 8192 || reference.length > 8192) return { reason: 'ROUGE 文本超过 8192 字符限制。' };
  const result = gradeRouge(output, reference);
  return { score: toScore(result.score), evidence: { metric: 'ROUGE', ...result.reason } };
});

export default rouge;
