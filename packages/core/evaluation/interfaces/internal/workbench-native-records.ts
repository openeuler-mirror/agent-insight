import type { PinnedTrajectoryEvaluator } from './trajectory-custom-evaluators';
import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { EvaluationAsset, EvaluationValue, EvaluatorRef, EvaluatorResult } from '../evaluation-service';
import type { PendingTraceLink } from './experiment-trace-links';
import type { ExperimentCaseFailure } from '../experiment-management-service';
import type { ScoreExperimentCase, OrdinaryCaseExecution, ExperimentCase, ExperimentDeviceSelection, FrozenExperimentPlan } from '../experiment-service';
import type { WorkbenchAsset, WorkbenchExperimentDraft } from '../workbench-evaluation-service';

export interface WorkbenchCaseTemplate {
  id: string;
  input: string;
  expectedOutput: string;
}

export interface NativeWorkbenchCase extends WorkbenchCaseTemplate {
  recordedInput?: string;
  evaluationInputs?: Omit<ExperimentCase, 'id' | 'input' | 'recordedInput' | 'reference' | 'artifact' | 'traceId' | 'output'>;
  templateId: string;
  comparisonSide?: 'a' | 'b';
  comparisonVersion?: number;
  executionAttempt?: string;
  selection?: ScoreExperimentCase;
  artifact?: ArtifactRef;
  output?: EvaluationValue;
  runtimeTraceId?: string;
  progress?: OrdinaryCaseExecution;
  traceLink?: PendingTraceLink;
  sourceTrial?: ArtifactRef;
  state: 'pending' | 'completed' | 'failed' | 'cancelled';
  failure?: ExperimentCaseFailure;
  retryEvaluator?: EvaluatorRef;
  results: readonly EvaluatorResult[];
}

export interface NativeWorkbenchExperiment {
  traceReplay?: Pick<FrozenExperimentPlan, 'evaluatorSettings' | 'evaluatorDefaults'> & {
    ordinary: boolean;
    digest: string;
  };
  findings?: import('../workbench-evaluation-service').ExperimentFinding[];
  optimization?: import('../experiment-service').OptimizationRound;
  replayedDraft?: import('../experiment-service').OptimizationRound;
  id: string;
  asset: WorkbenchAsset;
  name: string;
  draft: WorkbenchExperimentDraft;
  dataset?: EvaluationAsset;
  templates: readonly WorkbenchCaseTemplate[];
  evaluators: readonly EvaluatorRef[];
  customEvaluatorSnapshots?: readonly PinnedTrajectoryEvaluator[];
  cases: readonly NativeWorkbenchCase[];
  createdAt: string;
  runId?: string;
  runningCaseIds?: readonly string[];
  cancelled?: boolean;
  deleted?: boolean;
  watch?: { since: string; cursor: string; dueAt: string };
  trigger?: { configId: string; description: string; timeoutMs: number };
  runtime?: { key: string; version: string; timeoutMs: number; deviceSelection?: ExperimentDeviceSelection } & (
    { files: Readonly<Record<string, string>> } |
    { comparisonFiles: Partial<Record<'a' | 'b', Readonly<Record<string, string>>>> }
  );
}

export interface WorkbenchClaim {
  ownerId: string;
  token: string;
  experiment: NativeWorkbenchExperiment;
}

export interface WorkbenchOperation {
  key: string;
  digest: string;
}

export interface TraceSkillReview {
  digest: string;
  experiment: import('../workbench-evaluation-service').WorkbenchExperiment;
}

export interface TraceSkillReviewRecords {
  list(context: WorkspaceContext, skillDigest: string, id?: string): Promise<TraceSkillReview[]>;
  save(context: WorkspaceContext, skillDigest: string, review: TraceSkillReview): Promise<void>;
}

export interface WorkbenchRecords {
  readonly traceReviews?: TraceSkillReviewRecords;
  operation<R>(context: WorkspaceContext, operation: WorkbenchOperation): Promise<R | undefined>;
  createExperiment(context: WorkspaceContext, experiment: NativeWorkbenchExperiment, operation: WorkbenchOperation): Promise<NativeWorkbenchExperiment>;
  listExperiments(context: WorkspaceContext, asset: WorkbenchAsset): Promise<readonly NativeWorkbenchExperiment[]>;
  getExperiment(context: WorkspaceContext, id: string): Promise<NativeWorkbenchExperiment>;
  changeExperiment<R>(context: WorkspaceContext, id: string, operation: WorkbenchOperation | undefined,
    update: (experiment: NativeWorkbenchExperiment) => { experiment: NativeWorkbenchExperiment; result: R }): Promise<R>;
  claim(context: WorkspaceContext, token: string): Promise<WorkbenchClaim | undefined>;
  renew(context: WorkspaceContext, claim: WorkbenchClaim): Promise<boolean>;
  checkpoint(context: WorkspaceContext, claim: WorkbenchClaim, update: (experiment: NativeWorkbenchExperiment) => NativeWorkbenchExperiment): Promise<boolean>;
  finish(context: WorkspaceContext, claim: WorkbenchClaim, update: (experiment: NativeWorkbenchExperiment) => NativeWorkbenchExperiment): Promise<void>;
}

export interface WorkbenchTransactionalRecords extends WorkbenchRecords {
  listCatalog(context: WorkspaceContext, ids?: readonly string[]): Promise<readonly NativeWorkbenchExperiment[]>;
}
