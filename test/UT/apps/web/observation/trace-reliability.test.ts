import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationSpan } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import type { ReliabilityMarker } from '../../../../../apps/web/src/lib/api/modules/observation/execution-evidence';
import { indexTraceSpans } from '../../../../../apps/web/src/lib/modules/observation/trace-detail';
import { markersBySpan, projectTraceRecovery } from '../../../../../apps/web/src/lib/modules/observation/trace-reliability';

const start = '1796306400000000000';
const traceId = 'aa'.repeat(16);
const span = (id: string, attributes: ObservationSpan['attributes']): ObservationSpan =>
  ({ spanId: id.repeat(16), traceId, name: id, startTimeUnixNano: start, attributes });
const marker = (id: string, anchor?: ReliabilityMarker['anchor']): ReliabilityMarker =>
  ({ id, anchor, kind: 'tool_call_loop', severity: 'medium', occurredAt: '2026-12-03T12:00:00Z', actions: [], results: [] });

test('links RAS to confirmed Span, tool and message-part identities without guessing on an ambiguous call', () => {
  const model = span('1', { kind: 'llm', 'gen_ai.message.id': 'msg-1', 'agent_insight.message.part_ids': '["thinking-1"]' });
  const tool = span('2', { kind: 'tool', 'gen_ai.tool.call.id': 'call-1' });
  const otherMessage = span('3', { kind: 'llm', 'gen_ai.message.id': 'msg-2', 'agent_insight.message.part_ids': '["thinking-1"]' });
  const task = span('4', { kind: 'task', 'gen_ai.tool.call.id': 'dup', 'gen_ai.message.id': 'msg-1' });
  const skill = span('5', { kind: 'skill', 'gen_ai.tool.call.id': 'dup', 'gen_ai.message.id': 'msg-2' });
  const evidence = [
    marker('explicit', { spanId: model.spanId }),
    marker('model-part', { messageId: 'msg-1', partId: 'thinking-1', channel: 'llm_thinking' }),
    marker('old-tool', { callId: 'call-1', messageId: 'old-archive-msg', channel: 'tool_call' }),
    marker('distinct-message', { callId: 'dup', messageId: 'msg-2', channel: 'tool_call' }),
    marker('ambiguous', { callId: 'dup' }),
    marker('unknown-message', { messageId: 'msg-unknown', partId: 'thinking-1', channel: 'llm_thinking' }),
    marker('execution-only'),
  ];
  const result = markersBySpan([model, tool, otherMessage, task, skill], evidence);
  assert.deepEqual([...result].map(([id, markers]) => [id, markers.map(item => item.id)]), [
    [model.spanId, ['explicit', 'model-part']], [tool.spanId, ['old-tool']], [skill.spanId, ['distinct-message']],
  ]);
});

test('recovery rows stay in their execution branch and preserve original Trace duration', () => {
  const root = span('1', { kind: 'agent' });
  const ancestorModel = { ...span('2', { kind: 'llm' }), parentSpanId: root.spanId };
  const child = { ...span('3', { kind: 'agent' }), parentSpanId: root.spanId };
  const childTool = { ...span('4', { kind: 'tool', 'gen_ai.tool.call.id': 'child-call' }), parentSpanId: child.spanId };
  const delivery = { ...span('5', { role: 'user', 'gen_ai.message.id': 'delivery' }), parentSpanId: child.spanId };
  const ownerInput = { ...span('6', { role: 'user', 'gen_ai.message.id': 'delivery' }), parentSpanId: root.spanId };
  const base = indexTraceSpans([root, ancestorModel, child, childTool, delivery, ownerInput], root.spanId);
  const linked = { ...marker('confirmed', { callId: 'child-call' }), results: [
    { action: 'emit_notice', occurredAt: '2026-12-03T12:00:00Z', ok: true, deliveryMessageId: 'delivery' },
  ] };
  const fallback = marker('pending');
  const parentOnly = marker('parent-only', { spanId: ancestorModel.spanId });
  const global = marker('same-task');
  const scoped = projectTraceRecovery(base, [
    { spanId: root.spanId, markers: [linked, parentOnly, global] },
    { spanId: child.spanId, markers: [linked, fallback, parentOnly, global] },
  ], item => item.kind);
  const node = scoped.index.byId.get('ras:confirmed');
  assert.equal(node?.kind, 'ras');
  assert.equal(node?.span.parentSpanId, child.spanId);
  assert.ok(node && node.start > BigInt(childTool.startTimeUnixNano));
  assert.equal(scoped.index.byId.get('ras:pending')?.span.parentSpanId, child.spanId);
  assert.equal(scoped.index.byId.get('ras:parent-only')?.span.parentSpanId, root.spanId);
  assert.equal(scoped.index.byId.get('ras:same-task')?.span.parentSpanId, root.spanId);
  assert.equal(scoped.markers.size, 4);
  assert.equal(scoped.index.duration, base.duration);
  assert.equal(scoped.index.byId.has(ownerInput.spanId), true);
  assert.equal(scoped.index.byId.has(delivery.spanId), false);
  assert.equal(base.byId.has(delivery.spanId), true);
  assert.equal(base.byId.has('ras:confirmed'), false);
});

test('places a legacy LLM recovery after the latest eligible assistant in its own execution once the archive is complete', () => {
  const root = span('1', { kind: 'agent' });
  const group = { ...span('2', { kind: 'chain' }), parentSpanId: root.spanId };
  const child = { ...span('3', { kind: 'agent' }), parentSpanId: root.spanId };
  const childGroup = { ...span('4', { kind: 'chain' }), parentSpanId: child.spanId };
  const when = Date.parse('2026-12-03T12:00:00Z');
  const assistant = (id: string, parentSpanId: string, offset: number, fields = {}) => ({
    ...span(id, { kind: 'llm', role: 'assistant', content: 'Recorded model response', ...fields }),
    parentSpanId, startTimeUnixNano: String(BigInt(when + offset) * 1_000_000n),
  });
  const before = assistant('5', group.spanId, -4000);
  const empty = assistant('6', group.spanId, -3000, { content: '', reasoning: 'Reasoning only' });
  const newer = assistant('7', group.spanId, -2000);
  const differentMessage = assistant('8', group.spanId, -1000, { 'gen_ai.message.id': 'known-message' });
  const nested = assistant('9', childGroup.spanId, -250);
  const future = assistant('a', group.spanId, 1000);
  const toolOnly = assistant('b', root.spanId, -200, { content: undefined, 'gen_ai.output.messages':
    '[{"role":"assistant","parts":[{"type":"tool_call","name":"read"}]}]' });
  const base = indexTraceSpans([root, group, child, childGroup, before, empty, newer, differentMessage, nested, future, toolOnly], root.spanId);
  const unresolved = { messageId: 'legacy', channel: 'llm_output' };
  const scopes = [{ spanId: root.spanId, markers: [
    marker('late-input', unresolved),
    { ...marker('same-message', unresolved), occurredAt: '2026-12-03T12:00:01Z' },
    marker('other-message', { messageId: 'second-legacy', channel: 'llm_output' }),
    marker('missing-span', { spanId: 'f'.repeat(16), ...unresolved }),
    marker('tool', { messageId: 'other-tool', channel: 'tool_call' }),
  ] }];
  const partial = projectTraceRecovery(base, scopes, item => item.kind, { archiveComplete: false });
  assert.equal(partial.index.byId.get('ras:late-input')?.span.parentSpanId, root.spanId);
  const complete = projectTraceRecovery(base, scopes, item => item.kind, { archiveComplete: true });
  assert.equal(complete.index.byId.get('ras:late-input')?.span.parentSpanId, group.spanId);
  assert.equal(complete.index.byId.get('ras:same-message')?.span.parentSpanId, group.spanId);
  assert.equal(complete.index.byId.get('ras:other-message')?.span.parentSpanId, group.spanId);
  assert.equal(complete.index.byId.get('ras:missing-span')?.span.parentSpanId, root.spanId);
  assert.equal(complete.index.byId.get('ras:tool')?.span.parentSpanId, root.spanId);
  assert.equal(base.byId.get(newer.spanId)?.span.attributes['gen_ai.message.id'], undefined);
});

test('folds legacy delivered notice text only for a unique message in the complete owning Agent', () => {
  const root = span('1', { kind: 'agent' });
  const child = { ...span('2', { kind: 'agent' }), parentSpanId: root.spanId };
  const user = (id: string, parentSpanId: string, content: string, fields = {}) =>
    ({ ...span(id, { role: 'user', content, ...fields }), parentSpanId });
  const delivered = user('3', root.spanId, 'Check the next result');
  const similar = user('4', root.spanId, 'Check the next result.');
  const otherAgent = user('5', child.spanId, 'Check the next result');
  const known = user('6', root.spanId, 'Check known result', { 'gen_ai.message.id': 'confirmed-user' });
  const repeated1 = user('7', root.spanId, 'Repeated notice');
  const repeated2 = user('8', root.spanId, 'Repeated notice');
  const ras = { ...marker('legacy-delivery'), actions: [
    { type: 'emit_notice', message: 'Check known result' }, { type: 'push_steering', message: 'Repeated notice' },
  ], results: [{ action: 'emit_notice', occurredAt: '2026-12-03T12:00:00Z', ok: true, message: ' Check the next result ' }] };
  const scopes = [{ spanId: root.spanId, markers: [ras] }];
  const base = indexTraceSpans([root, child, delivered, similar, otherAgent, known, repeated1, repeated2], root.spanId);
  assert.equal(projectTraceRecovery(base, scopes, item => item.kind).index.byId.has(delivered.spanId), true);
  const complete = projectTraceRecovery(base, scopes, item => item.kind, { archiveComplete: true });
  assert.equal(complete.index.byId.has(delivered.spanId), false);
  for (const other of [similar, otherAgent, known, repeated1, repeated2]) {
    assert.equal(complete.index.byId.has(other.spanId), true);
  }
  const direct = projectTraceRecovery(base, scopes, item => item.kind, { archiveComplete: true, focusedSpanId: delivered.spanId });
  assert.equal(direct.index.byId.has(delivered.spanId), true);
});

test('an exact part anchor wins over an inferred reply in another Agent scope', () => {
  const root = span('1', { kind: 'agent' });
  const group = { ...span('2', { kind: 'chain' }), parentSpanId: root.spanId };
  const exact = { ...span('3', { kind: 'llm', 'agent_insight.message.part_id': 'saved-part' }), parentSpanId: group.spanId };
  const child = { ...span('4', { kind: 'agent' }), parentSpanId: root.spanId };
  const guessed = { ...span('5', { kind: 'llm', role: 'assistant', content: 'Unrelated reply' }),
    parentSpanId: child.spanId, startTimeUnixNano: '1796299199000000000' };
  const event = marker('shared', { messageId: 'old-id', partId: 'saved-part', channel: 'llm_output' });
  const base = indexTraceSpans([root, group, exact, child, guessed], root.spanId);
  const scopes = [{ spanId: root.spanId, markers: [event] }, { spanId: child.spanId, markers: [event] }];
  assert.equal(projectTraceRecovery(base, scopes.slice(1), item => item.kind, { archiveComplete: true })
    .index.byId.get('ras:shared')?.span.parentSpanId, child.spanId);
  const result = projectTraceRecovery(base, scopes, item => item.kind, { archiveComplete: true });
  assert.equal(result.index.byId.get('ras:shared')?.span.parentSpanId, group.spanId);
});

test('a confirmed model part takes precedence over a reply without parts or a stale tool call', () => {
  const matched = span('1', { kind: 'llm', 'gen_ai.message.id': 'message', 'agent_insight.message.part_id': 'part' });
  const incomplete = span('2', { kind: 'llm', 'gen_ai.message.id': 'message' });
  const tool = span('3', { kind: 'tool', 'gen_ai.tool.call.id': 'earlier-call' });
  const event = marker('llm', { messageId: 'message', partId: 'part', callId: 'earlier-call', channel: 'llm_thinking' });
  assert.deepEqual([...markersBySpan([matched, incomplete, tool], [event]).keys()], [matched.spanId]);
  assert.deepEqual([...markersBySpan([incomplete, tool], [event]).keys()], [incomplete.spanId]);
});
