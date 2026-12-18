import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { DatasetField, DatasetValue } from './dataset-service';
import type { EvaluationAsset, EvaluatorRef } from './evaluation-service';
import type { OwnedEvaluationStopService } from './trajectory-evaluation-service';

export interface TraceSource {
  readonly traceId: string;
  readonly revision?: string;
}

export interface TraceBackflowSource extends TraceSource {
  readonly spanId?: string;
}

export type ResolvedTraceBackflowSource = TraceBackflowSource & { readonly revision: string };

export interface TraceCaseDraft {
  readonly source: ResolvedTraceBackflowSource;
  readonly values: { readonly input: DatasetValue; readonly output: DatasetValue; readonly trace: DatasetValue };
  readonly warnings: readonly string[];
}

export type DatasetBackflowTarget =
  | { readonly mode: 'new'; readonly name: string; readonly description?: string; readonly fields: readonly DatasetField[] }
  | { readonly mode: 'existing'; readonly datasetId: string; readonly revision: string; readonly newFields?: readonly DatasetField[] };

export interface DatasetBackflowRequest {
  readonly target: DatasetBackflowTarget;
  readonly cases: readonly { readonly source: ResolvedTraceBackflowSource; readonly values: Readonly<Record<string, DatasetValue>> }[];
  readonly fieldMappings: readonly { readonly key: string; readonly source: 'input' | 'output' | 'trace' | 'none' }[];
}

export interface DatasetBackflowReceipt {
  readonly datasetId: string;
  readonly revision: string;
  readonly caseIds: readonly string[];
  readonly inserted: number;
  readonly skippedDuplicates: number;
  readonly addedFields: number;
}

export type SchedulerEvaluator = EvaluatorRef & { readonly config?: EvaluationAsset };

export type EvaluationJobSpec =
  | { readonly mode: 'trace_rejudge'; readonly trace: TraceSource }
  | ({
    readonly dataset: EvaluationAsset;
    readonly evaluators: readonly SchedulerEvaluator[];
  } & (
    | { readonly mode: 'score_only'; readonly evidence: readonly { readonly caseId: string; readonly evidence: { readonly traceId?: string; readonly artifact: EvaluationAsset } }[] }
    | { readonly mode: 'execute_then_score'; readonly executionTarget: string }
  ));

export type EvaluationJobState = 'queued' | 'running' | 'cancel_requested' | 'cancelled' | 'succeeded' | 'failed';

export interface EvaluationJobStatus {
  readonly id: string;
  readonly state: EvaluationJobState;
  readonly completedCases: number;
  readonly totalCases: number;
  readonly traceId?: string;
  readonly source: 'trace_rejudge' | 'direct';
  readonly error?: ApiError;
}

export type EvaluationJobResult = { readonly caseId: string; readonly evaluator: SchedulerEvaluator } & (
  | { readonly score: number; readonly minimum: number; readonly maximum: number; readonly evidence?: Readonly<Record<string, unknown>> }
  | { readonly error: ApiError }
);

export interface EvaluationRequestPage<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
}

export interface EvaluationPageQuery {
  readonly cursor?: string;
  readonly limit: number;
}

export interface EvaluationRequestService extends OwnedEvaluationStopService {
  prepareTraceDraft(context: WorkspaceContext, source: TraceBackflowSource): Promise<TraceCaseDraft>;
  saveBackflow(context: WorkspaceContext, input: DatasetBackflowRequest, key: string): Promise<DatasetBackflowReceipt>;
  importScores(context: WorkspaceContext, scores: Readonly<Record<string, number>>, key: string): Promise<{ readonly count: number }>;
  submit(context: WorkspaceContext, input: EvaluationJobSpec, key: string): Promise<{ readonly id: string }>;
  list(context: WorkspaceContext, query: { readonly traceId: string; readonly state: 'active' | 'all' }): Promise<EvaluationRequestPage<EvaluationJobStatus>>;
  get(context: WorkspaceContext, id: string): Promise<EvaluationJobStatus>;
  cancel(context: WorkspaceContext, id: string): Promise<{ readonly state: 'cancel_requested' | 'cancelled' | 'already_terminal' }>;
  results(context: WorkspaceContext, id: string, page: EvaluationPageQuery): Promise<EvaluationRequestPage<EvaluationJobResult>>;
  readRecord(context: WorkspaceContext, id: string): Promise<{ readonly evaluation: { readonly skillName: string | null; readonly version: number } }>;
}
