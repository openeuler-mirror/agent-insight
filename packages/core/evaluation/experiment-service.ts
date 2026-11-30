import type { WorkspaceContext } from '../foundation/common/context/call-context';
import type { ArtifactRef } from '../foundation/common/shared-interfaces/artifact-ref';
import type { EvaluationAsset, EvaluationValue, EvaluatorRef, EvaluatorResult } from './evaluation-service';
import type { AgentRuntimeOutput } from '../foundation/agent-runtime';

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

export interface ExperimentDeviceSelection {
  readonly clientId: string;
  readonly platform: string;
  readonly agent: string;
  readonly model?: string;
}

export interface ExperimentDeviceTarget {
  readonly targetKey: string;
  readonly clientId: string;
  readonly platform: string;
  readonly agent: string;
  readonly hostname?: string | null;
  readonly models: readonly { readonly id: string; readonly label: string }[];
  readonly supportsGenericTrace: boolean;
  readonly supportsFaultInjection: boolean;
}

export interface ExperimentDeviceAgent {
  readonly name: string;
  readonly label: string;
  readonly traces?: number;
  readonly frameworks: readonly string[];
  readonly executable: boolean;
  readonly targets: readonly ExperimentDeviceTarget[];
}

export type ExperimentPlan = PlanAssets & (
  | { readonly mode: 'score_only'; readonly evidence: readonly CaseTraceSelection[] }
  | { readonly mode: 'execute_then_score'; readonly executionTarget: string }
  | { readonly mode: 'device_execute_then_score'; readonly executionTarget: string; readonly deviceSelection: ExperimentDeviceSelection }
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
  readonly traceId?: string;
}

export type FrozenExperimentPlan = ExperimentPlan & {
  readonly cases: readonly ExperimentCase[];
  readonly runtimeVersion?: string;
};

export type ExperimentState = 'draft' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type CaseResult = EvaluatorResult & { readonly traceId?: string };

export interface ExperimentExecutor {
  readonly key: string;
  readonly version: string;
  readonly requiresDeviceSelection?: boolean;
  executeCase(context: WorkspaceContext, input: {
    readonly runId: string;
    readonly caseId: string;
    readonly prompt: string;
    readonly timeoutMs: number;
    readonly deviceSelection?: ExperimentDeviceSelection;
  }): Promise<AgentRuntimeOutput>;
}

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
  copyAndStart(context: WorkspaceContext, id: string, key: string): Promise<{ id: string; runId: string }>;
  report(context: WorkspaceContext, id: string): Promise<ExperimentReport>;
  rename(context: WorkspaceContext, id: string, name: string): Promise<Experiment>;
  cancel(context: WorkspaceContext, id: string): Promise<ExperimentReport>;
  listExecutionTargets(): readonly { key: string; version: string }[];
  listDeviceExecutionTargets(context: WorkspaceContext): Promise<{ agents: readonly ExperimentDeviceAgent[] }>;
}

export function experimentView(row: Omit<Experiment, 'plan'> & { plan: FrozenExperimentPlan }): Experiment {
  const { cases, runtimeVersion, ...plan } = row.plan;
  return { id: row.id, name: row.name, createdAt: row.createdAt, state: row.state, plan };
}
