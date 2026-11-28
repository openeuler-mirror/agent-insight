import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOtlp, parseTraceImport } from '../../../../packages/core/observation/application/trace-input';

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
