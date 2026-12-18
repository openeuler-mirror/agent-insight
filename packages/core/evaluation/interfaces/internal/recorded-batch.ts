import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type {
  EvaluationBatchConfig, EvaluationBatchRow, EvaluationBatchService, EvaluationBatchTask,
  RecordedTraceSelection,
} from '../evaluation-batch-service';
import type { EvaluatorResult } from '../evaluation-service';

export type RunReceipt = Awaited<ReturnType<EvaluationBatchService['run']>>;

export interface BatchDatasetCase {
  readonly caseId: string;
  readonly input: string;
  readonly reference: string;
  readonly runtimeVersion: string;
  readonly referencePoints?: readonly string[];
}

export type BatchSource = RecordedTraceSelection | BatchDatasetCase;

export interface BatchExecution {
  readonly output: ArtifactRef;
  readonly traceArtifact?: ArtifactRef;
  readonly traceId?: string;
}

export interface BatchWorkItem {
  readonly source: BatchSource;
  readonly execution?: BatchExecution;
}

export interface BatchWork {
  readonly kind: 'evaluate' | 'execute';
  readonly items: readonly BatchWorkItem[];
}

export interface SavedBatchRow extends BatchWorkItem {
  readonly row: EvaluationBatchRow;
  readonly evaluations?: readonly EvaluatorResult[];
}

export interface RecordedBatchSnapshot {
  readonly task: EvaluationBatchTask;
  readonly rows: readonly SavedBatchRow[];
  readonly work?: BatchWork;
}

export interface ClaimedRecordedBatch {
  readonly ownerId: string;
  readonly batchId: string;
  readonly runId: string;
  readonly config: EvaluationBatchConfig;
  readonly work: BatchWork;
}

export type BatchCommand = { cancel: true } | { runId: string; sources: readonly RecordedTraceSelection[] } |
  { runId: string; selection: { action: 'start' | 'retry-execute' | 'retry-evaluate'; caseIds: readonly string[] } };

export interface RecordedBatchRepository {
  findCreate(context: WorkspaceContext, key: string, digest: string): Promise<EvaluationBatchTask | undefined>;
  create(context: WorkspaceContext, task: EvaluationBatchTask, key: string, digest: string, rows: readonly SavedBatchRow[]): Promise<EvaluationBatchTask>;
  list(context: WorkspaceContext): Promise<readonly RecordedBatchSnapshot[]>;
  read(context: WorkspaceContext, id: string): Promise<RecordedBatchSnapshot | undefined>;
  rename(context: WorkspaceContext, id: string, name: string): Promise<RecordedBatchSnapshot | undefined>;
  command(context: WorkspaceContext, id: string, key: string, digest: string, command: BatchCommand): Promise<RunReceipt>;
  cancelOwned(context: WorkspaceContext): Promise<{ abortedBatchRuns: number; resetCases: number }>;
  claim(context: WorkspaceContext, token: string, leaseMs: number): Promise<ClaimedRecordedBatch | undefined>;
  renew(context: WorkspaceContext, claim: ClaimedRecordedBatch, token: string, leaseMs: number): Promise<boolean>;
  saveProgress(context: WorkspaceContext, claim: ClaimedRecordedBatch, token: string, remaining: BatchWork, row?: SavedBatchRow): Promise<boolean>;
}
