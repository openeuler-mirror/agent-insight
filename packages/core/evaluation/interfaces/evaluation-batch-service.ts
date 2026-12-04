import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { EvaluationAsset, EvaluatorRef } from './evaluation-service';
import type { OwnedEvaluationStopService } from './trajectory-evaluation-service';

export const maxRecordedBatchText = 4096;

export type EvaluationBatchConfig = { readonly evaluators: readonly EvaluatorRef[] } & (
  | { readonly sourceMode: 'trace' }
  | { readonly sourceMode: 'dataset'; readonly dataset: EvaluationAsset; readonly executionTarget: string; readonly autoEval: boolean }
);

export interface RecordedTraceSelection {
  readonly traceId: string;
  readonly revision: string;
  readonly reference?: string;
}

export type EvaluationBatchCommand =
  | { readonly action: 'start' | 'retry-execute' | 'retry-evaluate'; readonly caseIds: readonly string[] }
  | { readonly action: 'evaluate'; readonly traces: readonly RecordedTraceSelection[] }
  | { readonly action: 'abort' };

export interface EvaluationBatchTask {
  readonly kind: 'batch';
  readonly id: string;
  readonly taskName: string;
  readonly createdAt: string;
  readonly config: EvaluationBatchConfig;
  readonly activeRun: { readonly id: string; readonly state: 'running' | 'evaluating' } | null;
}

export interface EvaluationBatchRow {
  readonly id: string;
  readonly input: string;
  readonly status: 'pending' | 'running' | 'executed' | 'evaluating' | 'pass' | 'fail';
  readonly score?: number;
  readonly traceId?: string;
  readonly canEvaluate?: boolean;
  readonly error?: { readonly code: string; readonly message: string; readonly errorId: string };
}

export interface EvaluationBatchService extends OwnedEvaluationStopService {
  list(context: WorkspaceContext): Promise<readonly EvaluationBatchTask[]>;
  create(context: WorkspaceContext, taskName: string, config: EvaluationBatchConfig, key: string): Promise<EvaluationBatchTask>;
  read(context: WorkspaceContext, id: string): Promise<EvaluationBatchTask & { readonly rows: readonly EvaluationBatchRow[] }>;
  rename(context: WorkspaceContext, id: string, taskName: string): Promise<EvaluationBatchTask>;
  run(context: WorkspaceContext, id: string, command: EvaluationBatchCommand, key: string): Promise<{
    readonly id: string; readonly state: 'queued' | 'running' | 'cancelled';
  }>;
}
