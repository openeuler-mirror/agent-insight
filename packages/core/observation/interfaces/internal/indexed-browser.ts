import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservationBrowserService, ObservedExecution } from '../observation-browser-service';
import type { ObservationRasService } from '../observation-ras-service';
import type { ExecutionTag, ObservationService, ObservationTraceDetail, TraceTagService } from '../trace-service';
import type { ExecutionAnnotation, ExecutionAnnotationStore, ExecutionCorrectionOutcome } from './execution-annotations';
import type { TraceBrowserIndex } from './trace-browser-index';

type IndexedReader = Pick<ObservationService, 'getTraceDetail' | 'getNativeCollaboration'> & {
  listIndexedTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number }): Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
};

export interface IndexedObservationBrowserOptions {
  browserIndex?: TraceBrowserIndex;
  observation: IndexedReader;
  traceTags: TraceTagService;
  readBindings: (context: WorkspaceContext, traceIds: readonly string[]) => Promise<ReadonlyMap<string, readonly ExecutionTag[]>>;
  now?: () => number;
  ras?: Pick<ObservationRasService, 'summarizeTasks'>;
  annotations?: ExecutionAnnotationStore;
  saveFinalResult?: (context: WorkspaceContext, execution: ObservedExecution, result: string) => Promise<ExecutionAnnotation>;
  readCorrections?: (context: WorkspaceContext, ids: readonly string[]) => Promise<ReadonlyMap<string, ExecutionCorrectionOutcome>>;
  removeExecutions?: (context: WorkspaceContext, rows: readonly ObservedExecution[]) => Promise<number>;
}

export interface IndexedObservationBrowser extends ObservationBrowserService {
  findByTaskIds(context: WorkspaceContext, taskIds: readonly string[]): Promise<ReadonlyMap<string, ObservedExecution>>;
  findUniqueByTaskIds(context: WorkspaceContext, taskIds: readonly string[]): Promise<ReadonlyMap<string, ObservedExecution | null>>;
}
