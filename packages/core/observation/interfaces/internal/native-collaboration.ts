import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationBrowserService } from '../observation-browser-service';
import type { ObservationTraceDetail } from '../trace-service';

export interface TeamEvidenceSource {
  load(context: WorkspaceContext, traceId: string): Promise<{ detail: ObservationTraceDetail; owner?: string }>;
  index: Pick<ObservationBrowserService, 'listExecutions'>;
}

export interface RelatedLogTrace {
  readonly direction: 'parent' | 'child';
  readonly trace: Pick<ObservationTraceDetail, 'traceId' | 'rootSpanId' | 'name' | 'spans'>;
}
