import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationTraceDetail } from '../../../observation/interfaces/trace-service';

export interface ExperimentComparisonTraceReader {
  (context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: true }):
    Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
}
