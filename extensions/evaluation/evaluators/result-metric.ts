import type {
  EvaluationValue, Evaluator, EvaluatorInput, EvaluatorResult,
} from '../../../packages/core/evaluation/interfaces/evaluation-service';

type MetricEvidence = Readonly<Record<string, unknown>>;
type TextResult = { score: number; evidence: MetricEvidence } | { reason: string; evidence?: MetricEvidence };

export function toScore(value: number) {
  return Math.round(value * 1000) / 10;
}

export function statusOf(score: number): 'covered' | 'partial' | 'missing' {
  if (score >= 100) return 'covered';
  if (score > 0) return 'partial';
  return 'missing';
}

export function resultMetric(key: string, grade: (input: EvaluatorInput) => TextResult): Evaluator {
  const version = '1.0.0';
  return {
    key, version, required: ['output', 'reference'],
    async evaluate(context, input): Promise<EvaluatorResult> {
      context.signal?.throwIfAborted();
      const info = { caseId: input.caseId, evaluator: { key, version } };
      if (input.config) return { ...info, status: 'unscored', reason: '此版本使用内置评分配置。' };
      if (input.output === undefined || input.output === null) {
        return { ...info, status: 'unscored', reason: '缺少 Agent 输出。' };
      }
      if (input.reference === undefined || input.reference === null ||
          (typeof input.reference === 'string' && !input.reference.trim())) {
        return { ...info, status: 'unscored', reason: '缺少参考答案。' };
      }
      const result = grade(input);
      return 'reason' in result
        ? { ...info, status: 'unscored', ...result }
        : { ...info, status: 'scored', minimum: 0, maximum: 100, ...result };
    },
  };
}

export function asStringArray(input: EvaluationValue | undefined): string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  return input.every(value => typeof value === 'string') ? input : undefined;
}
