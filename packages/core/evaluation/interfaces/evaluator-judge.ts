import type { ModelUsage } from '../../foundation/model-config/model-configuration-service';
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

export interface BuiltinJudgeCall {
  readonly stage?: string;
  readonly system: string;
  readonly user: string;
  readonly output?: string;
  readonly usage?: ModelUsage;
}

/** The host supplies this observer locally. It is never part of the verifier request. */
export type BuiltinEvaluatorJudge = (context: CallContext, request: BuiltinJudgeRequest,
  onCall?: (call: BuiltinJudgeCall) => void) => Promise<string>;
