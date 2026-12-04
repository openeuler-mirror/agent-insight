import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { Writer } from 'protobufjs';
import { parseObservedLogs, parseObservedMetrics } from '../../../../packages/core/observation/validation/observation-telemetry-input';
import { decodeOtlpWire } from '../../../../packages/core/observation/adapters/otlp-wire';

test('decodes gzipped OTLP Protobuf log records with log-to-trace identifiers', () => {
  const traceId = 'a1'.repeat(16);
  const spanId = 'b2'.repeat(8);
  const log = Writer.create()
    .uint32(9).fixed64('1764547200123456789')
    .uint32(16).int32(9)
    .uint32(42).fork().uint32(10).string('tool finished').ldelim()
    .uint32(74).bytes(Buffer.from(traceId, 'hex'))
    .uint32(82).bytes(Buffer.from(spanId, 'hex'))
    .uint32(98).string('agent.tool.completed').finish();
  const body = Writer.create().uint32(10).fork()
    .uint32(18).fork().uint32(18).bytes(log).ldelim().ldelim().finish();
  const [record] = parseObservedLogs(decodeOtlpWire(gzipSync(body), 'logs', {
    media: 'protobuf', compression: 'gzip', maxBytes: 4096,
  }));
  assert.equal(record.payload.timeUnixNano, '1764547200123456789');
  assert.equal(record.payload.severityNumber, 9);
  assert.deepEqual(record.payload.body, { stringValue: 'tool finished' });
  assert.equal(record.payload.traceId, traceId);
  assert.equal(record.payload.spanId, spanId);
  assert.equal(record.payload.eventName, 'agent.tool.completed');
});

test('decodes OTLP Protobuf metrics with numeric aggregation temporality and hex exemplar identifiers', () => {
  const traceId = 'a1'.repeat(16);
  const spanId = 'b2'.repeat(8);
  const exemplar = Writer.create()
    .uint32(25).double(Infinity)
    .uint32(34).bytes(Buffer.from(spanId, 'hex'))
    .uint32(42).bytes(Buffer.from(traceId, 'hex')).finish();
  const metric = Writer.create().uint32(10).string('tool.invocations')
    .uint32(58).fork()
    .uint32(10).fork().uint32(42).bytes(exemplar).ldelim()
    .uint32(16).int32(2).ldelim().finish();
  const body = Writer.create().uint32(10).fork()
    .uint32(18).fork().uint32(18).bytes(metric).ldelim().ldelim().finish();
  const [record] = parseObservedMetrics(decodeOtlpWire(body, 'metrics', {
    media: 'protobuf', compression: 'identity', maxBytes: 4096,
  }));
  const sum = record.payload.sum as { aggregationTemporality: number; dataPoints: { exemplars: object[] }[] };
  assert.equal(sum.aggregationTemporality, 2);
  assert.deepEqual(sum.dataPoints[0].exemplars[0], { traceId, spanId, filteredAttributes: [], asDouble: 'Infinity' });
});
