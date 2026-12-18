import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationTraceDetail } from '../../../observation/interfaces/trace-service';
import type { ObservationExecutionProjection } from '../../../observation/interfaces/observation-browser-service';
import type { DatasetService } from '../dataset-service';
import type { EvaluatorRegistry } from '../evaluation-service';
import type { ExperimentCaseManagement } from '../experiment-management-service';
import type { CaseResult, ExperimentCase, ExperimentState, FrozenExperimentPlan, ScoreExperimentCase } from '../experiment-service';
import type { ExperimentEvidence, ExperimentServiceDependencies } from './experiments';
import type { CustomExperimentEvaluators } from './trajectory-custom-evaluators';

export type Page = { cursor?: string; limit: number };

export type Result = { added: number; reused: number; evaluating: boolean };

export type ManagedExperimentSnapshot = {
  revision: string;
  state: ExperimentState;
  createdAt: string;
  plan: FrozenExperimentPlan;
  results: readonly CaseResult[];
};

export type Addition = { selection: ScoreExperimentCase; frozen: ExperimentCase; results: readonly CaseResult[] };

export interface ManagedExperimentMutationsRepository {
  read(context: WorkspaceContext, id: string): Promise<ManagedExperimentSnapshot>;
  replay(context: WorkspaceContext, id: string, key: string, fingerprint: string): Promise<Result | undefined>;
  append(context: WorkspaceContext, id: string, key: string, fingerprint: string, revision: string, state: ExperimentState,
    additions: readonly Addition[], reused: number): Promise<Result>;
  remove(context: WorkspaceContext, id: string): Promise<{ deleted: true; cancellationPending: boolean }>;
  removeCase(context: WorkspaceContext, id: string, caseId: string): Promise<{ deleted: true; experimentDeleted: boolean }>;
  listPending(context: WorkspaceContext, page: Page): ReturnType<ExperimentCaseManagement['listPendingCancellations']>;
}

export interface ManagedExperimentMutationDependencies extends Pick<ExperimentServiceDependencies, 'readTraceSources'> {
  records: ManagedExperimentMutationsRepository;
  datasets: Pick<DatasetService, 'get'>;
  observation: {
    getTraceDetail(context: WorkspaceContext, id: string, executionSpanId?: string): Promise<ObservationTraceDetail>;
    listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: boolean }):
      Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
  };
  projection: Pick<ObservationExecutionProjection, 'summarize'>;
  evidence: ExperimentEvidence;
  evaluators: EvaluatorRegistry;
  customEvaluators?: CustomExperimentEvaluators;
}
