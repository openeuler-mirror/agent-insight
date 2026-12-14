import type { ObservationTraceDetail } from '../trace-service';

export interface RelatedLogTrace {
  readonly direction: 'parent' | 'child';
  readonly trace: Pick<ObservationTraceDetail, 'traceId' | 'rootSpanId' | 'name' | 'spans'>;
}
