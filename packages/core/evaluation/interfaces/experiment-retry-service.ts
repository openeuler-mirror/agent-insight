import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { EvaluatorRef } from './evaluation-service';
import type { CaseResult, ExperimentState, FrozenExperimentPlan } from './experiment-service';

export interface ExperimentRetryState {
  readonly id: string;
  readonly state: 'queued' | 'running' | 'completed' | 'failed';
  readonly error?: ApiError;
}

export interface ExperimentRetryTarget {
  readonly kind: 'case' | 'result';
  readonly id: string;
}

export interface ExperimentRetryService {
  retry(context: WorkspaceContext, id: string, target: ExperimentRetryTarget, key: string):
    Promise<{ readonly id: string; readonly state: 'queued' }>;
  recent(context: WorkspaceContext, id: string): Promise<ReadonlyMap<string, ExperimentRetryState>>;
}

export interface ExperimentRetrySelection {
  readonly caseId: string;
  readonly refs: readonly EvaluatorRef[];
  readonly runtimeKey?: string;
}

export interface ExperimentRetryBase {
  readonly state: ExperimentState;
  readonly plan: FrozenExperimentPlan;
  readonly results: readonly CaseResult[];
}

export interface ClaimedExperimentRetry extends ExperimentRetrySelection {
  readonly id: string;
  readonly experimentId: string;
  readonly ownerId: string;
  readonly lease: string;
  readonly plan: FrozenExperimentPlan;
}

export type ExperimentRetryOutcome = { readonly results: readonly CaseResult[] } | { readonly error: ApiError };

export interface ExperimentRetryRecords {
  enqueue(context: WorkspaceContext, experimentId: string, target: ExperimentRetryTarget, key: string,
    select: (base: ExperimentRetryBase) => ExperimentRetrySelection): Promise<{ readonly id: string; readonly state: 'queued' }>;
  recent: ExperimentRetryService['recent'];
  claim(context: WorkspaceContext, runtimeKeys: readonly string[], leaseMs: number): Promise<ClaimedExperimentRetry | undefined>;
  renew(context: WorkspaceContext, retry: ClaimedExperimentRetry, leaseMs: number): Promise<boolean>;
  finish(context: WorkspaceContext, retry: ClaimedExperimentRetry, outcome: ExperimentRetryOutcome): Promise<void>;
}
