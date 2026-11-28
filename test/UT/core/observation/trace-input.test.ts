import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOtlp, parseTraceImport } from '../../../../packages/core/observation/application/trace-input';
import { serializeTraceBundle } from '../../../../packages/core/observation/application/trace-bundle';

const span = {
  traceId: '1'.repeat(32), spanId: '2'.repeat(16), parentSpanId: '3'.repeat(16),
  name: 'Invoke tool', startTimeUnixNano: '1794441600000000000', endTimeUnixNano: '1794441600150000000',
  attributes: [{ key: 'count', value: { intValue: '9007199254740993' } }],
};
function packet(spans: unknown[]) {
  return { resourceSpans: [{ scopeSpans: [{ spans }] }] };
}

test('OTLP JSON preserves parent relationship, nanoseconds and large integers', () => {
  const [first] = parseOtlp(packet([span]));
  assert.equal(first.parentSpanId, span.parentSpanId);
  assert.equal(first.startTimeUnixNano, span.startTimeUnixNano);
  assert.equal(first.attributes.count, '9007199254740993');
});

test('rejects a packet containing an invalid span before persisting it', () => {
  assert.throws(() => parseOtlp(packet([span, { ...span, spanId: '0000000000000000' }])));
});

test('import validates the root before generating persistable spans', () => {
  const value = { format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'root',
    executions: [{ execution: { id: 'root', taskId: 'task', query: 'ask', timestamp: '2026-11-12T00:00:00.000Z' } }] };
  const result = parseTraceImport(value, 'seed');
  assert.equal(result.spans.length, 1);
  assert.equal(result.spans[0].traceId, result.summary.rootExecutionId);
  assert.throws(() => parseTraceImport({ ...value, rootExecutionId: 'missing' }, 'seed'));
});

test('deduplicates matching spans in one receipt and rejects conflicting copies', () => {
  assert.equal(parseOtlp(packet([span, span])).length, 1);
  assert.throws(() => parseOtlp(packet([span, { ...span, name: 'another operation' }])), /Conflicting copies/);
});

test('round trips a published Trace snapshot with exact span fields and a new trace ID', () => {
  const spans = parseOtlp(packet([span, {
    ...span, spanId: span.parentSpanId, parentSpanId: undefined, name: 'Root',
  }]));
  spans[0] = { ...spans[0], attributes: { ...spans[0].attributes, args: ['string', { query: '定位问题', enabled: true }, null] } };
  const bundle = JSON.parse(new TextDecoder().decode(serializeTraceBundle(span.traceId, spans)));
  assert.equal(bundle.version, 2);
  const restored = parseTraceImport(bundle, 'archive');
  assert.notEqual(restored.summary.rootExecutionId, span.traceId);
  assert.equal(restored.summary.spanCount, 2);
  assert.deepEqual(restored.spans, spans.map(value => ({ ...value, traceId: restored.summary.rootExecutionId })));
  assert.equal(parseTraceImport(bundle, 'archive').summary.rootExecutionId, restored.summary.rootExecutionId);
});

test('normalized import rejects mixed traces, duplicate span IDs and invalid timings', () => {
  const spans = parseOtlp(packet([span]));
  const bundle = { format: 'agent-insight.trace-bundle', version: 2, traceId: span.traceId, spans };
  assert.equal(parseTraceImport(bundle, 'archive').spans[0].parentSpanId, span.parentSpanId);
  assert.throws(() => parseTraceImport({ ...bundle, spans: [{ ...spans[0], traceId: '4'.repeat(32) }] }, 'archive'));
  assert.throws(() => parseTraceImport({ ...bundle, spans: [spans[0], spans[0]] }, 'archive'));
  assert.throws(() => parseTraceImport({ ...bundle, spans: [{ ...spans[0], endTimeUnixNano: '42' }] }, 'archive'));
});
