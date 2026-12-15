import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { DebugStatus } from '../execution-diagnosis-service';

export const caseDiagnosisJobPrefix = 'case-diagnosis-run-';

export type NativeDebugKind = 'debug' | 'skills' | 'workbench' | 'case-diagnosis' | 'trace-diagnosis' | 'diagnosis';
export type NativeDebugDocumentKind = 'match' | 'imported' | 'history';

export interface NativeDebugSubmission {
  subjectId?: string;
  key: string;
  digest: string;
  fingerprint: string;
  input: unknown;
  force?: boolean;
}

export interface NativeDebugHistoryOptions {
  replace?: boolean;
  key?: string;
  fingerprint?: string;
}

export interface NativeDebugJobSummary {
  id: string;
  status: DebugStatus;
  createdAt: string;
}

export interface StoredNativeDebugJob extends NativeDebugJobSummary {
  cursorAt: string;
  ownerId: string;
  subjectId: string;
  kind: NativeDebugKind;
  requestId: string;
  fingerprint: string;
  leaseToken: string | undefined;
  input: unknown;
  result: unknown;
  error: ApiError | undefined;
  startedAt: string | undefined;
  finishedAt: string | undefined;
}

export interface DiagnosisPageQuery {
  analyzerKeys: readonly string[];
  executionId?: string;
  limit: number;
  before?: { at: string; id: string };
}

export interface DiagnosisExecutionIndexBatch {
  from: string;
  to: string;
  revision: string;
  entries: readonly { key: string; id: string; revision: string; present: boolean }[];
}

export interface TraceDiagnosisRecords {
  executionIndexBatch(context: WorkspaceContext, limit: number): Promise<DiagnosisExecutionIndexBatch>;
  acknowledgeExecutionIndex(context: WorkspaceContext, from: string, to: string): Promise<void>;
  listDiagnosisRuns(context: WorkspaceContext, query: DiagnosisPageQuery): Promise<StoredNativeDebugJob[]>;
  deleteDiagnosisRuns(context: WorkspaceContext, entries: readonly { id: string; kind: NativeDebugKind }[]): Promise<{ deletedIds: readonly string[] }>;
  deleteRuns(context: WorkspaceContext, ids: readonly string[], kind?: NativeDebugKind): Promise<{ deletedIds: readonly string[] }>;
  listJobs(context: WorkspaceContext, kind: NativeDebugKind, subjectId?: string): Promise<StoredNativeDebugJob[]>;
  cancel(context: WorkspaceContext, kind: NativeDebugKind, id: string): Promise<boolean>;
  latest(context: WorkspaceContext, kind: NativeDebugKind, subjectId: string): Promise<StoredNativeDebugJob | undefined>;
  job(context: WorkspaceContext, kind: NativeDebugKind, id: string): Promise<StoredNativeDebugJob | undefined>;
  list(context: WorkspaceContext, kind: NativeDebugKind, subjectId: string): Promise<NativeDebugJobSummary[]>;
  previouslySubmitted(context: WorkspaceContext, kind: NativeDebugKind, key: string, digest: string): Promise<StoredNativeDebugJob | undefined>;
  submit(context: WorkspaceContext, kind: NativeDebugKind, data: NativeDebugSubmission): Promise<StoredNativeDebugJob>;
  clearReport(context: WorkspaceContext, subjectId: string): Promise<void>;
  claim(context: WorkspaceContext, kinds: NativeDebugKind[], leaseMs: number): Promise<StoredNativeDebugJob | undefined>;
  renew(context: WorkspaceContext, job: StoredNativeDebugJob, leaseMs: number): Promise<boolean>;
  progress(context: WorkspaceContext, job: StoredNativeDebugJob, progress: unknown): Promise<boolean>;
  settle(context: WorkspaceContext, job: StoredNativeDebugJob, result: unknown, error?: ApiError): Promise<boolean>;
  get<T>(context: WorkspaceContext, kind: NativeDebugDocumentKind, id: string): Promise<T | undefined>;
  save<T>(context: WorkspaceContext, kind: NativeDebugDocumentKind, id: string, subjectId: string, body: T,
    options?: NativeDebugHistoryOptions): Promise<T>;
  history<T>(context: WorkspaceContext, subjectId?: string, cursorId?: string): Promise<{ items: T[]; nextCursor: string | undefined }>;
  deleteHistory(context: WorkspaceContext, id: string): Promise<void>;
}
