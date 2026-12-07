import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { parseOtlp, parseTraceImport } from '../../../../packages/core/observation/application/trace-input';
import { serializeTraceBundle } from '../../../../packages/core/observation/application/trace-bundle';
import { createCollectorReplay, replayCollectorTrace } from '../../../support/observation-collector';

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

test('rejects a packet containing an invalid span before persisting it', async () => {
  const replay = createCollectorReplay();
  await assert.rejects(replay.ingest('traces', packet([span, { ...span, spanId: '0000000000000000' }])),
    error => error instanceof ApplicationError && error.definition.code === 'TRACE_INVALID_OTLP');
  assert.deepEqual(await replay.read(), []);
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

test('native Dify spans expose their framework, node calls, text aliases and usage to the common projection', async () => {
  const attributes = (values: Record<string, string>) => Object.entries(values)
    .map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const rootId = 'a'.repeat(16);
  const root = { ...span, spanId: rootId, parentSpanId: '', name: 'core.app.apps.workflow.app_runner.WorkflowAppRunner.run',
    attributes: attributes({ 'dify.workflow_id': 'workflow-1' }) };
  const model = { ...span, parentSpanId: rootId, attributes: attributes({
    'gen_ai.framework': 'dify', 'node.type': 'llm', 'gen_ai.request.model': 'probe-model',
    'gen_ai.usage.input_tokens': '11', 'gen_ai.usage.output_tokens': '4',
    'input.value': '{"question":"What is the order status?"}', 'output.value': '{"answer":"Dispatched"}',
  }) };
  const tool = { ...span, spanId: 'b'.repeat(16), parentSpanId: rootId, status: { code: 2 }, attributes: attributes({
    'gen_ai.framework': 'dify', 'node.type': 'tool', 'gen_ai.tool.name': 'lookup_order',
  }) };
  const other = { ...model, spanId: 'c'.repeat(16), attributes: [...model.attributes, ...attributes({ 'agent.insight.framework': 'foreign' })] };
  const { detail, executions: [execution] } = await replayCollectorTrace({ resourceSpans: [{
    resource: { attributes: attributes({ 'service.name': 'langgenius/dify' }) }, scopeSpans: [{ spans: [root, model, tool, other] }],
  }] });
  const [workflow, llm, call, foreign] = detail.spans;
  assert.equal(detail.rootSpanId, rootId);
  assert.equal(execution.framework, 'dify');
  assert.equal(execution.llmCalls, 1);
  assert.equal(execution.tokens, 15);
  assert.equal(execution.toolCallErrorCount, 1);
  assert.equal(workflow.attributes['agent_insight.framework'], 'dify');
  assert.equal(llm.parentSpanId, rootId);
  assert.equal(llm.attributes['gen_ai.operation.name'], 'chat');
  assert.equal(llm.attributes.input, '{"question":"What is the order status?"}');
  assert.equal(llm.attributes.output, '{"answer":"Dispatched"}');
  assert.equal(llm.attributes['output.value'], llm.attributes.output);
  assert.equal(llm.attributes['gen_ai.usage.input_tokens'], '11');
  assert.equal(call.attributes['gen_ai.operation.name'], 'execute_tool');
  assert.equal(call.attributes['otel.status_code'], 'ERROR');
  assert.equal(foreign.attributes['agent_insight.framework'], 'foreign');
  assert.equal(foreign.attributes['gen_ai.operation.name'], undefined);
  const [foreignInDifyResource] = parseOtlp({ resourceSpans: [{
    resource: { attributes: attributes({ 'agent_insight.framework': 'dify' }) }, scopeSpans: [{ spans: [other] }],
  }] });
  assert.equal(foreignInDifyResource.attributes['agent_insight.framework'], 'foreign');
  assert.equal(foreignInDifyResource.attributes['gen_ai.operation.name'], undefined);
});

test('Dify Agent trajectory retains native final output and aggregate token counts', async () => {
  const attributes = Object.entries({
    'dify.agent_id': 'agent-1', final_result: 'Dispatched', 'gen_ai.usage.input_tokens': '11',
    'gen_ai.aggregated_usage.input_tokens': '14', 'gen_ai.aggregated_usage.output_tokens': '4',
  }).map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const { detail: { spans: [item] }, executions: [execution] } = await replayCollectorTrace(packet([
    { ...span, parentSpanId: undefined, name: 'Dify Agent trajectory', attributes },
  ]));
  assert.equal(execution.output, 'Dispatched');
  assert.equal(execution.tokens, 15);
  assert.equal(item.attributes['agent_insight.framework'], 'dify');
  assert.equal(item.attributes.output, 'Dispatched');
  assert.equal(item.attributes['gen_ai.usage.input_tokens'], '11');
  assert.equal(item.attributes['gen_ai.usage.output_tokens'], '4');
});

test('collector OTLP aliases feed the shared projection and keep explicit GenAI fields', () => {
  const attrs = (values: Record<string, string>) => Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const [root, model, tool, skipped] = parseOtlp({ resourceSpans: [{
    resource: { attributes: attrs({ 'agent.insight.framework': 'codex', 'session.id': 'fixture-session' }) },
    scopeSpans: [{ spans: [
      { ...span, attributes: attrs({ 'agent.insight.kind': 'agent', 'input.value': 'find order', 'output.value': 'shipped' }) },
      { ...span, spanId: 'b'.repeat(16), parentSpanId: span.spanId, attributes: attrs({
        'agent.insight.kind': 'llm', 'llm.model_name': 'legacy-model', 'llm.token_count.prompt': '14',
        'llm.token_count.completion': '4', 'llm.token_count.total': '18', 'gen_ai.request.model': 'reported-model',
        'gen_ai.usage.input_tokens': '0',
      }) },
      { ...span, spanId: 'c'.repeat(16), parentSpanId: span.spanId, attributes: attrs({
        'agent.insight.framework': 'qwencode', 'agent.insight.trace_type': 'mcp', 'tool.name': 'lookup_order',
        'tool.arguments': '{"id":"A-1024"}', 'tool.output': 'shipped', 'tool.status': 'failed',
      }) },
      { ...span, spanId: 'd'.repeat(16), parentSpanId: span.spanId, attributes: attrs({
        'agent.insight.trace_type': 'plan', 'openinference.span.kind': 'TOOL',
      }) },
    ] }],
  }] });
  assert.equal(root.attributes['agent_insight.framework'], 'codex');
  assert.equal(root.attributes['gen_ai.conversation.id'], 'fixture-session');
  assert.equal(root.attributes['gen_ai.operation.name'], 'invoke_agent');
  assert.equal(root.attributes.input, 'find order');
  assert.equal(root.attributes.output, 'shipped');
  assert.equal(model.attributes['gen_ai.operation.name'], 'chat');
  assert.equal(model.attributes['gen_ai.request.model'], 'reported-model');
  assert.equal(model.attributes['gen_ai.usage.input_tokens'], '0');
  assert.equal(model.attributes['gen_ai.usage.output_tokens'], '4');
  assert.equal(tool.attributes['agent_insight.framework'], 'qwencode');
  assert.equal(tool.attributes['gen_ai.operation.name'], 'execute_tool');
  assert.equal(tool.attributes['gen_ai.tool.name'], 'lookup_order');
  assert.equal(tool.attributes['gen_ai.tool.call.arguments'], '{"id":"A-1024"}');
  assert.equal(tool.attributes['gen_ai.tool.call.result'], 'shipped');
  assert.equal(tool.attributes['otel.status_code'], 'ERROR');
  assert.equal(skipped.attributes['gen_ai.operation.name'], undefined);
});

test('OpenClaw OTLP identifies the framework and separates aggregate token usage', async () => {
  const { detail, executions: [execution] } = await replayCollectorTrace({ resourceSpans: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'openclaw' } }] },
    scopeSpans: [{ spans: [
      { ...span, spanId: span.parentSpanId, parentSpanId: undefined, name: 'openclaw.run',
        attributes: otlpTextAttributes({ 'openclaw.sessionId': 'legacy-native-session' }) },
      { ...span, name: 'openclaw.model.usage', attributes: [
        { key: 'openclaw.sessionId', value: { stringValue: 'legacy-native-session' } },
        { key: 'openclaw.model', value: { stringValue: 'model' } },
        { key: 'openclaw.tokens.input', value: { intValue: '11' } },
        { key: 'openclaw.tokens.output', value: { intValue: '4' } },
      ] },
      { ...span, spanId: 'a'.repeat(16), name: 'openclaw.model.call', attributes: [
        { key: 'gen_ai.operation.name', value: { stringValue: 'chat' } },
        { key: 'gen_ai.request.model', value: { stringValue: 'actual-model' } },
        { key: 'gen_ai.usage.input_tokens', value: { intValue: '11' } },
        { key: 'gen_ai.usage.output_tokens', value: { intValue: '5' } },
      ] },
    ] }],
  }] });
  const [, usage, call] = detail.spans;
  assert.equal(detail.rootSpanId, span.parentSpanId);
  assert.equal(execution.model, 'actual-model');
  assert.equal(execution.tokens, 16);
  assert.equal(execution.llmCalls, 1);
  assert.equal(usage.attributes['agent_insight.framework'], 'openclaw');
  assert.equal(usage.attributes['gen_ai.operation.name'], 'chat');
  assert.equal(usage.attributes['agent_insight.model.aggregate'], true);
  assert.equal(usage.attributes['gen_ai.conversation.id'], 'legacy-native-session');
  assert.equal(usage.attributes['gen_ai.request.model'], 'model');
  assert.equal(usage.attributes['gen_ai.usage.input_tokens'], '11');
  assert.equal(call.attributes['agent_insight.model.aggregate'], undefined);
});

test('Qwen Code spans exported under the installed service name retain framework and tool information', async () => {
  const { detail, executions: [execution] } = await replayCollectorTrace({ resourceSpans: [{
    resource: { attributes: otlpTextAttributes({ 'service.name': 'qwencode' }) },
    scopeSpans: [{ spans: [
      { ...span, spanId: span.parentSpanId, parentSpanId: undefined, name: 'Qwen session',
        attributes: otlpTextAttributes({ 'gen_ai.operation.name': 'invoke_agent', 'session.id': 'qwen-fixture' }) },
      { ...span, name: 'read_file', attributes: otlpTextAttributes({
        'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'read_file', 'gen_ai.tool.call.result': 'order shipped',
      }) },
      { ...span, spanId: 'a'.repeat(16), attributes: otlpTextAttributes({ 'agent.insight.framework': 'foreign' }) },
    ] }],
  }] });
  const [, tool, other] = detail.spans;
  assert.equal(execution.framework, 'qwencode');
  assert.equal(execution.taskId, 'qwen-fixture');
  assert.deepEqual(execution.toolCalls?.map(({ name }) => name), ['read_file']);
  assert.equal(tool.parentSpanId, detail.rootSpanId);
  assert.equal(tool.attributes['agent_insight.framework'], 'qwencode');
  assert.equal(tool.attributes['gen_ai.tool.call.result'], 'order shipped');
  assert.equal(other.attributes['agent_insight.framework'], 'foreign');
});

test('a JiuwenSwarm native OTLP report keeps agent, model, and tool evidence in the same Trace', async () => {
  const rootId = 'a'.repeat(16);
  const userMessage = '[{"role":"user","parts":[{"type":"text","content":"Check the order"}]}]';
  const assistantMessage = '[{"role":"assistant","parts":[{"type":"text","content":"The order shipped"}]}]';
  const { detail, executions: [execution] } = await replayCollectorTrace({ resourceSpans: [{
    resource: { attributes: otlpTextAttributes({ 'service.name': 'jiuwenswarm' }) },
    scopeSpans: [{ scope: { name: 'openjiuwen' }, spans: [
      { ...span, spanId: rootId, parentSpanId: undefined, name: 'invoke_agent order-agent', attributes: otlpTextAttributes({
        'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'order-agent', 'session.id': 'jiuwen-order-session',
      }) },
      { ...span, name: 'chat fixture', parentSpanId: rootId, attributes: [
        ...otlpTextAttributes({ 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'fixture',
          'gen_ai.input.messages': userMessage, 'gen_ai.output.messages': assistantMessage }),
        { key: 'gen_ai.usage.input_tokens', value: { intValue: '12' } },
        { key: 'gen_ai.usage.output_tokens', value: { intValue: '5' } },
      ] },
      { ...span, spanId: 'c'.repeat(16), parentSpanId: rootId, name: 'execute_tool lookup_order', status: { code: 2 },
        attributes: otlpTextAttributes({
          'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'lookup_order', 'gen_ai.tool.call.arguments': '{"id":"A42"}',
        }) },
    ] }],
  }] });
  const [agent, model, tool] = detail.spans;
  assert.equal(detail.rootSpanId, rootId);
  assert.equal(execution.agentName, 'order-agent');
  assert.equal(execution.model, 'fixture');
  assert.equal(execution.tokens, 17);
  assert.equal(execution.toolCallErrorCount, 1);
  assert.deepEqual([agent, model, tool].map(item => item.attributes['agent_insight.framework']), ['jiuwen', 'jiuwen', 'jiuwen']);
  assert.deepEqual([agent, model, tool].map(item => item.traceId), [span.traceId, span.traceId, span.traceId]);
  assert.equal(agent.attributes['gen_ai.conversation.id'], 'jiuwen-order-session');
  assert.equal(model.parentSpanId, agent.spanId);
  assert.equal(model.attributes['gen_ai.input.messages'], userMessage);
  assert.equal(model.attributes['gen_ai.output.messages'], assistantMessage);
  assert.equal(model.attributes['gen_ai.usage.input_tokens'], '12');
  assert.equal(model.attributes['gen_ai.usage.output_tokens'], '5');
  assert.equal(tool.parentSpanId, agent.spanId);
  assert.equal(tool.attributes['gen_ai.tool.name'], 'lookup_order');
  assert.equal(tool.attributes['otel.status_code'], 'ERROR');
});

function otlpTextAttributes(values: Record<string, string>) {
  return Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));
}

test('coalesces the legacy Codex collector execution snapshots and equivalent rollout copies', () => {
  const identities = {
    'agent.insight.framework': 'codex', 'agent.insight.event_id': 'root-event',
    'codex.execution.id': 'run-1', 'codex.source.thread_id': 'thread-1',
    'codex.source.execution_id': 'turn-1',
  };
  const timing = { ...span, name: 'agent.codex', parentSpanId: undefined };
  const root = {
    ...timing, endTimeUnixNano: span.startTimeUnixNano,
    attributes: otlpTextAttributes({ ...identities, 'agent.insight.lifecycle': 'execution', 'codex.lifecycle.event_type': 'execution_snapshot',
      'codex.execution.status': 'in_progress', 'codex.input.history': '[]', 'tool.outcome': 'in_progress' }),
  };
  const finished = {
    ...timing, attributes: otlpTextAttributes({ ...identities, 'agent.insight.lifecycle': 'execution',
      'codex.lifecycle.event_type': 'execution_snapshot', 'codex.execution.status': 'completed',
      'codex.input.history': '["check order"]', 'input.value': 'check order', 'output.value': 'shipped', 'tool.outcome': 'completed' }),
  };
  const call = {
    ...span, name: 'llm.codex', spanId: 'd'.repeat(16), parentSpanId: root.spanId, endTimeUnixNano: span.startTimeUnixNano,
    attributes: otlpTextAttributes({ ...identities, 'agent.insight.event_id': 'model-event', 'agent.insight.kind': 'llm',
      'codex.content.source': 'rollout', 'output.value': 'shipped' }),
  };
  const delayedCopy = {
    ...call, startTimeUnixNano: '1794441600001000000', endTimeUnixNano: '1794441600001000000',
  };
  for (const batch of [[root, finished, call, delayedCopy], [finished, root, delayedCopy, call]]) {
    const result = parseOtlp(packet(batch));
    assert.equal(result.length, 2);
    assert.equal(result[0].attributes['codex.execution.status'], 'completed');
    assert.equal(result[0].attributes.output, 'shipped');
    assert.equal(result[1].startTimeUnixNano, call.startTimeUnixNano);
  }
  assert.throws(() => parseOtlp(packet([root, { ...finished, attributes: finished.attributes.map(attribute =>
    attribute.key === 'codex.source.thread_id' ? { ...attribute, value: { stringValue: 'another-thread' } } : attribute) }])), /Conflicting copies/);
  assert.throws(() => parseOtlp(packet([call, { ...delayedCopy, attributes: call.attributes.map(attribute =>
    attribute.key === 'output.value' ? { ...attribute, value: { stringValue: 'different output' } } : attribute) }])), /Conflicting copies/);
});

test('repairs the legacy Codex parent ID without replacing real tool and child links', () => {
  const execution = 'thread-main:turn:turn-1';
  const id = (digits: number, ...parts: string[]) => createHash('sha256').update(parts.join('\u001f')).digest('hex').slice(0, digits);
  const executionTraceId = id(32, 'codex', execution);
  const canonicalRoot = id(16, 'codex-lifecycle', execution);
  const legacyRoot = id(16, 'thread-main', 'turn-1', 'root');
  const identities = { 'agent.insight.framework': 'codex', 'codex.execution.id': execution };
  const childId = 'b'.repeat(16);
  const [root, tool, child, llm, standard] = parseOtlp(packet([
    { ...span, traceId: executionTraceId, spanId: canonicalRoot, name: 'agent.codex', parentSpanId: undefined,
      attributes: otlpTextAttributes({ ...identities, 'agent.insight.lifecycle': 'execution', 'codex.lifecycle.event_type': 'execution_snapshot' }) },
    { ...span, traceId: executionTraceId, name: 'tool.read', parentSpanId: legacyRoot, attributes: otlpTextAttributes({
      ...identities, 'agent.insight.event_id': 'tool', 'agent.insight.kind': 'tool',
    }) },
    { ...span, traceId: executionTraceId, name: 'agent.verifier', spanId: childId, parentSpanId: legacyRoot, attributes: otlpTextAttributes({
      ...identities, 'agent.insight.event_id': 'child', 'agent.insight.kind': 'subagent',
      'codex.agent.id': 'thread-child', 'codex.agent.name': 'verifier',
    }) },
    { ...span, traceId: executionTraceId, name: 'llm.codex', spanId: 'c'.repeat(16), parentSpanId: childId, attributes: otlpTextAttributes({
      ...identities, 'agent.insight.event_id': 'child-model', 'agent.insight.kind': 'llm',
    }) },
    { ...span, name: 'Independent OTLP tool', spanId: 'd'.repeat(16), parentSpanId: legacyRoot },
  ]));
  assert.equal(root.spanId, canonicalRoot);
  assert.equal(tool.parentSpanId, canonicalRoot);
  assert.equal(child.parentSpanId, canonicalRoot);
  assert.equal(child.attributes['gen_ai.operation.name'], 'invoke_agent');
  assert.equal(child.attributes['gen_ai.agent.name'], 'verifier');
  assert.equal(child.attributes.subagentSessionId, 'thread-child');
  assert.equal(llm.parentSpanId, childId);
  assert.equal(standard.parentSpanId, legacyRoot);
});
