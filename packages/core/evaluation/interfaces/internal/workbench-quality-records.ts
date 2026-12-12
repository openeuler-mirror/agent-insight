import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { SkillFiles } from '../../../optimization/interfaces/skill-optimization-service';
import type { NativeStaticIssue } from './workbench-static-check';
import type { RepairProgress, WorkbenchAsset, WorkbenchRepairRetest, WorkbenchStaticOverview } from '../workbench-evaluation-service';

export interface StaticRecord {
  kind: 'static';
  id: string;
  asset: WorkbenchAsset;
  createdAt: string;
  contentHash: string;
  modelRevision?: string;
  overview: WorkbenchStaticOverview;
  issues: NativeStaticIssue[];
}

export interface RepairRecord {
  kind: 'repair';
  id: string;
  asset: WorkbenchAsset & { sessionId: string };
  createdAt: string;
  contentHash: string;
  evaluationId: string;
  status: 'queued' | 'running' | 'pending_retest' | 'retest_passed' | 'retest_failed' | 'publishing'
    | 'published' | 'abandoned' | 'optimization_cancelled' | 'optimization_failed';
  updatedAt: string;
  issues: NativeStaticIssue[];
  sourceScores: { structure: number; security: number };
  sourceModel?: { revision: string; scores: Record<string, number> };
  baselineFiles: SkillFiles;
  progress?: RepairProgress;
  candidate?: { files: SkillFiles; summary: string; resolvedIssueIds: string[] };
  retest?: WorkbenchRepairRetest;
  publishedVersion?: number;
  error?: ApiError;
}

export type WorkbenchQualityEntry = StaticRecord | RepairRecord;

export interface WorkbenchQualityQuery {
  kind: WorkbenchQualityEntry['kind'];
  asset?: Omit<WorkbenchAsset, 'sessionId'>;
  sessionId?: string;
  limit: number;
}

export interface WorkbenchQualityRecords {
  get(context: WorkspaceContext, id: string): Promise<WorkbenchQualityEntry>;
  list(context: WorkspaceContext, query: WorkbenchQualityQuery): Promise<WorkbenchQualityEntry[]>;
  findOperation(context: WorkspaceContext, kind: WorkbenchQualityEntry['kind'], key: string, digest: string):
    Promise<WorkbenchQualityEntry | undefined>;
  save(context: WorkspaceContext, entry: WorkbenchQualityEntry, key: string, digest: string):
    Promise<{ record: WorkbenchQualityEntry; reused: boolean }>;
  change(context: WorkspaceContext, id: string, transform: (prior: RepairRecord) => RepairRecord): Promise<RepairRecord>;
  claim(context: WorkspaceContext, leaseMs: number):
    Promise<{ context: WorkspaceContext; token: string; record: RepairRecord } | undefined>;
  renew(context: WorkspaceContext, id: string, token: string, leaseMs: number): Promise<boolean>;
  checkpoint(context: WorkspaceContext, entry: RepairRecord, token: string): Promise<boolean>;
  finish(context: WorkspaceContext, entry: RepairRecord, token: string): Promise<boolean>;
}
