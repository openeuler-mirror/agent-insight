import type { ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { DatasetValue } from '../interfaces/dataset-service';
import type { TraceCaseDraft } from '../interfaces/evaluation-requests-service';

export function traceValues(trace: ObservationTraceDetail): TraceCaseDraft['values'] {
  const spans = trace.spans;
  const root = spans.find(item => item.spanId === trace.rootSpanId);
  const input = root?.attributes.input ?? root?.attributes.query ?? root?.attributes['input.value'] ?? spans.find(item => item.attributes.role === 'user')?.attributes.content ?? trace.name;
  const lastOutput = [...spans].reverse().find(item => item.attributes.output !== undefined || item.attributes['output.value'] !== undefined);
  const output = root?.attributes.output ?? root?.attributes.finalResult ?? root?.attributes['output.value'] ?? lastOutput?.attributes.output ?? lastOutput?.attributes['output.value'] ??
    [...spans].reverse().find(item => item.attributes.role === 'assistant')?.attributes.content ?? null;
  return { input: input as DatasetValue, output: output as DatasetValue,
    trace: spans.map(({ spanId, parentSpanId, name, attributes }) =>
      ({ spanId, name, ...(parentSpanId && { parentSpanId }), attributes: attributes as Record<string, DatasetValue> })) };
}
