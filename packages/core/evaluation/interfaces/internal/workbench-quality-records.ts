import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { NativeStaticIssue } from './workbench-static-check';
import type { RetiredRepair, WorkbenchAsset, WorkbenchStaticOverview } from '../workbench-evaluation-service';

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

export interface WorkbenchQualityQuery {
  kind: StaticRecord['kind'];
  asset?: Omit<WorkbenchAsset, 'sessionId'>;
  limit: number;
}

export interface WorkbenchQualityRecords {
  get(context: WorkspaceContext, id: string): Promise<StaticRecord>;
  getRetiredRepair(context: WorkspaceContext, id: string): Promise<RetiredRepair | undefined>;
  list(context: WorkspaceContext, query: WorkbenchQualityQuery): Promise<StaticRecord[]>;
  findOperation(context: WorkspaceContext, kind: StaticRecord['kind'], key: string, digest: string):
    Promise<StaticRecord | undefined>;
  save(context: WorkspaceContext, entry: StaticRecord, key: string, digest: string):
    Promise<{ record: StaticRecord; reused: boolean }>;
}
