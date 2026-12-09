import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { ReadSession, WriteSession } from '../../../foundation/storage/interfaces/transactional/session';

export type EvaluationTaskState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface EvaluationTaskRecord {
  id: string;
  kind: string;
  scopeKey: string;
  ownerId: string;
  state: EvaluationTaskState;
  input: unknown;
  view: unknown;
  result?: unknown;
  error?: ApiError;
  createdAt: string;
}

export interface EvaluationTaskAdmission {
  id: string;
  kind: string;
  scopeKey: string;
  key: string;
  fingerprint: string;
  serialKey?: string;
  previousId?: string | null;
  input: unknown;
  view: unknown;
}

export interface ClaimedEvaluationTask extends EvaluationTaskRecord {
  token: string;
}

export type EvaluationTaskOutcome = Pick<EvaluationTaskRecord, 'id' | 'scopeKey' | 'state' | 'view' | 'result' | 'error'>;

export interface EvaluationTaskRecords {
  enqueue(context: WorkspaceContext, request: EvaluationTaskAdmission): Promise<EvaluationTaskRecord>;
  replay(context: WorkspaceContext, operation: Pick<EvaluationTaskAdmission, 'kind' | 'key' | 'fingerprint'>): Promise<EvaluationTaskRecord | undefined>;
  read(context: WorkspaceContext, kind: string, id: string): Promise<EvaluationTaskRecord | undefined>;
  readOutcomes(context: WorkspaceContext, kind: string, ids: readonly string[]): Promise<EvaluationTaskOutcome[]>;
  list(context: WorkspaceContext, kind: string, scopeKey: string | undefined, limit: number, activeOnly?: boolean): Promise<EvaluationTaskRecord[]>;
  cancel(context: WorkspaceContext, kind: string, id: string, scopeKey?: string): Promise<EvaluationTaskRecord | undefined>;
  cancelLatest(context: WorkspaceContext, kind: string, scopeKey: string, serialKey: string, key: string): Promise<string>;
  cancelOwned(context: WorkspaceContext, kind: string): Promise<number>;
  claim(context: WorkspaceContext, kinds: readonly string[], leaseMs: number): Promise<ClaimedEvaluationTask | undefined>;
  renew(context: WorkspaceContext, task: ClaimedEvaluationTask, leaseMs: number): Promise<boolean>;
  finish(context: WorkspaceContext, task: ClaimedEvaluationTask, outcome: { result: unknown } | { error: ApiError }): Promise<boolean>;
}

export interface EvaluationTaskTransactionalRecords extends EvaluationTaskRecords {
  enqueueIn(db: WriteSession, context: WorkspaceContext, spec: EvaluationTaskAdmission): Promise<EvaluationTaskRecord>;
  finishIn(db: WriteSession, context: WorkspaceContext, task: ClaimedEvaluationTask,
    outcome: { result: unknown } | { error: ApiError }): Promise<boolean>;
  readIn(db: ReadSession, context: WorkspaceContext, kind: string, id: string): Promise<EvaluationTaskRecord | undefined>;
  appendView(context: WorkspaceContext, task: ClaimedEvaluationTask, event: unknown, limit: number): Promise<boolean>;
}
