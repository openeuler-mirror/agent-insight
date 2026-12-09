import type { WorkspaceContext } from '../../../foundation/common/context/call-context';

export interface TraceVisibilityCheckpoint {
  readonly generation: string;
  readonly epoch: string;
}

export interface TraceVisibilityReader {
  current(context: WorkspaceContext): Promise<TraceVisibilityCheckpoint | undefined>;
  isCurrent(context: WorkspaceContext, checkpoint: TraceVisibilityCheckpoint): Promise<boolean>;
}

export interface TraceVisibilityProjection extends TraceVisibilityReader {
  workOnce(context: WorkspaceContext): Promise<boolean>;
  backfill(context: WorkspaceContext): Promise<void>;
}
