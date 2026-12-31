import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationSpan } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { defaultTraceBranches, indexTraceSpans, traceSpanKind, traceSpanName } from '../../../../../apps/web/src/lib/modules/observation/trace-detail';
import { traceModelEvent, traceModelSummary } from '../../../../../apps/web/src/lib/modules/observation/trace-model-event';
import { traceInferenceCalls, resolveInferenceAnalysisOrigin, inferenceAnalysisUrl } from '../../../../../apps/web/src/lib/modules/observation/trace-inference';

const traceId = 'a'.repeat(32);
const agent = '1000000000000000';
const firstCall = '2000000000000000';
const secondCall = '3000000000000000';
function span(spanId: string, time: number, attributes: ObservationSpan['attributes'], parentSpanId = agent): ObservationSpan {
  return { traceId, spanId, parentSpanId, name: spanId, startTimeUnixNano: String(BigInt(time) * 1_000_000n),
    endTimeUnixNano: String(BigInt(time + 120) * 1_000_000n), attributes };
}

test('keeps the distinct gateway attempts and response IDs scoped to their model span', () => {
  const firstId = '955ed466-20c5-42e0-99ce-d6a788106a11';
  const retryId = '955ed466-20c5-42e0-99ce-d6a788106a12';
  const unmatchedId = '955ed466-20c5-42e0-99ce-d6a788106a13';
  const root = span(agent, 0, { kind: 'agent', 'agent_insight.inference.unassigned_calls': JSON.stringify([
    { call_id: unmatchedId, state: 'timeout', upstream_request_id: 'trace-only' },
    { call_id: firstId, upstream_request_id: 'stale duplicate' },
  ]) }, '');
  const first = span(firstCall, 100, { kind: 'llm', 'agent_insight.inference.call_ids': [firstId],
    'agent_insight.inference.attempts': JSON.stringify([
      { call_id: firstId, started_at: '2026-01-01T00:00:00Z', status_code: 503, upstream_request_id: 'model-first' },
      { call_id: retryId, started_at: '2026-01-01T00:00:01Z', status_code: 200 },
    ]),
    'agent_insight.inference.upstream_request_ids': JSON.stringify([
      { call_id: retryId, request_id: 'model-retry' }, { call_id: unmatchedId, request_id: 'foreign' },
    ]),
  });
  const second = span(secondCall, 200, { kind: 'llm', 'agent_insight.inference.call_ids': '{bad' });
  const event = traceModelEvent(first, [root, first, second]);
  assert.deepEqual(event.inferenceCalls?.map(call => [call.callId, call.upstreamRequestId, call.statusCode]), [
    [firstId, 'model-first', 503], [retryId, 'model-retry', 200],
  ]);
  assert.equal(traceModelEvent(second, [root, first, second]).inferenceCalls, undefined);
  assert.deepEqual(traceInferenceCalls([root, first, second]).map(call => [call.callId, call.upstreamRequestId, !!call.unassigned]), [
    [firstId, 'model-first', false], [retryId, 'model-retry', false], [unmatchedId, 'trace-only', true],
  ]);
});

test('builds inference analysis links only from the configured HTTP origin and encodes the exact ID', () => {
  const origin = resolveInferenceAnalysisOrigin(' https://analysis.example.test:4310/ ');
  assert.equal(origin, 'https://analysis.example.test:4310');
  assert.equal(inferenceAnalysisUrl(origin, 'upstream id+?/#&'),
    'https://analysis.example.test:4310/model-performance?GlobalTrackNO=upstream+id%2B%3F%2F%23%26');
  for (const value of [undefined, '', 'https://user:pass@analysis.example.test', 'https://analysis.example.test/other',
    'https://analysis.example.test/?x=1', 'https://analysis.example.test/#x', '//analysis.example.test', 'javascript:alert(1)',
    'https://analys\nis.example.test', 'https://analysis.example.test\\x']) {
    assert.equal(resolveInferenceAnalysisOrigin(value), undefined);
    assert.equal(inferenceAnalysisUrl(value, 'real-id'), undefined);
  }
  assert.equal(inferenceAnalysisUrl(origin, 'invalid\nID'), undefined);
});

test('projects captured OTLP request history, generation settings and distinct response/think blocks into the legacy model pane', () => {
  const root = span(agent, 0, { kind: 'agent', 'agent.name': 'Workbench Agent' }, '');
  const first = span(firstCall, 100, {
    kind: 'llm',
    'gen_ai.input.messages': [{ role: 'user', parts: [{ type: 'text', content: 'Question one' }] }],
    output: 'Answer one',
  });
  const second = span(secondCall, 500, {
    'gen_ai.operation.name': 'chat',
    'gen_ai.response.model': 'example-chat',
    'gen_ai.provider.name': 'provider',
    'gen_ai.request.temperature': 0,
    'gen_ai.request.max_tokens': 4096,
    'gen_ai.request.top_p': 0.95,
    'gen_ai.request.frequency_penalty': -0.2,
    'gen_ai.usage.input_tokens': '1000',
    'gen_ai.usage.output_tokens': 12,
    'gen_ai.usage.cache_read.input_tokens': 512,
    'gen_ai.usage.reasoning.output_tokens': 6,
    'gen_ai.system_instructions': [{ type: 'text', content: 'System instruction' }],
    'gen_ai.input.messages': JSON.stringify([
      { role: 'user', content: 'Question one' }, { role: 'assistant', content: 'Answer one' },
      { role: 'user', content: 'Question two' },
    ]),
    'gen_ai.output.messages': [{ role: 'assistant', finish_reason: 'stop',
      parts: [{ type: 'reasoning', content: 'Captured reasoning' }, { type: 'text', content: 'Visible answer' }] }],
  });
  const event = traceModelEvent(second, [second, root, first]);
  assert.equal(event.ordinal, 2);
  assert.equal(event.agentName, 'Workbench Agent');
  assert.equal(event.model, 'example-chat');
  assert.equal(event.provider, 'provider');
  assert.equal(event.temperature, 0);
  assert.equal(event.maxTokens, 4096);
  assert.equal(event.topP, 0.95);
  assert.equal(event.frequencyPenalty, -0.2);
  assert.equal(event.finishReason, 'stop');
  assert.equal(event.latencyMs, 120);
  assert.deepEqual(event.usage, { input: 1000, output: 12, cacheRead: 512, reasoning: 6, total: 1012 });
  assert.deepEqual(event.history.map(message => [message.role, message.content]), [
    ['system', 'System instruction'], ['user', 'Question one'], ['assistant', 'Answer one'],
  ]);
  assert.deepEqual(event.currentInput.map(message => message.content), ['Question two']);
  assert.equal(event.output?.content, 'Visible answer');
  assert.equal(event.output?.reasoning, 'Captured reasoning');
});

test('keeps tool-only turns and plain captured input while leaving unreported bodies absent', () => {
  const root = span(agent, 0, { kind: 'agent', 'agent.name': 'Workbench Agent', input: 'Agent task is not a recorded prompt' }, '');
  const first = span(firstCall, 100, { kind: 'llm', 'gen_ai.input.messages': '[]', 'gen_ai.output.messages': [] });
  const second = span(secondCall, 500, { kind: 'llm', input: 'Actual captured text', output: '' });
  const tool = span('4000000000000000', 520, { kind: 'tool', 'gen_ai.tool.name': 'Read',
    'gen_ai.tool.call.arguments': { path: 'example.txt' }, 'gen_ai.tool.call.result': 'file contents' }, secondCall);
  const unrelated = span('5000000000000000', 525, { kind: 'tool', 'gen_ai.tool.name': 'Unrelated' }, agent);
  const spans = [root, first, second, tool, unrelated];
  const before = traceModelEvent(first, spans);
  assert.equal(before.currentInput.length, 0);
  assert.equal(before.history.length, 0);
  assert.equal(before.output, undefined);
  const selected = traceModelEvent(second, spans);
  assert.equal(selected.currentInput[0].content, 'Actual captured text');
  assert.equal(selected.output?.content, '');
  assert.deepEqual(selected.output?.toolCalls?.map(call => [call.name, JSON.parse(call.args ?? '{}'), call.output]), [
    ['Read', { path: 'example.txt' }, 'file contents'],
  ]);
});

test('shows tool activity in recorded order and only uses supplied reasoning timing', () => {
  const record = { kind: 'llm', reasoning: 'Recorded model analysis', output: 'Visible response',
    'agent_insight.reasoning_duration_ms': 30 };
  const model = span(firstCall, 100, record);
  const early = span('4000000000000000', 190, { kind: 'tool', 'gen_ai.tool.name': 'read' }, firstCall);
  const late = span('5000000000000000', 250, { kind: 'tool', 'gen_ai.tool.name': 'write' }, firstCall);
  const observed = traceModelEvent(model, [model, early]);
  assert.equal(observed.output?.toolsFirst, true);
  assert.equal(observed.output?.reasoningDurationMs, 30);
  assert.equal(traceModelEvent(model, [model, late]).output?.toolsFirst, undefined);
  const structured = { ...model, attributes: { ...record, 'gen_ai.output.messages': [{ role: 'assistant', parts: [
    { type: 'text', content: 'Prelude' }, { type: 'tool_call', id: 'call-one', name: 'read' },
  ] }] } };
  assert.equal(traceModelEvent(structured, [structured, early]).output?.toolsFirst, false);
  const untimed = span(firstCall, 100, { kind: 'llm', reasoning: 'Reasoning recorded without its timing' });
  assert.equal(traceModelEvent(untimed).output?.reasoningDurationMs, undefined);
});


test('keeps native OpenCode Skill and Task in both the tree and the model tool-call list', () => {
  const model = span(firstCall, 100, { 'gen_ai.operation.name': 'chat' });
  const skill = span('4000000000000000', 120, { 'agent.framework': 'opencode',
    'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'skill', 'gen_ai.tool.call.id': 'skill-1',
    'gen_ai.tool.call.arguments': '{"name":"trace-preview-check"}', 'gen_ai.tool.call.result': 'Skill body' }, firstCall);
  const task = span('5000000000000000', 135, { 'agent.insight.framework': 'opencode',
    'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'task', 'gen_ai.tool.call.id': 'task-1',
    'gen_ai.tool.call.arguments': '{"prompt":"Verify the file"}' }, firstCall);
  const custom = span('6000000000000000', 150, { 'agent.framework': 'custom',
    'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'task' }, firstCall);
  assert.equal(traceSpanKind(skill), 'skill');
  assert.equal(traceSpanName(skill), 'trace-preview-check');
  assert.equal(traceSpanKind(task), 'task');
  assert.equal(traceSpanKind(custom), 'tool');
  assert.deepEqual(traceModelEvent(model, [model, skill, task, custom]).output?.toolCalls?.map(call => [call.name, call.output]),
    [['skill', 'Skill body'], ['task', ''], ['task', '']]);
});


test('uses the first captured user message line as the event title', () => {
  const message = span(firstCall, 100, { role: 'user', input: '\n  Read the handoff\nThen summarize' });
  assert.equal(traceSpanName({ ...message, name: 'execution.started' }), 'Read the handoff');
  assert.equal(traceSpanName({ ...message, name: 'execution.started', attributes: { role: 'user' } }), 'execution.started');
});

test('uses visible answers, reasoning or recorded tool names for model rows in the call tree', () => {
  const root = span(agent, 1, { kind: 'agent', 'agent.name': 'build' }, '');
  const toolOnly = span(firstCall, 100, { 'gen_ai.operation.name': 'chat', output: '' });
  const final = span(secondCall, 500, { 'gen_ai.operation.name': 'chat',
    'gen_ai.output.messages': [{ role: 'assistant', parts: [
      { type: 'reasoning', content: 'Hidden behind the visible answer' },
      { type: 'text', content: '\n  Order shipped.\nAdditional context' },
    ] }],
  });
  const read = span('4000000000000000', 120, { kind: 'tool', 'gen_ai.tool.name': 'read' }, firstCall);
  const reasoning = span('5000000000000000', 250, { kind: 'llm', reasoning: 'Check the result.' });
  const label = (selected: ObservationSpan, children: readonly ObservationSpan[] = []) =>
    traceModelSummary(selected, children, tools => 'Calling tools: ' + tools.join(', '));
  assert.equal(label(toolOnly, [read]), 'Calling tools: read');
  assert.equal(label(final), 'Order shipped.');
  assert.equal(label(reasoning), 'Check the result.');
  assert.equal(label(root), undefined);
});

test('opens branches in the first two Agent levels, and leaves deeper event branches closed', () => {
  const root = span(agent, 1, { kind: 'agent' }, '');
  const first = span(firstCall, 100, { kind: 'llm' });
  const sub = span('4000000000000000', 110, { kind: 'agent' }, firstCall);
  const second = span(secondCall, 120, { kind: 'llm' }, sub.spanId);
  const deep = span('5000000000000000', 130, { kind: 'agent' }, secondCall);
  const deepCall = span('6000000000000000', 140, { kind: 'llm' }, deep.spanId);
  const tool = span('7000000000000000', 150, { kind: 'tool' }, deepCall.spanId);
  const index = indexTraceSpans([root, first, sub, second, deep, deepCall, tool], agent);
  assert.deepEqual([...defaultTraceBranches(index)], [agent, firstCall, sub.spanId, secondCall, deep.spanId]);
});

test('reconstructs a native OpenCode tool continuation from recorded spans in the same Agent', () => {
  const native = { 'agent.framework': 'opencode', 'gen_ai.operation.name': 'chat', input: 'Read the order' };
  const root = span(agent, 1, { kind: 'agent', 'agent.name': 'build' }, '');
  const instructions = { ...span('4000000000000000', 20, {
    'agent.framework': 'opencode', role: 'system', content: 'Use the order card.',
  }), name: 'system.prompt' };
  const first = span(firstCall, 100, { ...native, output: '' });
  const second = span(secondCall, 500, { ...native, output: 'Shipped.' });
  const read = span('5000000000000000', 140, { 'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': 'read', 'gen_ai.tool.call.id': 'read-1', 'gen_ai.tool.call.arguments': { path: 'order.txt' },
    'gen_ai.tool.call.result': 'Shipped.',
  }, firstCall);
  const child = span('6000000000000000', 20, { kind: 'agent' }, firstCall);
  const childSystem = { ...instructions, spanId: '7000000000000000', parentSpanId: child.spanId,
    attributes: { ...instructions.attributes, content: 'Do not combine Agent context.' } };
  const nestedTool = { ...read, spanId: '8000000000000000', parentSpanId: child.spanId,
    attributes: { ...read.attributes, 'gen_ai.tool.call.id': 'nested-1' } };
  const event = traceModelEvent(second, [root, instructions, first, read, child, childSystem, nestedTool, second]);

  assert.equal(event.inputSource, 'trace');
  assert.deepEqual(event.history.map(({ role, content }) => [role, content]), [
    ['system', 'Use the order card.'], ['user', 'Read the order'],
  ]);
  assert.deepEqual(event.currentInput.map(({ role, toolCalls }) => [role, toolCalls?.map(({ name, output }) => [name, output])]),
    [['assistant', [['read', 'Shipped.']]]]);
  assert.equal(event.output?.content, 'Shipped.');
});

test('keeps reported OpenCode requests authoritative and leaves unrelated or unfinished tools out of inferred input', () => {
  const native = { 'agent.framework': 'opencode', 'gen_ai.operation.name': 'chat', input: 'Read the order' };
  const root = span(agent, 1, { kind: 'agent' }, '');
  const first = span(firstCall, 100, native);
  const second = span(secondCall, 500, native);
  const unfinished = span('4000000000000000', 495, { 'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': 'read', 'gen_ai.tool.call.result': 'Too late' }, firstCall);
  const completed = span('5000000000000000', 140, { 'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': 'read', 'gen_ai.tool.call.result': 'Available now' }, firstCall);
  const inputs = [root, first, unfinished, completed];
  const noTools = traceModelEvent(second, [root, first, unfinished, second]);
  assert.equal(noTools.inputSource, 'text');
  assert.deepEqual(noTools.currentInput.map(item => item.role), ['user']);

  const newTurn = { ...second, attributes: { ...native, input: 'A new question' } };
  assert.deepEqual(traceModelEvent(newTurn, [...inputs, newTurn]).currentInput.map(item => item.content), ['A new question']);

  for (const messages of [[], [{ role: 'user', content: 'Exact captured request' }]]) {
    const reported = { ...second, attributes: { ...native, 'gen_ai.input.messages': messages } };
    const result = traceModelEvent(reported, [...inputs, reported]);
    assert.deepEqual([...result.history, ...result.currentInput].map(item => item.content), messages.map(item => item.content));
    assert.notEqual(result.inputSource, 'trace');
  }
});

test('does not ascribe a deduplicated OpenCode system prompt when several prior prompts are possible', () => {
  const native = { 'agent.framework': 'opencode', 'gen_ai.operation.name': 'chat', input: 'A user question' };
  const root = span(agent, 1, { kind: 'agent' }, '');
  const system = (id: string, time: number, content: string): ObservationSpan => ({
    ...span(id, time, { role: 'system', content, 'agent.framework': 'opencode' }), name: 'system.prompt',
  });
  const only = system('4000000000000000', 20, 'Prompt A');
  const conflicting = system('5000000000000000', 200, 'Prompt B');
  const early = span(firstCall, 100, native);
  const later = span(secondCall, 500, native);
  assert.deepEqual(traceModelEvent(early, [root, only, early, conflicting, later]).history.map(item => item.content), ['Prompt A']);
  const ambiguous = traceModelEvent(later, [root, only, early, conflicting, later]);
  assert.equal(ambiguous.inputSource, 'text');
  assert.deepEqual(ambiguous.history, []);
  assert.deepEqual(ambiguous.currentInput.map(item => item.content), ['A user question']);
});

test('Langfuse request history includes previous assistant tool calls and groups new tool results', () => {
  const root = span(agent, 0, { kind: 'agent' }, '');
  const system = { role: 'system', content: 'System' };
  const user = { role: 'user', content: 'Current question' };
  const assistant = { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', name: 'search', args: { query: 'query' } }] };
  const first = span(firstCall, 100, { kind: 'llm', 'langfuse.observation.type': 'generation',
    'gen_ai.input.messages': [system, { role: 'user', content: 'Earlier question' }, user],
    'gen_ai.output.messages': assistant });
  const second = span(secondCall, 200, { kind: 'llm', 'langfuse.observation.type': 'generation',
    'gen_ai.input.messages': [system, { role: 'user', content: 'Earlier question' }, user, assistant,
      { role: 'assistant', content: '' }, { role: 'tool', tool_call_id: 'call-1', content: 'result' }] });
  assert.deepEqual(traceModelEvent(first, [root, first]).history.map(item => item.role), ['system', 'user']);
  const event = traceModelEvent(second, [root, first, second]);
  assert.deepEqual(event.history.map(item => item.role), ['system', 'user', 'user', 'assistant']);
  assert.deepEqual(event.currentInput.map(item => item.role), ['tool']);
  assert.equal(event.currentInput[0].toolCallId, 'call-1');
});

test('preset judges show their actual stage and separate timed-only history from captured messages', () => {
  const root = span(agent, 0, { 'agent.framework': 'evaluator', 'agent.name': 'preset-result-answer', output: '80' }, '');
  const old = span(firstCall, 1, { kind: 'llm', 'gen_ai.operation.name': 'chat' });
  const fresh = span(secondCall, 2, { kind: 'llm', 'gen_ai.operation.name': 'chat', 'evaluation.judge.stage': 'relevance-verdict',
    'gen_ai.input.messages': JSON.stringify([{ role: 'system', content: 'Check relevance' }, { role: 'user', content: 'Answer' }]),
    'gen_ai.output.messages': JSON.stringify([{ role: 'assistant', content: '{"verdict":true}' }]),
    'gen_ai.request.model': 'judge-model', 'gen_ai.usage.total_tokens': 15 });
  const spans = [root, old, fresh];
  assert.equal(traceModelEvent(old, spans).evaluatorTimingOnly, true);
  assert.equal(traceModelEvent(old).evaluatorTimingOnly, undefined);
  assert.equal(traceModelSummary(fresh, [], () => ''), 'relevance-verdict');
  const event = traceModelEvent(fresh, spans);
  assert.equal(event.evaluatorTimingOnly, undefined);
  assert.equal(event.history[0].content, 'Check relevance');
  assert.equal(event.currentInput[0].content, 'Answer');
  assert.equal(event.output?.content, '{"verdict":true}');
  assert.equal(event.model, 'judge-model');
  assert.equal(event.usage.total, 15);
});
