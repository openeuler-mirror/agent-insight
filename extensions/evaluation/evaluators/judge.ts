import type { EvaluationValue, EvaluatorRef, EvaluatorResult } from '../../../packages/core/evaluation/interfaces/evaluation-service';
import type { CallContext } from '../../../packages/core/foundation/common/context/call-context';

export interface BuiltinJudgeRequest {
  readonly system: string;
  readonly user: string;
  readonly timeoutMs?: number;
  readonly sessionTitle?: string;
  readonly modelOptions?: Readonly<Record<string, unknown>>;
  readonly directOnly?: boolean;
  readonly evidenceFiles?: Readonly<Record<string, string>>;
  readonly samplingProfile?: 'canonical-trajectory' | 'trajectory-quality';
  /** Keep the platform's existing limit for the RAS evaluator. */
  readonly outputLimit?: 'platform-default';
}

export type PresetJudge = (request: BuiltinJudgeRequest) => Promise<string>;
export type BuiltinEvaluatorJudge = (context: CallContext, request: BuiltinJudgeRequest) => Promise<string>;

export type BuiltinEvaluatorSearch = (context: CallContext, query: string) =>
  Promise<readonly { title: string; url: string; content: string }[] | undefined>;

export interface BuiltinPresetOutput {
  readonly score?: number;
  readonly summary?: string;
  readonly verdict?: string;
  readonly points?: readonly unknown[];
  readonly evidence?: Readonly<Record<string, unknown>>;
}

export function asEvaluatorResult(evaluator: EvaluatorRef, caseId: string, result: BuiltinPresetOutput): EvaluatorResult {
  const { key, version } = evaluator;
  const evidence = {
    ...result.evidence,
    ...(result.summary && { summary: result.summary }),
    ...(result.verdict && { verdict: result.verdict }),
    ...(result.points?.length && { points: result.points }),
  };
  const fields = { caseId, evaluator: { key, version }, ...(Object.keys(evidence).length && { evidence }) };
  return typeof result.score === 'number' && Number.isFinite(result.score) && result.score >= 0 && result.score <= 100
    ? { ...fields, status: 'scored', score: result.score, minimum: 0, maximum: 100 }
    : { ...fields, status: 'unscored', reason: result.summary || '当前证据不足，无法评分。' };
}

export function evidenceText(value: EvaluationValue | undefined, limit?: number): string {
  const text = value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return limit === undefined ? text : text.slice(0, limit);
}

export class JudgeOutputParseError extends Error {
  constructor(message: string, public readonly rawText: string) {
    super(message);
    this.name = 'JudgeOutputParseError';
  }
}
