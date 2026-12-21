import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { Writer } from 'protobufjs';
import { parseObservedLogs, parseObservedMetrics } from '../../../../packages/core/observation/validation/observation-telemetry-input';
import { decodeOtlpWire } from '../../../../packages/core/observation/adapters/otlp-wire';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';
import { executionProjection } from '../../../../packages/core/observation/application/indexed-observation';
import { normalizeJiuwenTrajectorySpan } from '../../../../packages/core/observation/adapters/jiuwen-otlp';

test('keeps an explicitly reported Jiuwen enterprise identity on the main execution only', () => {
  const enterpriseId = 'jiuwen-ee-' + 'a'.repeat(32);
  const attr = (key: string, stringValue: string) => ({ key, value: { stringValue } });
  const root = {
    traceId: 'b'.repeat(32), spanId: '1'.repeat(16), name: 'agent.agent.work.normal',
    startTimeUnixNano: '1000000000', endTimeUnixNano: '2000000000',
    attributes: [attr('openjiuwen.execution.subject.kind', 'main_agent'), attr('openjiuwen.trajectory.record.kind', 'agent'),
      attr('openjiuwen.span.input', '你收到一条消息：\n' + JSON.stringify({ type: 'user input', content: 'Return exactly 42' })),
      attr('openjiuwen.span.output', '42')],
  };
  const child = { ...root, spanId: '2'.repeat(16), parentSpanId: root.spanId,
    attributes: [attr('openjiuwen.execution.subject.kind', 'subagent'), attr('openjiuwen.trajectory.record.kind', 'agent'), attr('gen_ai.agent.name', 'Researcher')] };
  const spans = parseOtlp({ resourceSpans: [{ resource: { attributes: [
      attr('service.name', 'jiuwenswarm'), attr('gen_ai.agent.id', enterpriseId), attr('gen_ai.agent.name', 'Order Agent'),
    ] }, scopeSpans: [{ spans: [root, child] }] }] });
  assert.equal(spans[0].attributes['agent.name'], enterpriseId);
  assert.equal(spans[0].attributes['gen_ai.agent.name'], 'Order Agent');
  assert.equal(spans[0].attributes.input, 'Return exactly 42');
  assert.equal(spans[0].attributes.output, '42');
  assert.equal(spans[1].attributes['gen_ai.agent.name'], 'Researcher');
  assert.equal(spans[1].attributes['gen_ai.agent.id'], undefined);
  const [execution] = executionProjection.summarize({ traceId: root.traceId, rootSpanId: root.spanId, spans });
  assert.equal(execution.agentName, enterpriseId);
  const prompt = '查询订单状态\nInclude "details"';
  const prefix = 'You receive a new message:\n';
  const message = prefix + JSON.stringify({ source: 'web', type: 'user input', content: prompt });
  const nested = prefix + JSON.stringify({ source: 'web', type: 'user input', content: message });
  const system = prefix + JSON.stringify({ type: 'system', content: 'do not extract' });
  const malformed = prefix + '{"type":"user input"';
  for (const [raw, expected, explicit] of [
    [message, prompt], [nested, message], [nested, message, message], [message, 'explicit input', 'explicit input'],
    [system, system], [malformed, malformed], [prompt, prompt],
  ]) {
    const attributes = root.attributes.filter(a => a.key !== 'openjiuwen.span.input');
    attributes.push(attr('openjiuwen.span.input', raw));
    if (explicit) attributes.push(attr('input', explicit));
    const [parsed] = parseOtlp({ resourceSpans: [{ resource: { attributes: [attr('service.name', 'jiuwenswarm')] },
      scopeSpans: [{ spans: [{ ...root, attributes }] }] }] });
    assert.equal(parsed.attributes.input, expected);
    assert.equal(parsed.attributes['openjiuwen.span.input'], raw);
  }
  const request = enterpriseId + '_aaaabbbb-cccc-4ddd-8eee-ffffffffffff';
  const main = { ...root, attributes: [...root.attributes.filter(a => a.key !== 'openjiuwen.trajectory.record.kind'),
    attr('openjiuwen.trajectory.record.kind', 'turn'), attr('openjiuwen.request.id', request),
    attr('openjiuwen.execution.subject.display_name', 'Main Agent'),
    attr('gen_ai.conversation.id', 'session-one'), { key: 'agent_insight.session_turn', value: { boolValue: true } },
    { key: 'openjiuwen.trace.root', value: { boolValue: true } }] };
  const reported = parseOtlp({ resourceSpans: [{ resource: { attributes: [attr('service.name', 'jiuwenswarm')] },
    scopeSpans: [{ spans: [main, child] }] }] });
  const session = reported.find(s => !s.parentSpanId)!;
  assert.equal(session.name, 'Main Agent');
  assert.equal(session.attributes['agent.name'], enterpriseId);
  assert.equal(session.attributes['openjiuwen.request.id'], undefined);
  assert.equal(session.attributes['openjiuwen.trace.root'], undefined);
  assert.equal(reported[0].attributes['openjiuwen.trace.root'], true);
  assert.equal(reported[0].attributes.role, 'user');
  assert.equal(reported[0].name, root.name);
  assert.equal(reported[1].parentSpanId, main.spanId);
  const iteration = normalizeJiuwenTrajectorySpan({ ...reported[0], parentSpanId: main.spanId, spanId: '3'.repeat(16),
    attributes: { 'service.name': 'jiuwenswarm', 'openjiuwen.execution.subject.kind': 'main_agent',
      'openjiuwen.trajectory.record.kind': 'agent', 'gen_ai.operation.name': 'invoke_agent', 'deepagent.task.iteration': 1 } });
  assert.equal(iteration.attributes.kind, 'chain');
  assert.equal(iteration.attributes['gen_ai.operation.name'], undefined);
  const [personal] = parseOtlp({ resourceSpans: [{ resource: { attributes: [attr('service.name', 'jiuwenswarm')] },
    scopeSpans: [{ spans: [root] }] }] });
  assert.equal(personal.attributes['agent.name'], undefined);
  const [native] = parseOtlp({ resourceSpans: [{ resource: { attributes: [attr('service.name', 'jiuwenswarm-agent')] },
    scopeSpans: [{ spans: [root] }] }] });
  assert.equal(native.attributes.input, 'Return exactly 42');
  assert.equal(native.attributes['agent.name'], undefined);
  const { input: _input, output: _output, ...legacyFields } = native.attributes;
  const legacy = normalizeJiuwenTrajectorySpan({ ...native, attributes: legacyFields });
  assert.equal(legacy.attributes.input, 'Return exactly 42');
  assert.equal(legacy.attributes.output, '42');
});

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
