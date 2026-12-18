import type { ExperimentCaseFailure, ExperimentCasePageInfo, ExperimentCaseQuery } from './experiment-management-service';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { EvaluationAsset, EvaluatorResult } from './evaluation-service';
import type { ExperimentReport, ExperimentState } from './experiment-service';
import type { OwnedEvaluationStopService, TrajectoryDraft, TrajectoryInput, TrajectoryResult, TrajectoryResultQuery, TrajectoryRunList, TrajectoryRunQuery } from './trajectory-evaluation-service';

export type TrajectoryExperimentInput =
  | Extract<TrajectoryInput, { mode: 'traces' }>
  | { readonly mode: 'empty' }
  | { readonly mode: 'pairs'; readonly dataset: EvaluationAsset; readonly pairs: readonly { readonly caseId: string; readonly taskId: string }[] };

export interface TrajectoryExperimentDraft extends Omit<TrajectoryDraft, 'evaluatorRunId' | 'input'> {
  readonly experimentId?: string;
  readonly input: TrajectoryExperimentInput;
}

export type TrajectoryExperimentResult = TrajectoryResult & { readonly caseId: string };
export type TrajectoryExperimentQuery = Pick<TrajectoryResultQuery, 'runId' | 'taskId' | 'executionId' | 'limit'>;

export interface TrajectoryExperimentCases extends ExperimentCasePageInfo {
  readonly id: string;
  readonly name: string;
  readonly watchMode: false;
  readonly cases: readonly {
    readonly id: string;
    readonly input: string;
    readonly actualOutput?: string;
    readonly traceId?: string;
    readonly state: Exclude<ExperimentState, 'draft'>;
    readonly failure?: ExperimentCaseFailure;
  }[];
  readonly results: readonly (EvaluatorResult & {
    readonly id: string;
    readonly traceId?: string;
    readonly humanScore: null;
    readonly humanReason: null;
    readonly humanBy: null;
    readonly humanAt: null;
  })[];
}

export interface TrajectoryExperimentService extends OwnedEvaluationStopService {
  listRuns(context: CallContext, query: TrajectoryRunQuery): Promise<TrajectoryRunList>;
  listResults(context: CallContext, query: TrajectoryExperimentQuery): Promise<{ readonly results: readonly TrajectoryExperimentResult[] }>;
  submit(context: CallContext, input: TrajectoryExperimentDraft, key: string): Promise<{ readonly success: true; readonly experimentId: string }>;
  report(context: CallContext, id: string): Promise<ExperimentReport>;
  readCases(context: CallContext, id: string, caseId?: string, page?: ExperimentCaseQuery): Promise<TrajectoryExperimentCases>;
  cancel(context: CallContext, id: string): Promise<ExperimentReport>;
  retryCase(context: CallContext, id: string, caseId: string, key: string): Promise<{ readonly id: string; readonly state: 'queued' }>;
  deleteCase(context: CallContext, id: string, caseId: string): Promise<{ readonly deleted: true; readonly experimentDeleted: boolean }>;
  deleteRun(context: CallContext, id: string): Promise<{ readonly deleted: true; readonly cancellationPending: boolean }>;
}
