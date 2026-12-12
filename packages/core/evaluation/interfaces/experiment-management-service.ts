import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TraceEvidence } from '../../observation/interfaces/trace-service';
import type { ExperimentManagedResult } from './experiment-feedback-service';
import type { ExperimentRetryState } from './experiment-retry-service';
import type { ExperimentState, FrozenExperimentPlan, OrdinaryCaseExecution, ScoreExperimentCase } from './experiment-service';

export interface ExperimentCaseQuery {
  readonly limit: number;
  readonly cursor?: string;
  readonly page?: number;
  readonly focusCaseId?: string;
}

export interface ExperimentCasePageInfo {
  readonly caseTotal?: number;
  readonly casePage?: number;
  readonly nextCursor?: string;
}

export interface ExperimentCaseFailure {
  readonly code: string;
  readonly message?: string;
  readonly errorId?: string;
}

export interface ManagedExperiment extends ExperimentCasePageInfo {
  readonly id: string;
  readonly name: string;
  readonly watchMode: boolean;
  readonly cases: readonly {
    readonly id: string;
    readonly input: string;
    readonly expectedOutput?: string;
    readonly actualOutput?: string;
    readonly traceId?: string;
    readonly traceRevision?: string;
    readonly executionSpanId?: string;
    readonly comparisonSide?: 'a' | 'b';
    readonly comparisonCaseId?: string;
    readonly state: Exclude<ExperimentState, 'draft'>;
    readonly retry?: ExperimentRetryState;
    readonly progress?: OrdinaryCaseExecution;
    readonly notStarted?: boolean;
    readonly failure?: ExperimentCaseFailure;
  }[];
  readonly results: readonly (ExperimentManagedResult & { readonly provisional?: true })[];
}

export interface ExperimentManagementReader {
  readPinnedCaseTrace?(context: WorkspaceContext, id: string, caseId: string):
    Promise<(TraceEvidence & { readonly interactionCount: number }) | undefined>;
  readCases(context: WorkspaceContext, id: string, caseId?: string, page?: ExperimentCaseQuery): Promise<ManagedExperiment>;
}

export type AppendExperimentCase = ScoreExperimentCase;

export interface ExperimentCaseManagement {
  appendCases(context: CallContext, id: string, input: readonly AppendExperimentCase[], key: string): Promise<{
    readonly added: number; readonly reused: number; readonly evaluating: boolean;
  }>;
  rescan(context: CallContext, id: string, key: string): Promise<{ readonly added: number; readonly reused: number }>;
  retryResult(context: CallContext, id: string, resultId: string, key: string): Promise<{ readonly id: string; readonly state: 'queued' }>;
  deleteExperiment(context: CallContext, id: string): Promise<{ readonly deleted: true; readonly cancellationPending: boolean }>;
  listPendingCancellations(context: CallContext, options: {
    readonly limit: number; readonly cursor?: string;
  }): Promise<{ readonly items: readonly {
    readonly id: string; readonly experimentId: string; readonly state: 'pending'; readonly updatedAt: string;
    readonly experimentDeleted?: boolean;
  }[]; readonly nextCursor?: string }>;
}


export interface ManagedExperimentMutationService {
  readPlan(context: WorkspaceContext, id: string): Promise<FrozenExperimentPlan>;
  append(context: WorkspaceContext, id: string, input: readonly AppendExperimentCase[], key: string):
    ReturnType<ExperimentCaseManagement['appendCases']>;
  rescan(context: WorkspaceContext, id: string, key: string): ReturnType<ExperimentCaseManagement['appendCases']>;
  remove(context: WorkspaceContext, id: string): ReturnType<ExperimentCaseManagement['deleteExperiment']>;
  removeCase(context: WorkspaceContext, id: string, caseId: string): Promise<{ readonly deleted: true; readonly experimentDeleted: boolean }>;
  listPending(context: WorkspaceContext, page: { readonly cursor?: string; readonly limit: number }):
    ReturnType<ExperimentCaseManagement['listPendingCancellations']>;
}
