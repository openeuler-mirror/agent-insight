import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationService, ObservationTraceDetail } from '../../../observation/interfaces/trace-service';

export interface ObservationReader extends Pick<ObservationService, 'getTraceDetail'> {
  listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: true }):
    Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
}
