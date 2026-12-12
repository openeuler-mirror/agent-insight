import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { Page } from '../../../foundation/common/shared-interfaces/pagination';
import type { ObservationDashboard, ObservedExecution, ObservedExecutionQuery, TraceFacetColumn, TraceFacetValue, TraceListStatistics, ObservationExecutionSetIndex } from '../observation-browser-service';

export type TraceBrowserFindQuery = Omit<ObservedExecutionQuery, 'limit' | 'cursor'> & {
  taskIds?: readonly string[];
  traceIds?: readonly string[];
};

export interface TraceBrowserIndex {
  readonly executionSets?: ObservationExecutionSetIndex;
  statistics(context: WorkspaceContext, query: ObservedExecutionQuery, includeFilterOptions?: boolean): Promise<TraceListStatistics>;
  facetValues(context: WorkspaceContext, query: ObservedExecutionQuery, column: TraceFacetColumn): Promise<readonly TraceFacetValue[]>;
  page(context: WorkspaceContext, query: ObservedExecutionQuery): Promise<Page<ObservedExecution>>;
  find(context: WorkspaceContext, query: TraceBrowserFindQuery): Promise<ObservedExecution[]>;
  dashboard(context: WorkspaceContext, query: { platform?: string; agentOwnership?: 'all' | 'system' | 'user' }, now: number):
    Promise<ObservationDashboard>;
}
