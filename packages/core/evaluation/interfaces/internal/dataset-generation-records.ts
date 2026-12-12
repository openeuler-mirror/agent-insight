import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { DatasetGenerationProgress, TraceDatasetGenerationConfig } from '../dataset-generation-service';
import type { DatasetWrite } from './dataset-persistence';

export interface DatasetGenerationRow {
  dataset_id: string;
  job_id: string;
  owner_id: string;
  status: 'queued' | 'running' | 'published' | 'failed' | 'deleted';
  stage: DatasetGenerationProgress['stage'];
  config_json: string;
  request_digest: string;
  source_json: string | null;
  summary_json: string | null;
  error_json: string | null;
  generated_count: number;
  deletion_id: string | null;
}

export interface DatasetGenerationLease {
  projectId: string;
  workspaceId: string;
  ownerId: string;
  id: string;
  token: string;
  leaseMs: number;
}

interface DatasetGenerationDeletion {
  deletionId: string;
  status: 'deleted';
}

export interface DatasetGenerationRecords {
  start(context: WorkspaceContext, config: TraceDatasetGenerationConfig, digest: string):
    Promise<{ datasetId: string; jobId: string }>;
  get(context: WorkspaceContext, id: string): Promise<DatasetGenerationRow>;
  exists(context: WorkspaceContext, id: string): Promise<boolean>;
  claim(context: WorkspaceContext, leaseMs: number):
    Promise<{ row: DatasetGenerationRow; lease: DatasetGenerationLease } | undefined>;
  checkpoint(context: WorkspaceContext, lease: DatasetGenerationLease, stage: DatasetGenerationProgress['stage'],
    source: string | undefined): Promise<boolean>;
  publish(context: WorkspaceContext, lease: DatasetGenerationLease, data: DatasetWrite,
    summary: NonNullable<DatasetGenerationProgress['summary']>): Promise<void>;
  fail(context: WorkspaceContext, lease: DatasetGenerationLease,
    error: NonNullable<DatasetGenerationProgress['error']>): Promise<void>;
  releaseSummary(context: WorkspaceContext, id: string): Promise<void>;
  remove(context: WorkspaceContext, id: string, activeOnly: boolean, revision?: string): Promise<DatasetGenerationDeletion>;
  readDeletion(context: WorkspaceContext, id: string): Promise<DatasetGenerationDeletion>;
}
