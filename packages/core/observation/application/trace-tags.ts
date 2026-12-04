import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationService, ObservationTraceSummary } from '../interfaces/trace-service';

export type TraceTagExecutionLookup = (context: WorkspaceContext, executionId: string) => Promise<ObservationTraceSummary | undefined>;

export function traceTagExecutionLookup(observation: Pick<ObservationService, 'getTraceDetail'> & Partial<Pick<ObservationService, 'getTraceSpanPage'>>): TraceTagExecutionLookup {
  return async (context, executionId) => {
    if (!/^[0-9a-f]{32}$/.test(executionId)) return undefined;
    try {
      return await (observation.getTraceSpanPage?.(context, executionId, { limit: 1 }) ?? observation.getTraceDetail(context, executionId));
    } catch (error) {
      if (error instanceof ApplicationError && error.definition.code === 'TRACE_NOT_FOUND') return undefined;
      throw error;
    }
  };
}
