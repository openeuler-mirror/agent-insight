import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationSpan } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { indexTraceSpans, traceChildAgent, traceSpanFailed, traceSpanName, traceTaskIteration, traceTimelinePercent, traceSpanUsage, traceUsage } from '../../../../../apps/web/src/lib/modules/observation/trace-detail';
import { formatDurationMs } from '../../../../../apps/web/src/lib/shared/trace-duration';
import { traceEventDetail, traceEventTitle, traceSpawnedChild } from '../../../../../apps/web/src/lib/modules/observation/trace-event-detail';

const traceId = 'a'.repeat(32);
function span(spanId: string, attributes: ObservationSpan['attributes'], parentSpanId?: string): ObservationSpan {
  return { traceId, spanId, parentSpanId, name: spanId, startTimeUnixNano: '0', endTimeUnixNano: '20000000', attributes };
}

test('a normalized Jiuwen Skill keeps its tool evidence and counts once in the Trace tree', () => {
  const root = span('main', { kind: 'agent' });
  const load = span('load', { kind: 'skill', 'skill.name': 'xlsx', 'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': 'skill_tool', 'gen_ai.tool.call.arguments': '{"skill_name":"xlsx"}',
    'gen_ai.tool.call.result': '{"success":true}' }, root.spanId);
  const tree = indexTraceSpans([root, load], root.spanId);
  assert.equal(tree.items.filter(item => item.kind === 'skill').length, 1);
  assert.equal(tree.items.filter(item => item.kind === 'tool').length, 0);
  assert.equal(traceSpanName(load), 'xlsx');
  assert.deepEqual(traceEventDetail(load).input, { skill_name: 'xlsx' });
  assert.equal(traceEventDetail(load).output, '{"success":true}');
});

test('shows the original instruction in the Harbor ATIF root details', () => {
  const root = span('opencode', { 'service.name': 'harbor', 'atif.schema_version': 'ATIF-v1.7',
    'agent.name': 'build', 'gen_ai.operation.name': 'invoke_agent', 'input.value': 'Inspect files' });
  const model = span('model', { 'service.name': 'harbor', 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'deepseek/deepseek-flash',
    'gen_ai.usage.input_tokens': '12', 'gen_ai.usage.output_tokens': '5' }, root.spanId);
  const tool = span('tool', { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'read',
    'exception.message': 'Harbor Trial request failed' }, model.spanId);
  const detail = traceEventDetail(root);
  assert.equal(detail.input, 'Inspect files');
  assert.deepEqual([root, model, tool].map(traceSpanName), ['build', 'deepseek/deepseek-flash', 'read']);
  assert.deepEqual(indexTraceSpans([root, model, tool], root.spanId).items.map(item => item.kind), ['model', 'agent', 'tool']);
  assert.equal(traceUsage([root, model, tool], root).total, 17);
  const usage = (fields: ObservationSpan['attributes']) => traceSpanUsage(span('model', fields)).total;
  const parts = { inputTokens: 30, outputTokens: 8, 'llm.token_count.reasoning': 3, cacheReadTokens: 2, cacheWriteTokens: 1 };
  assert.deepEqual([{ inputTokens: 10, outputTokens: 5 }, parts, { totalTokens: 11, inputTokens: 10, outputTokens: 4 },
    { inputTokens: 2, totalTokens: 0 }, {}].map(usage), [15, 41, 11, 2, undefined]);
  assert.equal(usage({ totalTokens: 0 }), 0);
  assert.equal(usage({}), undefined);
  assert.equal(traceEventDetail(tool).reason, 'Benchmark request failed');
  assert.equal(traceEventTitle(span('Harbor', {})), 'Benchmark');
});

test('uses the captured tool payload, identifier, error reason and signed exit code in the event pane', () => {
  const detail = traceEventDetail(span('tool', {
    kind: 'tool', input: 'generic input', output: 'generic output',
    'gen_ai.tool.call.arguments': '{"command":"check"}', 'gen_ai.tool.call.result': 'captured output',
    'gen_ai.tool.call.id': 'call_123', 'otel.status_code': 'ERROR', 'tool.status': 'denied',
    'tool.error': { message: 'Permission denied' }, 'qoder.tool.exit_code': '-1',
  }));
  assert.deepEqual(detail.input, { command: 'check' });
  assert.equal(detail.output, 'captured output');
  assert.equal(detail.callId, 'call_123');
  assert.equal(detail.failure, 'denied');
  assert.equal(detail.reason, 'Permission denied');
  assert.equal(detail.exitCode, -1);
});

test('uses reported message text and keeps a generic chain out of tool-call metadata', () => {
  const message = traceEventDetail(span('user', { role: 'user', input: 'other input', content: [{ type: 'text', text: 'First ' }, { type: 'text', content: 'question' }] }));
  const chain = traceEventDetail(span('chain', { kind: 'chain', interaction: { trace_args: { caseId: 1 }, trace_output: 0 }, toolCallId: 'not-a-tool' }));
  assert.equal(message.message, 'First question');
  assert.deepEqual(chain.input, { caseId: 1 });
  assert.equal(chain.output, 0);
  assert.equal(chain.callId, undefined);
});

test('recognizes a Trae execution failure without an OTLP error status', () => {
  assert.equal(traceSpanFailed(span('agent', { executionStatus: 'failed' })), true);
  assert.equal(traceSpanFailed(span('agent', { execution_status: 'interrupted' })), true);
  assert.equal(traceSpanFailed(span('agent', { executionStatus: 'completed' })), false);
});

test('follows captured task-to-child Agent edges and rejects ambiguous session links', () => {
  const task = span('task', { kind: 'task', 'agent.insight.tool.child.session.id': 'same-session' });
  const child = span('child', { kind: 'agent', subagentSessionId: 'same-session' }, task.spanId);
  const duplicate = span('duplicate', { kind: 'agent', subagentSessionId: 'same-session' });
  const model = span('model', { kind: 'model', 'gen_ai.usage.total_tokens': 23 }, child.spanId);
  const failedTool = { ...span('failed-tool', { kind: 'tool', 'tool.status': 'cancelled' }, child.spanId), endTimeUnixNano: '30000000' };
  const index = indexTraceSpans([task, child, duplicate, failedTool, model]);
  const summary = traceSpawnedChild(index, task);
  assert.equal(summary?.span.spanId, 'child');
  assert.equal(summary?.duration, 30);
  assert.equal(summary?.tokens, 23);
  assert.equal(summary?.models, 1);
  assert.equal(summary?.tools, 1);
  assert.equal(summary?.status, 'error');
  const otherTask = span('other-task', { kind: 'task', 'agent.insight.tool.child.session.id': 'same-session' });
  assert.equal(traceSpawnedChild(index, otherTask), undefined);
});

test('shows the resolved Leader on a Jiuwen Team root without a separate Agent row', () => {
  const fields = { 'agent_insight.framework': 'jiuwen', 'openjiuwen.agent.mode': 'team', 'agent.name': '发布助手' };
  assert.equal(traceSpanName(span('team.demo', fields)), '发布助手');
  assert.equal(traceSpanName(span('step', fields, 'parent')), 'step');
  assert.equal(traceSpanName(span('other', { ...fields, 'agent_insight.framework': 'other' })), 'other');
});

test('keeps Jiuwen task iterations within their reporting Agent and resolves actual delegated subjects', () => {
  const main = { 'openjiuwen.execution.subject.id': 'main', 'openjiuwen.execution.subject.kind': 'main_agent' };
  const childSubject = { 'openjiuwen.execution.subject.id': 'researcher',
    'openjiuwen.execution.subject.kind': 'subagent', 'openjiuwen.execution.subject.parent_id': 'main',
    'openjiuwen.execution.subject.session_id': 'worker-session', 'openjiuwen.execution.subject.display_name': 'Arithmetic Checker' };
  const invoke = 'gen_ai.operation.name';
  const root = span('root', { ...main, [invoke]: 'invoke_agent', 'openjiuwen.trace.root': true });
  const iteration = { ...span('iteration', { ...main, [invoke]: 'invoke_agent',
    'openjiuwen.trajectory.record.kind': 'agent', 'deepagent.task.iteration': '1' }, root.spanId),
    name: 'agent.main_agent.task_iteration.1' };
  const nestedMain = span('inner-main', { ...main, [invoke]: 'invoke_agent' }, root.spanId);
  const task = span('dispatch', { ...main, [invoke]: 'execute_tool', 'gen_ai.tool.name': 'subagent_spawn',
    'gen_ai.tool.call.result': '{"success":true,"data":{"subagent_id":"worker-session"}}' }, root.spanId);
  const child = span('child', { ...childSubject, [invoke]: 'invoke_agent' }, root.spanId);
  const ownIteration = { ...iteration, spanId: 'child-iteration', parentSpanId: child.spanId,
    attributes: { ...iteration.attributes, ...childSubject } };
  const ambiguous = span('ambiguous', { ...childSubject, 'openjiuwen.execution.subject.parent_id': 'other',
    [invoke]: 'invoke_agent' }, root.spanId);
  const childModel = span('child-model', { ...childSubject, [invoke]: 'chat' }, child.spanId);
  const index = indexTraceSpans([root, iteration, nestedMain, task, child, ownIteration, ambiguous, childModel], root.spanId);
  assert.equal(index.byId.get(iteration.spanId)?.kind, 'span');
  assert.equal(traceTaskIteration(iteration), 1);
  assert.equal(traceTaskIteration(ownIteration), 1);
  assert.equal(index.byId.get(nestedMain.spanId)?.kind, 'span');
  assert.equal(index.byId.get(childModel.spanId)?.kind, 'model');
  assert.equal(traceChildAgent(index, iteration.spanId), undefined);
  assert.equal(traceChildAgent(index, ownIteration.spanId), undefined);
  assert.equal(traceChildAgent(index, ambiguous.spanId), undefined);
  assert.equal(traceChildAgent(index, child.spanId)?.spanId, child.spanId);
  assert.equal(traceSpawnedChild(index, task)?.span.spanId, child.spanId);
  assert.equal(traceSpanName(child), 'Arithmetic Checker');
});

test('preserves the fractional width of a recorded sub-millisecond Span', () => {
  assert.equal(formatDurationMs(0.158254, 'en-US'), '0.158ms');
  assert.equal(formatDurationMs(0, 'en-US'), '0ms');
  const duration = 3_560_382_567n;
  assert.ok(traceTimelinePercent(158_254n, duration) > 0);
  assert.equal(traceTimelinePercent(duration, duration), 100);
  assert.equal(traceTimelinePercent(0n, duration), 0);
  assert.equal(traceTimelinePercent(0n, 0n), 0);
});
