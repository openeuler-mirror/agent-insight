import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationSpan } from '../../../../../apps/web/src/lib/api/observation';
import { indexTraceSpans } from '../../../../../apps/web/src/lib/observation/trace-detail';
import { traceEventDetail, traceSpawnedChild } from '../../../../../apps/web/src/lib/observation/trace-event-detail';

const traceId = 'a'.repeat(32);
function span(spanId: string, attributes: ObservationSpan['attributes'], parentSpanId?: string): ObservationSpan {
  return { traceId, spanId, parentSpanId, name: spanId, startTimeUnixNano: '0', endTimeUnixNano: '20000000', attributes };
}

test('shows the original instruction in the Harbor ATIF root details', () => {
  const detail = traceEventDetail(span('opencode', { 'service.name': 'harbor', 'atif.schema_version': 'ATIF-v1.7',
    'agent.name': 'build', 'gen_ai.operation.name': 'invoke_agent', 'input.value': 'Inspect files' }));
  assert.equal(detail.input, 'Inspect files');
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
