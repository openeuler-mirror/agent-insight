import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { BenchmarkFaultMode } from '../benchmark-service';
import type { DatasetDocument, DatasetDraftSnapshot, DatasetSummary, DatasetVersion } from '../dataset-service';

export interface DatasetWrite {
  id: string;
  digest: string;
  document: DatasetDocument;
  timestamp: string;
  operationKey: string;
}

export interface DatasetPersistence {
  resolveVersionAlias?(context: WorkspaceContext, id: string, version: string): Promise<Pick<DatasetVersion, 'id' | 'revision' | 'digest'> | undefined>;
  revisions?(context: WorkspaceContext, id: string): Promise<readonly string[]>;
  list(context: WorkspaceContext, cursor: string, limit: number, includeGeneration?: boolean): Promise<readonly DatasetSummary[]>;
  get(context: WorkspaceContext, id: string, revision?: string): Promise<DatasetVersion | undefined>;
  create(context: WorkspaceContext, input: DatasetWrite): Promise<DatasetVersion>;
  replace(context: WorkspaceContext, input: DatasetWrite & { expectedRevision: string; generatedMetadata?: true }): Promise<DatasetVersion>;
  remove(context: WorkspaceContext, id: string, revision?: string): Promise<boolean>;
  drafts?: {
    get(context: WorkspaceContext, id: string): Promise<DatasetDraftSnapshot | null>;
    save(context: WorkspaceContext, draft: DatasetWrite, baseRevision: string, expectedDraft: string): Promise<DatasetDraftSnapshot>;
    discard(context: WorkspaceContext, id: string, expectedDraft: string): Promise<void>;
    publish(context: WorkspaceContext, id: string, expectedDraft: string, key: string): Promise<DatasetVersion>;
  };
}

export interface DatasetServiceOptions {
  maxDocumentBytes?: number;
  listFaultModes?(context: WorkspaceContext): Promise<readonly BenchmarkFaultMode[] | undefined>;
}
