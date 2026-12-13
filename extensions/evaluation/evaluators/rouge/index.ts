import { resultMetric, toScore, statusOf } from '../result-metric';
import { gradeRouge } from './grader';

export const rouge = resultMetric('preset-text-rouge', ({ output, reference }) => {
  if (typeof output !== 'string' || typeof reference !== 'string') {
    return { reason: 'ROUGE 需要文本输出和参考答案。' };
  }
  const result = gradeRouge(output, reference);
  const metrics = [
    { label: 'ROUGE-1（unigram，单词重叠）', value: result.reason.rouge1 },
    { label: 'ROUGE-2（bigram，连续两词重叠）', value: result.reason.rouge2 },
    { label: 'ROUGE-L（LCS，最长公共子序列）', value: result.reason.rougeL },
  ];
  const points = metrics.map(({ label, value }) => {
    const score = toScore(value.f1);
    return {
      label,
      score,
      status: statusOf(score),
      evidence: {
        json: {
          precision: toScore(value.precision),
          recall: toScore(value.recall),
          f1: score,
          ...('overlapCount' in value ? {
            overlapCount: value.overlapCount,
            generatedNgramCount: value.generatedCount,
            referenceNgramCount: value.referenceCount,
          } : {
            lcsLength: value.lcsLength,
            generatedTokenCount: value.generatedCount,
            referenceTokenCount: value.referenceCount,
          }),
        },
      },
    };
  });
  const score = toScore(result.score);
  const [rouge1, rouge2, rougeL] = points.map((point) => point.score ?? 0);
  const note = result.reason.truncated ? '文本过长，得分仅基于截断后的前段内容。' : '';
  return { score, evidence: { metric: 'ROUGE', ...result.reason, points,
    summary: `ROUGE 综合得分 ${score}；单词重叠 ROUGE-1（unigram）${rouge1}、双词连贯 ROUGE-2（bigram）${rouge2}、最长公共子序列 ROUGE-L（LCS）${rougeL}。${note}` } };
});

export default rouge;
