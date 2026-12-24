import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceEventDetail } from '../../../../../apps/web/src/lib/modules/observation/trace-event-detail';
import { traceSpanKind } from '../../../../../apps/web/src/lib/modules/observation/trace-detail';
import { encodeTraeTrace } from '../../../../../extensions/observation/agent-runtimes/trae/src/uploader/otlp';
import { SpoolReader, type SpoolEvent } from '../../../../../extensions/observation/agent-runtimes/trae/src/uploader/spool';
import { traceRunStatus } from '../../../../../packages/core/observation/application/observation';
import { parseOtlp } from '../../../../../packages/core/observation/application/trace-input';
import { createCollectorReplay, replayCollectorTrace } from '../../../../support/observation-collector';

const start = Date.parse('2026-12-06T08:00:00.000Z');

function event(offset: number, kind: string, payload: Record<string, unknown> = {}, fields: Partial<SpoolEvent> = {}): SpoolEvent {
  return { t: new Date(start + offset).toISOString(), kind, sessionID: 'main', agent_id: 'trae-builder', payload, ...fields };
}

const encode = (events: readonly SpoolEvent[], scope = 'fixture-account', root = 'main') =>
  encodeTraeTrace(scope, root, new SpoolReader().buildSessionState([...events]));

test('Trae emits one canonical OTLP trace for two turns with paired tool calls and nested subagents', async () => {
  const child = { sessionID: 'child', agent_id: 'child-agent', agent_type: 'search_agent' };
  const events = [
    event(0, 'agent.session.start'),
    event(1, 'agent.prompt', { query: 'Read the order' }),
    event(2, 'tool.call.start', { toolName: 'Read', toolUseId: 'read-a', toolInput: { file: 'order.txt' } }),
    event(3, 'tool.call.end', { toolName: 'Read', toolUseId: 'read-a', toolResponse: { text: 'paid' } }),
    event(4, 'agent.subagent.start', { parent_session_id: 'main' }, child),
    event(5, 'tool.call.end', { toolName: 'Search', toolUseId: 'child-call', toolResponse: 'not found', error: 'tool refused' }, child),
    event(6, 'agent.response', { finalResult: 'Child finished' }, child),
    event(7, 'agent.subagent.end', { parent_session_id: 'main' }, child),
    event(8, 'agent.response', { finalResult: 'The order is paid.' }),
    event(9, 'agent.session.stop', { reason: 'stop-hook' }),
    event(10, 'agent.prompt', { query: 'Check shipping' }),
    event(11, 'tool.call.start', { toolName: 'Lookup', toolUseId: 'lookup-b', subagentId: 'inline-agent', subagentType: 'lookup_agent' }),
    event(12, 'tool.call.end', { toolName: 'Lookup', toolUseId: 'lookup-b', subagentId: 'inline-agent', toolResponse: 'shipped' }),
    event(13, 'llm.call', { model: 'actual-model', promptTokens: 7, completionTokens: 4, latencyMs: 1 }),
    event(14, 'agent.response', { finalResult: 'The order shipped.' }),
    event(15, 'agent.session.stop', { reason: 'stop-hook' }),
  ];
  const { detail: { spans }, executions: [main, ...children] } = await replayCollectorTrace(encode(events));
  assert.equal(main.taskId, 'main');
  assert.equal(main.tokens, 11);
  assert.equal(main.llmCalls, 1);
  assert.equal(main.toolCallCount, 3);
  assert.equal(main.toolCallErrorCount, 1);
  assert.deepEqual(children.map(child => child.agentName).sort(), ['child-agent', 'lookup_agent']);
  const root = spans.find(span => !span.parentSpanId)!;
  assert.equal(spans.filter(span => !span.parentSpanId).length, 1);
  assert.ok(spans.every(span => span.traceId === root.traceId));
  assert.equal(root.attributes['agent_insight.framework'], 'trae');
  assert.equal(root.attributes['task.id'], 'main');
  assert.equal(root.attributes.input, 'Read the order Check shipping');
  assert.equal(root.attributes.output, 'The order is paid. The order shipped.');
  assert.equal(traceRunStatus(root), 'success');
  assert.deepEqual(spans.filter(span => span.parentSpanId === root.spanId && span.attributes.role === 'user').map(span => span.attributes.content),
    ['Read the order', 'Check shipping']);
  const read = spans.filter(span => span.attributes['gen_ai.tool.call.id'] === 'read-a');
  assert.equal(read.length, 1);
  assert.equal(read[0].attributes['gen_ai.tool.name'], 'Read');
  assert.deepEqual(JSON.parse(String(read[0].attributes['gen_ai.tool.call.result'])), { text: 'paid' });
  const namedChild = spans.find(span => span.attributes['task.id'] === 'child' && span.attributes['gen_ai.operation.name'] === 'invoke_agent')!;
  const inlineChild = spans.find(span => span.attributes['gen_ai.agent.name'] === 'lookup_agent')!;
  assert.equal(namedChild.parentSpanId, root.spanId);
  assert.equal(inlineChild.parentSpanId, root.spanId);
  const failed = spans.find(span => span.attributes['gen_ai.tool.call.id'] === 'child-call')!;
  assert.equal(failed.parentSpanId, namedChild.spanId);
  assert.equal(failed.attributes['otel.status_code'], 'ERROR');
  assert.equal(traceEventDetail(failed).reason, 'tool refused');
  assert.equal(traceSpanKind(namedChild), 'agent');
  assert.equal(traceSpanKind(read[0]), 'tool');
  assert.equal(spans.find(span => span.attributes['gen_ai.tool.call.id'] === 'lookup-b')!.parentSpanId, inlineChild.spanId);
  const model = spans.filter(span => span.attributes['gen_ai.operation.name'] === 'chat');
  assert.equal(model.length, 1);
  assert.equal(model[0].attributes['gen_ai.request.model'], 'actual-model');
  assert.equal(Number(model[0].attributes['gen_ai.usage.input_tokens']), 7);
  assert.equal(Number(model[0].attributes['gen_ai.usage.output_tokens']), 4);
});

test('Trae keeps retry bytes and prior span identifiers stable when a conversation grows', async () => {
  const first = [
    event(1, 'agent.prompt', { query: 'First' }),
    event(2, 'tool.call.start', { toolName: 'Read', toolUseId: 'read-a' }),
  ];
  const finished = [
    ...first,
    event(3, 'tool.call.end', { toolName: 'Read', toolUseId: 'read-a', toolResponse: 'old reply' }),
    event(4, 'agent.response', { finalResult: 'First reply' }),
    event(5, 'agent.session.stop'),
  ];
  assert.equal(JSON.stringify(encode(first)), JSON.stringify(encode(structuredClone(first))));
  const replay = createCollectorReplay();
  const next = [...finished, event(60005, 'agent.prompt', { query: 'Second' }),
    event(61005, 'agent.response', { finalResult: 'Second reply' })];
  for (const items of [finished, next, next]) await replay.ingest('traces', encode(items));
  const sessions = await replay.read();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].executions[0].toolCallCount, 1);
  assert.equal(sessions[0].executions[0].output, 'First reply Second reply');
  let rootId: string | undefined;
  let toolId: string | undefined;
  for (const [events, status] of [[first, 'running'], [finished, 'success'], [[...finished, event(6, 'agent.prompt', { query: 'Second' })], 'running']] as const) {
    const spans = parseOtlp(encode(events));
    const root = spans.find(span => !span.parentSpanId)!;
    const tool = spans.find(span => span.attributes['gen_ai.tool.call.id'] === 'read-a')!;
    rootId ??= root.spanId;
    toolId ??= tool.spanId;
    assert.equal(root.spanId, rootId);
    assert.equal(tool.spanId, toolId);
    assert.equal(traceRunStatus(root), status);
    assert.equal(spans.filter(span => span.attributes['gen_ai.operation.name'] === 'chat').length, 0);
  }
  assert.notEqual(parseOtlp(encode(first))[0].traceId, parseOtlp(encode(first, 'other-account'))[0].traceId);
});

test('Trae retains skill and MCP attributes without treating Windows token estimates as measured model calls', () => {
  const spans = parseOtlp(encode([
    event(0, 'agent.prompt', { query: 'Use the release skill' }),
    event(1, 'tool.call.start', { toolName: 'Skill', toolType: 'skill', toolUseId: 'skill-1', skillName: 'release' }),
    event(2, 'tool.call.end', { toolName: 'Skill', toolType: 'skill', toolUseId: 'skill-1' }),
    event(2, 'skill.call.end', { skillName: 'release', skillVersion: '1.3.0' }, { trace_id: 'skill_skill-1' }),
    event(3, 'tool.call.end', { toolName: 'mcp__orders__lookup', toolType: 'mcp', toolUseId: 'mcp-1', mcpServerName: 'orders', mcpToolName: 'lookup' }),
    event(4, 'agent.response', { finalResult: 'done' }),
    event(5, 'llm.call', { estimated: true, estimationMethod: 'language-aware', promptTokens: 14, completionTokens: 8 }),
  ]));
  assert.equal(spans.some(span => span.attributes['gen_ai.operation.name'] === 'chat' ||
    span.attributes['gen_ai.usage.input_tokens'] !== undefined), false);
  assert.equal(spans.find(span => span.attributes['gen_ai.tool.call.id'] === 'skill-1')?.attributes['skill.version'], '1.3.0');
  assert.equal(spans.find(span => span.attributes['gen_ai.tool.call.id'] === 'mcp-1')?.attributes['mcp.server.name'], 'orders');
  assert.equal(Number(spans.find(span => span.attributes['agent_insight.trae.usage.estimated'] === true)
    ?.attributes['agent_insight.trae.estimated_input_tokens']), 14);
});
