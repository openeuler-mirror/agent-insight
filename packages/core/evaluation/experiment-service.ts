import type { WorkspaceContext } from '../foundation/common/context/call-context';
import type { ArtifactRef } from '../foundation/common/shared-interfaces/artifact-ref';
import type { EvaluationAsset, EvaluationValue, EvaluatorRef, EvaluatorResult } from './evaluation-service';

export interface CaseTraceSelection {
  readonly caseId: string;
  readonly traceId: string;
  readonly revision: string;
  readonly spanId: string;
}

interface PlanAssets {
  readonly dataset: EvaluationAsset;
  readonly evaluators: readonly EvaluatorRef[];
}

export type ExperimentPlan = PlanAssets & (
  | { readonly mode: 'score_only'; readonly evidence: readonly CaseTraceSelection[] }
  | { readonly mode: 'execute_then_score'; readonly executionTarget: string }
);

export interface ExperimentDraft {
  readonly name: string;
  readonly plan: ExperimentPlan;
}

export interface ExperimentCase {
  readonly id: string;
  readonly input: string;
  readonly reference: string;
  readonly output?: EvaluationValue;
  readonly artifact?: ArtifactRef;
}

export type FrozenExperimentPlan = ExperimentPlan & {
  readonly cases: readonly ExperimentCase[];
  readonly runtimeVersion?: string;
};

export type ExperimentState = 'draft' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type CaseResult = EvaluatorResult;

export interface Experiment extends ExperimentDraft {
  readonly id: string;
  readonly createdAt: string;
  readonly state: ExperimentState;
}

export interface ExperimentReport {
  readonly experiment: Experiment;
  readonly job?: {
    readonly id: string;
    readonly state: Exclude<ExperimentState, 'draft'>;
    readonly completedCases: number;
    readonly totalCases: number;
    readonly errorId?: string;
    readonly errorCode?: string;
  };
  readonly results: readonly CaseResult[];
}

export interface ExperimentService {
  list(context: WorkspaceContext): Promise<readonly Experiment[]>;
  create(context: WorkspaceContext, input: ExperimentDraft, key: string): Promise<Experiment>;
  start(context: WorkspaceContext, id: string, key: string): Promise<{ id: string }>;
  report(context: WorkspaceContext, id: string): Promise<ExperimentReport>;
  cancel(context: WorkspaceContext, id: string): Promise<ExperimentReport>;
  listExecutionTargets(): readonly { key: string; version: string }[];
}

export function experimentView(row: Omit<Experiment, 'plan'> & { plan: FrozenExperimentPlan }): Experiment {
  const { cases, runtimeVersion, ...plan } = row.plan;
  return { id: row.id, name: row.name, createdAt: row.createdAt, state: row.state, plan };
}
