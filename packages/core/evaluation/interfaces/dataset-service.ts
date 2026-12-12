import type { WorkspaceContext } from '../../foundation/common/context/call-context';

export type ManualDatasetKind = 'ideal_output' | 'trajectory' | 'reliability';
export type DatasetFieldType = 'text' | 'number' | 'boolean' | 'json';
export type DatasetValue = string | number | boolean | null | DatasetValue[] | { [key: string]: DatasetValue };

export interface DatasetField {
  key: string;
  label: string;
  type: DatasetFieldType;
}

export interface DatasetCase {
  id: string;
  input: string;
  expectedOutput: string;
  evaluationFocus: string;
  tags: string[];
  trajectory: string;
  rootCauses?: DatasetValue;
  rootCauseMeta?: DatasetValue;
  traceSource?: { taskId: string; traceId: string; revision: string; spanId?: string };
  values: Record<string, DatasetValue>;
}

export interface DatasetDocument {
  name: string;
  description: string;
  targetAgent: string;
  targetSkill: string;
  tags: string[];
  datasetKind: ManualDatasetKind;
  fields: DatasetField[];
  cases: DatasetCase[];
}

export interface DatasetDraft {
  name: string;
  description?: string;
  targetAgent?: string;
  targetSkill?: string;
  tags?: readonly string[];
  datasetKind?: ManualDatasetKind;
  fields?: readonly DatasetField[];
  cases?: readonly (Partial<DatasetCase> & Pick<DatasetCase, 'input'>)[];
}

export interface DatasetSummary extends Omit<DatasetDocument, 'fields' | 'cases'> {
  id: string;
  revision: string;
  digest: string;
  caseCount: number;
  createdAt: string;
  updatedAt: string;
  generationSource?: 'trace';
  generationStatus?: 'generating' | 'failed' | 'published';
  readOnly?: true;
}

export interface DatasetVersion extends DatasetSummary {
  fields: DatasetField[];
  cases: DatasetCase[];
}

export interface DatasetPage {
  items: readonly DatasetSummary[];
  nextCursor?: string;
}

export interface DatasetMetadata {
  name: string;
  description?: string;
}

export interface DatasetService {
  revisions?(context: WorkspaceContext, id: string): Promise<readonly string[]>;
  list(context: WorkspaceContext, input: { limit: number; cursor?: string; includeGeneration?: boolean }): Promise<DatasetPage>;
  get(context: WorkspaceContext, id: string, revision?: string): Promise<DatasetVersion>;
  create(context: WorkspaceContext, document: DatasetDraft, operationKey: string): Promise<DatasetVersion>;
  replace(context: WorkspaceContext, id: string, expectedRevision: string, document: DatasetDraft, operationKey: string): Promise<DatasetVersion>;
  replaceGeneratedMetadata(context: WorkspaceContext, id: string, expectedRevision: string, metadata: DatasetMetadata, key: string):
    Promise<DatasetVersion>;
  remove(context: WorkspaceContext, id: string, revision?: string): Promise<void>;
}

export interface DatasetDraftSnapshot {
  baseRevision: string;
  revision: string;
  content: DatasetDocument;
}

export interface DatasetDraftService {
  getDraft(context: WorkspaceContext, id: string): Promise<DatasetDraftSnapshot | null>;
  saveDraft(context: WorkspaceContext, id: string, baseRevision: string, expectedDraft: string, data: DatasetDraft, key: string):
    Promise<DatasetDraftSnapshot>;
  discardDraft(context: WorkspaceContext, id: string, expectedDraft: string): Promise<void>;
  publishDraft(context: WorkspaceContext, id: string, expectedDraft: string, key: string): Promise<DatasetVersion>;
}
