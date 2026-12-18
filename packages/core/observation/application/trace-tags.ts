import { indexedExecutionTrace, splitIndexedExecution } from './indexed-observation';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationService } from '../interfaces/trace-service';
import type { TraceTagExecutionLookup } from '../interfaces/internal/trace-tags';

export function traceTagExecutionLookup(observation: Pick<ObservationService, 'getTraceDetail'> & Partial<Pick<ObservationService, 'getTraceSpanPage'>>): TraceTagExecutionLookup {
  return async (context, executionId) => {
    const identity = splitIndexedExecution(executionId);
    if (!identity) return undefined;
    try {
      if (!observation.getTraceSpanPage) return await observation.getTraceDetail(context, identity.traceId, identity.spanId);
      const page = await observation.getTraceSpanPage(context, identity.traceId, {
        limit: 1, ...(identity.spanId && { focus: identity.spanId }),
      });
      return identity.spanId ? indexedExecutionTrace(page, identity.spanId) : page;
    } catch (error) {
      if (error instanceof ApplicationError && error.definition.code === 'TRACE_NOT_FOUND') return undefined;
      throw error;
    }
  };
}
