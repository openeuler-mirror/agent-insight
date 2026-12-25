import type { EvaluationValue } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asStringArray, resultMetric, toScore, statusOf } from '../result-metric';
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
    const parseError = 'Agent 输出必须是 JSON 字符串数组。';
    return { score: 0, evidence: { metric: 'Entity F1', verdict: 'fail', parseError, summary: parseError,
      points: [{ label: '实体 F1', score: 0, status: 'missing', evidence: { json: { parseError, actualOutput: output } } }] } };
  }
  const result = gradeF1Match(actual, expected, matching as F1MatchConfig | undefined);
  const precision = toScore(result.reason.precision);
  const recall = toScore(result.reason.recall);
  const f1 = toScore(result.reason.f1);
  const points = [
    {
      label: '精确率（识别出的实体中正确的比例）',
      score: precision,
      status: statusOf(precision),
      evidence: {
        json: {
          truePositiveCount: result.reason.truePositiveCount,
          predictedCount: result.reason.predictedEntities.length,
        },
      },
    },
    {
      label: '召回率（标准实体被成功找出的比例）',
      score: recall,
      status: statusOf(recall),
      evidence: {
        json: {
          truePositiveCount: result.reason.truePositiveCount,
          referenceCount: result.reason.referenceEntities.length,
        },
      },
    },
    {
      label: '实体 F1（精确率与召回率的调和平均）',
      score: f1,
      status: statusOf(f1),
      evidence: { json: result.reason },
    },
  ];
  return {
    score: f1,
    evidence: {
      metric: 'Entity F1', ...result.reason,
      precision, recall, f1, points,
      summary: `实体 F1（精确率与召回率的调和平均）${f1}；正确识别 ${result.reason.truePositiveCount} 个，误报 ${result.reason.falsePositiveCount} 个，遗漏 ${result.reason.falseNegativeCount} 个。`,
    },
  };
});

export default entityF1;

function validIds(value: EvaluationValue | undefined) {
  let parsed = value;
  if (typeof value === 'string') {
    if (value.trim().includes('\n')) return;
    try { parsed = JSON.parse(value); } catch { return; }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length !== 1) return;
  const ids = asStringArray((parsed as Record<string, EvaluationValue>).validIds);
  return ids?.every(id => id.trim() && id === id.trim()) ? ids : undefined;
}

export const validIdF1 = resultMetric('preset-team-valid-ids', ({ reference, output }) => {
  const expected = validIds(reference);
  if (!expected || new Set(expected).size !== expected.length) return { reason: '参考答案需要唯一的 validIds 字符串数组。' };
  const ids = validIds(output);
  if (!ids || new Set(ids).size !== ids.length) return { score: 0,
    evidence: { summary: '交付格式错误或编号重复。', formatViolation: true } };
  const truth = new Set(expected);
  const actual = new Set(ids);
  const extra = ids.filter(id => !truth.has(id));
  const missing = expected.filter(id => !actual.has(id));
  const hits = ids.length - extra.length;
  const score = expected.length + ids.length ? toScore(2 * hits / (expected.length + ids.length)) : 100;
  return { score, evidence: { summary: '有效编号命中 ' + hits + '/' + expected.length + '，误收 ' + extra.length + '。',
    points: [{ label: 'F1', score, status: statusOf(score), evidence: { json: { hits, extra, missing } } }] } };
});
