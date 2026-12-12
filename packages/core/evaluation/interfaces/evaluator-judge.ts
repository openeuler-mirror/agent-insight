import type { CallContext } from '../../foundation/common/context/call-context';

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

export type BuiltinEvaluatorJudge = (context: CallContext, request: BuiltinJudgeRequest) => Promise<string>;
