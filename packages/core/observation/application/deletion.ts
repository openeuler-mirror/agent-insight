import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservedExecution } from '../interfaces/observation-browser-service';
import type { ObservationService, ObservationSpan } from '../interfaces/trace-service';
import { observationError } from '../validation/observation-errors';

export interface TraceDeletion {
  traceId: string;
  spanIds?: readonly string[];
}

export function withoutDeletedSpans(spans: readonly ObservationSpan[], removed: ReadonlySet<string>): ObservationSpan[] {
  if (!removed.size) return [...spans];
  const children = new Map<string, string[]>();
  for (const span of spans) {
    if (!span.parentSpanId) continue;
    const group = children.get(span.parentSpanId) ?? [];
    group.push(span.spanId);
    children.set(span.parentSpanId, group);
  }
  const pending = [...removed];
  const excluded = new Set(pending);
  while (pending.length) {
    for (const child of children.get(pending.pop()!) ?? []) {
      if (excluded.has(child)) continue;
      excluded.add(child);
      pending.push(child);
    }
  }
  return spans.filter(span => !excluded.has(span.spanId));
}

export function createTraceDeletion(
  observation: Pick<ObservationService, 'getTraceDetail'>,
  remove: (context: WorkspaceContext, deletions: readonly TraceDeletion[]) => Promise<void>,
) {
  return async (context: WorkspaceContext, executions: readonly ObservedExecution[]) => {
    const selected = new Map<string, Set<string> | null>();
    for (const record of executions) {
      if (!record.traceId) continue;
      if (!record.isSubagent || !record.spanId) {
        selected.set(record.traceId, null);
      } else if (selected.get(record.traceId) !== null) {
        const spans = selected.get(record.traceId) ?? new Set();
        spans.add(record.spanId);
        selected.set(record.traceId, spans);
      }
    }
    if (!selected.size) throw observationError('OBSERVATION_RECORD_NOT_FOUND', 'not-found', 'Indexed execution not found.');
    const deletions: TraceDeletion[] = [];
    for (const [traceId, target] of selected) {
      if (target === null) deletions.push({ traceId });
      else {
        const detail = await observation.getTraceDetail(context, traceId);
        const kept = new Set(withoutDeletedSpans(detail.spans, target).map(span => span.spanId));
        const spanIds = detail.spans.filter(span => !kept.has(span.spanId)).map(span => span.spanId);
        if (spanIds.length) deletions.push({ traceId, spanIds });
      }
    }
    if (!deletions.length) throw observationError('OBSERVATION_RECORD_NOT_FOUND', 'not-found', 'Indexed execution not found.');
    await remove(context, deletions);
    return executions.length;
  };
}
