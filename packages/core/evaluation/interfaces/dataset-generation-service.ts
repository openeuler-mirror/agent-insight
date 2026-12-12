import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DatasetService } from './dataset-service';

export interface GenerationWindow {
  readonly from?: string;
  readonly to?: string;
}

export interface TraceDatasetGenerationConfig extends Required<GenerationWindow> {
  readonly name: string;
  readonly description: string;
  readonly platform: string;
  readonly agentKey: string;
  readonly limit: number;
  readonly requestId: string;
}

export interface TraceDatasetGenerationOptions {
  readonly platforms: readonly { id: string; label: string }[];
  readonly agents: readonly { agentKey: string; name: string; traceCount: number }[];
}

export interface DatasetGenerationProgress {
  readonly datasetId: string;
  readonly jobId: string | null;
  readonly status: 'generating' | 'failed' | 'published';
  readonly stage: 'queued' | 'read' | 'dedup' | 'stratify' | 'sample' | 'convert' | 'save' | 'complete' | 'failed';
  readonly stageIndex: number;
  readonly totalStages: number;
  readonly generatedCount: number;
  readonly summary: {
    readonly version: 1;
    readonly sourceTraces: number;
    readonly retainedTraces: number;
    readonly candidateCount: number;
    readonly duplicateCount: number;
    readonly sampledOutCount: number | null;
    readonly exclusions: readonly { code: string; traceCount: number; turnCount: number }[];
  } | null;
  readonly error: { readonly code: string; readonly message: string; readonly requestId: string; readonly errorId: string } | null;
  readonly generationConfig: TraceDatasetGenerationConfig | null;
  readonly canCancel: boolean;
  readonly canReturn: boolean;
  readonly canFinish: boolean;
}

export interface DatasetDeletion {
  readonly deletionId: string;
  readonly status: 'deleting' | 'deleted';
}

export interface TraceDatasetGenerationService {
  readonly datasets: DatasetService;
  options(context: WorkspaceContext, window: GenerationWindow, platform?: string): Promise<TraceDatasetGenerationOptions>;
  start(context: WorkspaceContext, config: TraceDatasetGenerationConfig): Promise<{ readonly datasetId: string; readonly jobId: string }>;
  progress(context: WorkspaceContext, datasetId: string): Promise<DatasetGenerationProgress>;
  releaseSummary(context: WorkspaceContext, datasetId: string): Promise<void>;
  cancel(context: WorkspaceContext, datasetId: string): Promise<DatasetDeletion | undefined>;
  delete(context: WorkspaceContext, datasetId: string, revision?: string): Promise<DatasetDeletion | undefined>;
  readDeletion(context: WorkspaceContext, id: string): Promise<DatasetDeletion>;
  recognizesDataset(context: WorkspaceContext, id: string): boolean | Promise<boolean>;
}
