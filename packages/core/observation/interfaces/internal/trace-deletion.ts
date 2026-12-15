import type { WorkspaceContext } from '../../../foundation/common/context/call-context';

export interface TraceDeletion {
  traceId: string;
  spanIds?: readonly string[];
}

export type RemoveTraceRecords = (context: WorkspaceContext, deletions: readonly TraceDeletion[]) => Promise<void>;

export interface TraceDeletionRecords {
  remove: RemoveTraceRecords;
  workOnce(context: WorkspaceContext): Promise<boolean>;
}
