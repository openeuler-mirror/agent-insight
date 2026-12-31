import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { createObservationTransactions } from '../../../../packages/core/observation/adapters/transactions';
import { projectJiuwenRoot } from '../../../../packages/core/observation/adapters/jiuwen-otlp';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { collectDiagnosisSkills } from '../../../../packages/core/diagnosis/application/analyze-trace';
import { parseOtlp, parseTraceImport } from '../../../../packages/core/observation/application/trace-input';
import { buildNativeCollaboration } from '../../../../packages/core/observation/application/native-collaboration';
import { createIndexedExecutionArchive } from '../../../../packages/core/observation/application/indexed-execution-archive';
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

  const oldCall = { 'service.name': 'jiuwenswarm-agent', 'gen_ai.operation.name': 'execute_tool',
    'gen_ai.tool.name': 'skill_tool', 'gen_ai.tool.call.arguments': '{"skill_name":"xlsx"}' };
  const archived = [oldCall, { ...oldCall, 'service.name': 'opencode' }, { ...oldCall, 'gen_ai.tool.name': 'read_file' },
    { ...oldCall, kind: 'skill', 'skill.name': 'xlsx', 'skill.version': 5 }];
  const calls = archived.map((attributes, i) => ({ ...spans[0], spanId: String(i + 4).repeat(16), attributes }));
  const legacy = JSON.parse(new TextDecoder().decode(serializeTraceBundle(span.traceId, [spans[1], ...calls])));
  const imported = parseTraceImport(legacy, 'legacy').spans;
  assert.deepEqual(imported[1].attributes, { ...oldCall, kind: 'skill', 'skill.name': 'xlsx' });
  assert.equal(imported[1].parentSpanId, spans[1].spanId);
  assert.deepEqual(imported.slice(2).map(item => item.attributes), archived.slice(1));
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
  const conversations = createCollectorReplay();
  for (const run of ['7', '8', '7']) await conversations.ingest('traces', packet([{
    ...span, traceId: run.repeat(32), parentSpanId: undefined, name: 'Dify Agent trajectory',
    attributes: [...attributes, { key: 'gen_ai.conversation.id', value: { stringValue: 'dify-thread' } }],
  }]));
  const results = await conversations.read();
  assert.equal(results.length, 2);
  assert.ok(results.every(({ executions: [row] }) => row.tokens === 15 && row.taskId === 'dify-thread'));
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
      ...['b', 'c'].map((prefix, index) => ({ ...span, spanId: prefix.repeat(16), name: 'qwen-code.interaction',
        startTimeUnixNano: String(1794441600000000000n + BigInt(index) * 61000000000n),
        endTimeUnixNano: String(1794441601000000000n + BigInt(index) * 61000000000n),
        attributes: otlpTextAttributes({ 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'fixture',
          input: 'Prompt ' + index, output: 'Answer ' + index }) })),

    ] }],
  }] });
  const [, tool, other] = detail.spans;
  assert.equal(execution.framework, 'qwencode');
  assert.equal(execution.taskId, 'qwen-fixture');
  assert.equal(execution.llmCalls, 2);
  assert.deepEqual(detail.spans.filter(s => s.name === 'qwen-code.interaction').map(s => [s.parentSpanId, s.attributes.output]),
    [[detail.rootSpanId, 'Answer 0'], [detail.rootSpanId, 'Answer 1']]);
  assert.deepEqual(execution.toolCalls?.map(({ name }) => name), ['read_file']);
  assert.equal(tool.parentSpanId, detail.rootSpanId);
  assert.equal(tool.attributes['agent_insight.framework'], 'qwencode');
  assert.equal(tool.attributes['gen_ai.tool.call.result'], 'order shipped');
  assert.equal(other.attributes['agent_insight.framework'], 'foreign');
});

test('new and unmarked Benchmark OTLP reports keep OpenCode and xiaoO span semantics', () => {
  const rootId = 'a'.repeat(16);
  const modelId = 'b'.repeat(16);
  for (const framework of ['opencode', 'xiaoo'] as const) {
    const kind = framework === 'opencode' ? 'openinference.span.kind' : 'gen_ai.span.kind';
    const typed = (label: string, fields: Record<string, string> = {}) => otlpTextAttributes({
      [kind]: framework === 'opencode' ? label.toUpperCase() : label,
      ...(framework === 'xiaoo' && { 'witty.agent.name': 'xiaoo' }), ...fields,
    });
    const raw = [
      { ...span, spanId: rootId, parentSpanId: undefined, name: framework,
        attributes: typed('agent', framework === 'opencode'
          ? { 'atif.schema_version': 'ATIF-v1.7', framework, 'agent.name': 'build' } : {}) },
      { ...span, spanId: modelId, parentSpanId: rootId, name: 'fixture/model',
        attributes: typed('llm', framework === 'opencode' ? { 'llm.model_name': 'fixture/model',
          'llm.token_count.prompt': '12', 'llm.token_count.completion': '5' } : {
          'gen_ai.request.model': 'fixture/model', 'gen_ai.usage.input_tokens': '12', 'gen_ai.usage.output_tokens': '5',
        }) },
      { ...span, parentSpanId: modelId, name: 'read', attributes: typed('tool', {
        'tool.name': 'read', 'tool.arguments': '{"file":"fixture"}', 'tool.result': 'ok',
      }) },
    ];
    for (const declared of [true, false]) {
      const [agent, model, tool] = parseOtlp({ resourceSpans: [{ resource: { attributes: otlpTextAttributes({
        'service.name': 'harbor', ...(declared && { 'agent.insight.framework': framework }),
      }) }, scopeSpans: [{ spans: raw }] }] });
      assert.deepEqual([agent, model, tool].map(item => item.attributes['gen_ai.operation.name']),
        ['invoke_agent', 'chat', 'execute_tool']);
      assert.ok([agent, model, tool].every(item => item.attributes['agent_insight.framework'] === framework));
      assert.equal(agent.attributes['agent.name'], framework === 'opencode' ? 'build' : 'xiaoo');
      assert.equal(model.attributes['gen_ai.request.model'], 'fixture/model');
      assert.equal(model.attributes['gen_ai.usage.input_tokens'], '12');
      assert.equal(model.attributes['gen_ai.usage.output_tokens'], '5');
      assert.equal(tool.attributes['gen_ai.tool.name'], 'read');
      assert.equal(tool.attributes['gen_ai.tool.call.arguments'], '{"file":"fixture"}');
      assert.equal(tool.attributes['gen_ai.tool.call.result'], 'ok');
      assert.deepEqual([agent, model, tool].map(item => [item.traceId, item.spanId, item.parentSpanId]),
        raw.map(item => [item.traceId, item.spanId, item.parentSpanId]));
    }
  }
  const [unrecognized] = parseOtlp({ resourceSpans: [{
    resource: { attributes: otlpTextAttributes({ 'service.name': 'harbor' }) },
    scopeSpans: [{ spans: [{ ...span, attributes: otlpTextAttributes({ 'openinference.span.kind': 'LLM' }) }] }],
  }] });
  assert.equal(unrecognized.attributes['gen_ai.operation.name'], undefined);
});

test('JiuwenSwarm OTLP keeps Agent evidence and discards standalone HTTP Traces', async t => {
  const rootId = 'a'.repeat(16);
  const userMessage = '[{"role":"user","parts":[{"type":"text","content":"Check the order"}]}]';
  const assistantMessage = '[{"role":"assistant","parts":[{"type":"text","content":"The order shipped"}]}]';
  const resource = (spans: unknown[], service = 'jiuwenswarm') => ({
    resource: { attributes: otlpTextAttributes({ 'service.name': service }) },
    scopeSpans: [{ spans }],
  });
  const healthTrace = '9'.repeat(32);
  const healthSpan = { ...span, traceId: healthTrace, parentSpanId: undefined, name: 'GET /api/v1/health',
    attributes: otlpTextAttributes({ 'http.request.method': 'GET', 'url.path': '/api/v1/health' }) };
  const healthSend = { ...healthSpan, spanId: '7'.repeat(16), parentSpanId: healthSpan.spanId,
    name: 'GET /api/v1/health http send', attributes: otlpTextAttributes({ 'asgi.event.type': 'http.response.start' }) };
  const empty = createCollectorReplay();
  assert.equal(await empty.ingest('traces', { resourceSpans: [resource([healthSpan, healthSend])] }), undefined);
  assert.deepEqual(await empty.read(), []);
  assert.equal(parseOtlp({ resourceSpans: [resource([healthSpan], 'other-service')] }).length, 1);
  const request = { ...healthSpan, spanId: rootId, name: 'POST /api/v1/sessions',
    attributes: otlpTextAttributes({ 'http.request.method': 'POST', 'url.path': '/api/v1/sessions' }) };
  const projects = { ...request, name: 'GET /api/v1/projects', attributes: otlpTextAttributes({ 'http.request.method': 'GET' }) };
  const dependencies = { ...projects, spanId: 'b'.repeat(16), parentSpanId: rootId, name: 'fastapi.dependencies', attributes: [] };
  const endpoint = { ...dependencies, spanId: 'c'.repeat(16), name: 'fastapi.endpoint' };
  const browse = [projects, dependencies, endpoint];
  assert.deepEqual(parseOtlp({ resourceSpans: [resource(browse)] }), []);
  assert.deepEqual(parseOtlp({ resourceSpans: [resource([endpoint])] }), []);
  const server = { ...endpoint, kind: 2, attributes: [
    ...otlpTextAttributes({ kind: 'server', 'agent.name': 'order' }), { key: 'executionId', value: { doubleValue: 7 } },
  ] };
  assert.deepEqual(parseOtlp({ resourceSpans: [resource([server])] }), []);
  const event = (fields: Record<string, string>) => ({ ...endpoint, attributes: otlpTextAttributes(fields) });
  for (const plain of [event({ input: 'query', output: 'ok', content: 'projects' }), event({ role: 'user', content: ' \t' }),
    event({ kind: 'server', role: 'admin', content: 'projects' }), event({ role: 'assistant' }),
    event({ role: 'user', content: '\u3000' }), { ...endpoint, attributes: [
      ...otlpTextAttributes({ role: 'user' }), { key: 'content', value: { doubleValue: 1 } },
    ] }]) {
    assert.deepEqual(parseOtlp({ resourceSpans: [resource([plain])] }), []);
  }
  for (const service of ['opencode', 'claude-code']) {
    assert.equal(parseOtlp({ resourceSpans: [resource(browse, service)] }).length, 3);
  }
  const httpTool = { ...request, attributes: otlpTextAttributes({ kind: 'tool', 'http.method': 'POST' }) };
  assert.deepEqual(parseOtlp({ resourceSpans: [resource([httpTool])] }), []);
  const sessions = { ...projects, name: 'GET /api/v1/projects/{project_id}/sessions' };
  const internal = { ...endpoint, name: 'FastAPI.test_internal' };
  assert.deepEqual(parseOtlp({ resourceSpans: [resource([sessions, internal])] }), []);
  assert.equal(parseOtlp({ resourceSpans: [resource(browse, 'other-service')] }).length, 3);
  for (const business of [
    { ...endpoint, name: 'fastapiXendpoint' },
    { ...endpoint, attributes: otlpTextAttributes({ kind: 'agent' }) },
    { ...endpoint, attributes: otlpTextAttributes({ executionId: 'order-run' }) },
    { ...internal, attributes: otlpTextAttributes({ 'gen_ai.operation.name': 'execute_tool' }) },
    { ...endpoint, attributes: otlpTextAttributes({ 'openjiuwen.trajectory.record.kind': 'agent' }) },
  ]) {
    assert.equal(parseOtlp({ resourceSpans: [resource([projects, dependencies, business])] }).length, 3);
  }
  const forced = { key: 'openjiuwen.span.forced_close', value: { boolValue: true } };
  const receive = { ...healthSend, name: 'POST /api/v1/chat/completions http receive', attributes: [forced] };
  assert.deepEqual(parseOtlp({ resourceSpans: [resource([{ ...request, attributes: [...request.attributes, forced] }, receive])] }), []);
  assert.deepEqual(parseOtlp({ resourceSpans: [resource([request])] }), []);
  assert.equal(parseOtlp({ resourceSpans: [resource([request], 'other-service')] }).length, 1);
  const turn = { ...request, name: 'agent.agent.web_1', spanId: '8'.repeat(16), parentSpanId: rootId, attributes: [
    ...otlpTextAttributes({ 'openjiuwen.execution.subject.kind': 'main_agent', 'openjiuwen.trajectory.record.kind': 'turn',
      'gen_ai.conversation.id': 'web_1', 'openjiuwen.span.input': 'Order', 'openjiuwen.request.id': 'request1' }),
    { key: 'openjiuwen.trace.root', value: { boolValue: true } },
  ] };
  const wrapped = await replayCollectorTrace({ resourceSpans: [resource([request, turn, healthSend])] });
  assert.equal(wrapped.detail.rootSpanId, turn.spanId);
  assert.equal(wrapped.detail.spans.find(item => item.spanId === rootId)?.parentSpanId, turn.spanId);
  assert.equal(wrapped.executions[0].taskId, 'web_1');
  assert.equal(wrapped.executions[0].input, 'Order');

  const replay = createCollectorReplay();
  const envelope = [request, dependencies, endpoint];
  assert.equal(await replay.ingest('traces', { resourceSpans: [resource(envelope)] }), undefined);
  assert.deepEqual(await replay.read(), []);
  await replay.ingest('traces', { resourceSpans: [resource([turn])] });
  const [late] = await replay.read();
  assert.deepEqual(late.executions.map(row => row.taskId), ['web_1']);
  await replay.ingest('traces', { resourceSpans: [resource([...envelope, turn])] });
  const [complete] = await replay.read();
  assert.deepEqual(complete.executions.map(row => row.taskId), ['web_1']);
  assert.deepEqual(complete.detail.spans.map(item => item.spanId).sort(), [turn.spanId, rootId, dependencies.spanId, endpoint.spanId].sort());
  assert.equal(complete.detail.rootSpanId, turn.spanId);

  const parent = { ...projects, name: 'invoke_agent', attributes: otlpTextAttributes({ 'gen_ai.operation.name': 'invoke_agent' }) };
  const batch = (...spans: unknown[]) => ({ resourceSpans: [resource(spans)] });
  for (const kind of ['tool', 'llm']) {
    await t.test(`keeps a FastAPI ${kind} across batch order and retries`, async () => {
      const call = { ...endpoint, status: { code: 2 }, attributes: otlpTextAttributes({
        kind, input: 'check', output: 'failed', ...(kind === 'llm' ? { model: 'fixture' } : { toolName: 'lookup_order' }),
      }) };
      const expected = await replayCollectorTrace(batch(parent, call));
      assert.equal(expected.detail.spans.length, 2);
      for (const order of [[parent, call], [call, parent]]) {
        const split = createCollectorReplay();
        for (const item of order) await split.ingest('traces', batch(item));
        assert.deepEqual(new Set((await split.read())[0].detail.spans), new Set(expected.detail.spans));
        await split.ingest('traces', batch(call));
        const [{ detail, executions: [row] }] = await split.read();
        assert.equal(detail.rootSpanId, parent.spanId);
        assert.deepEqual(new Set(detail.spans), new Set(expected.detail.spans));
        assert.deepEqual([row.toolCallCount, row.toolCallErrorCount, row.llmCalls, row.model],
          kind === 'tool' ? [1, 1, 0, undefined] : [0, 0, 1, 'fixture']);
      }
    });
  }
  assert.equal(parseOtlp(batch({ ...httpTool, name: 'FastAPI.endpoint' })).length, 1);
  for (const kind of ['task', 'execute_tool', 'execute_skill', 'invoke_agent', 'execute_agent']) {
    assert.equal(parseOtlp(batch(event({ kind }))).length, 1, kind);
  }
  const skill = { ...event({ kind: 'skill', 'skill.name': 'xlsx', 'skill.version': '2' }), status: { code: 2 } };
  const [failure] = parseOtlp(batch(skill));
  assert.equal(failure.attributes['otel.status_code'], 'ERROR');
  assert.deepEqual(collectDiagnosisSkills([failure]), [{ name: 'xlsx', version: 2, digest: undefined }]);
  const messages = createCollectorReplay();
  const worker = { ...parent, spanId: dependencies.spanId, parentSpanId: rootId, name: 'agent.worker' };
  await messages.ingest('traces', batch(parent, worker));
  for (const [role, content, spanId] of [['user', 'check order', endpoint.spanId], ['assistant', 'shipped', 'd'.repeat(16)]]) {
    await messages.ingest('traces', batch({ ...event({ role, content }), spanId, parentSpanId: worker.spanId }));
  }
  const [{ executions }] = await messages.read();
  assert.deepEqual([executions[1].input, executions[1].output], ['check order', 'shipped']);
  assert.equal(parseOtlp(batch(event({ role: 'human', input: 'question' }))).length, 1);
  assert.equal(parseOtlp(batch(event({ role: 'system', content: 'policy' }))).length, 1);

  const mixed = { resourceSpans: [resource([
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
      { ...healthSpan, traceId: span.traceId, spanId: '6'.repeat(16), parentSpanId: rootId },
      healthSpan, healthSend,
    ])] };
  const { detail, executions: [execution] } = await replayCollectorTrace(mixed);
  const [agent, model, tool, agentHttp] = detail.spans;
  assert.equal(agentHttp.spanId, '6'.repeat(16));
  assert.equal(agentHttp.parentSpanId, rootId);
  assert.equal(detail.spans.length, 4);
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

function jiuwenWorkbookCall(id: string, result: string, extra: Record<string, string> = {}) {
  return { ...span, spanId: id.repeat(16), name: 'execute_tool skill_tool', attributes: otlpTextAttributes({
    'service.name': 'jiuwenswarm-agent', 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'skill_tool',
    'gen_ai.tool.call.arguments': '{"skill_name":"xlsx"}', 'gen_ai.tool.call.result': result, ...extra,
  }) };
}

test('Jiuwen explicit version cannot bind a different Skill returned by skill_tool', async t => {
  const content = '---\nname: xlsx\n---\nRead a workbook.\n';
  const hash = createHash('sha256').update(content).digest('hex');
  for (const digest of [undefined, 'sha256:' + 'c'.repeat(64)]) {
    await t.test(digest ? 'with explicit digest' : 'without explicit digest', () => {
      const pin = { 'skill.name': 'xlsx', 'skill.version': 'v2', ...(digest && { 'skill.digest': digest }) };
      const result = (skill_name: string, skill_content: string, truncated = false) =>
        JSON.stringify({ success: true, data: { skill_name, skill_content, truncated } });
      const response = result('pptx', '---\nname: pptx\n---\nCreate slides.\n');
      const [mismatch, match, partial] = parseOtlp(packet([
        jiuwenWorkbookCall('4', response, pin),
        jiuwenWorkbookCall('5', result('xlsx', content), pin),
        jiuwenWorkbookCall('6', result('xlsx', content.slice(0, 12), true), pin),
      ]));
      assert.deepEqual(collectDiagnosisSkills([match]), [{ name: 'xlsx', version: 2, digest, contentSha256: hash }]);
      assert.deepEqual(collectDiagnosisSkills([partial]), [{ name: 'xlsx', version: 2, digest }]);
      assert.equal(mismatch.attributes['gen_ai.tool.call.arguments'], '{"skill_name":"xlsx"}');
      assert.equal(mismatch.attributes['gen_ai.tool.call.result'], response);
      assert.deepEqual(collectDiagnosisSkills([mismatch]), []);
      assert.equal(mismatch.attributes['agent_insight.skill.binding_unverified'], true);
    });
  }
});

test('Jiuwen rebatching keeps an unregistered call unbound after registering the same Skill', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jiuwen-unregistered-'));
  const db = join(dir, 'trace.db');
  const schema = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(db, schema);
  const runner = createSqliteRunner(db, schema);
  t.after(async () => { await runner.close(); await rm(dir, { recursive: true, force: true }); });
  const digest = 'sha256:' + 'c'.repeat(64);
  let registered = false;
  const replay = createCollectorReplay(undefined, async () => registered ? [{ name: 'xlsx', version: 9, digest }] : [],
    createObservationTransactions(runner, 'fixture'));
  const root = { ...span, name: 'main', spanId: span.parentSpanId, parentSpanId: undefined,
    attributes: otlpTextAttributes({ 'service.name': 'jiuwenswarm-agent', 'gen_ai.operation.name': 'invoke_agent' }) };
  const first = jiuwenWorkbookCall('4', '{"success":true}');
  const fresh = jiuwenWorkbookCall('5', '{"success":true}');
  await replay.ingest('traces', packet([root, first]));
  assert.deepEqual(collectDiagnosisSkills((await replay.read())[0].detail.spans), []);
  registered = true;
  await replay.ingest('traces', packet([first, fresh]));
  const [{ detail }] = await replay.read();
  const original = detail.spans.find(item => item.spanId === first.spanId)!;
  const added = detail.spans.find(item => item.spanId === fresh.spanId)!;
  assert.deepEqual(collectDiagnosisSkills([added]), [{ name: 'xlsx', version: 9, digest }]);
  assert.equal(original.attributes['skill.version'], undefined);
  assert.equal(original.attributes['skill.digest'], undefined);
  assert.deepEqual(collectDiagnosisSkills([original]), []);
});

test('Jiuwen skill_tool survives indexing as a named Skill without requiring team projection', async t => {
  const content = '---\nname: xlsx\nversion: 1.0.0\n---\nread a workbook\n';
  const digest = 'sha256:' + 'c'.repeat(64);
  const tool = (id: string, args: unknown, extra: Record<string, string> = {}) => ({
    ...span, spanId: id.repeat(16), name: 'execute_tool skill_tool',
    attributes: otlpTextAttributes({ 'service.name': 'jiuwenswarm-agent', 'openjiuwen.execution.subject.kind': 'main_agent',
      'openjiuwen.trajectory.record.kind': 'tool', 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'skill_tool',
      'gen_ai.tool.call.arguments': JSON.stringify(args),
      'gen_ai.tool.call.result': JSON.stringify({ success: true, data: { skill_content: content } }), ...extra }),
  });
  const args = { skill_name: 'xlsx' };
  const calls = [
    tool('1', args), tool('2', [[args], { session: 'x' }]),
    tool('8', args, { 'gen_ai.tool.call.result': '{"success":true}' }),
    tool('a', args, { 'gen_ai.tool.call.arguments': "[[{'skill_name':'xlsx'}],{}]",
      'gen_ai.tool.call.result': '{"success":true,"data":{"skill_content":"different","truncated":true}}' }),
  ];
  const others = [
    tool('4', args, { 'gen_ai.tool.name': 'read_file' }),
    tool('5', args, { 'service.name': 'another-runtime' }),
    tool('6', { nested: args }),
    tool('7', args, { 'gen_ai.tool.call.result': '{"success":false}' }),
    { ...tool('9', args), status: { code: 2 } },
    tool('b', args, { 'gen_ai.tool.call.result': JSON.stringify({ success: true, data: { skill_name: 'other', skill_content: content } }) }),
    tool('c', args, { 'gen_ai.operation.name': 'chat', 'openjiuwen.trajectory.record.kind': 'inference' }),
    tool('d', args, { 'agent_insight.skill.content_sha256': '0'.repeat(64) }),
  ];
  const root = { ...span, name: 'main', spanId: span.parentSpanId, parentSpanId: undefined,
    attributes: otlpTextAttributes({ 'service.name': 'jiuwenswarm-agent', 'gen_ai.operation.name': 'invoke_agent' }) };
  await t.test('team history requires the complete package digest, not a matching name', async () => {
    const history = { 'evaluation.team.evidence': 'team.history.get', 'tool.status': 'completed',
      'gen_ai.tool.call.result': '' };
    const team = createCollectorReplay(undefined, async () => [{ name: 'xlsx', version: 7, digest }]);
    await team.ingest('traces', packet([root, tool('1', args, history),
      tool('2', args, { ...history, 'evaluation.team.package_digest': digest }),
      tool('5', args, { ...history, 'evaluation.team.package_digest': 'sha256:' + 'b'.repeat(64) }),
      tool('4', args, { ...history, 'tool.status': 'failed', 'evaluation.team.package_digest': digest }),
    ]));
    const [{ detail }] = await team.read();
    assert.deepEqual(detail.spans.filter(s => s.attributes['skill.version'] === 7).map(s => s.spanId), ['2'.repeat(16)]);
    assert.equal(detail.spans.find(s => s.spanId === '5'.repeat(16))?.attributes['agent_insight.skill.binding_unverified'], true);
  });
  const input = packet([...calls, ...others, root]);
  assert.deepEqual(collectDiagnosisSkills(parseOtlp(packet([tool('e', args, { 'skill.version': '77' })]))), []);
  const pin = { 'skill.name': 'xlsx', 'skill.version': '7', 'skill.digest': digest };
  const [pinned, inconsistent, partialPin] = parseOtlp(packet([
    tool('1', args, pin),
    tool('2', args, { ...pin, 'agent_insight.skill.content_sha256': '0'.repeat(64) }),
    tool('4', args, { ...pin, 'gen_ai.tool.call.result': '{"success":true,"data":{"skill_content":"partial","truncated":true}}' }),
  ]));
  assert.equal(pinned.attributes['agent_insight.skill.content_sha256'], createHash('sha256').update(content).digest('hex'));
  assert.equal(inconsistent.attributes['agent_insight.skill.binding_unverified'], true);
  assert.deepEqual(collectDiagnosisSkills([inconsistent]), []);
  assert.equal(partialPin.attributes['agent_insight.skill.content_sha256'], undefined);
  const raw = parseOtlp(input);
  assert.equal(raw[0].attributes['skill.name'], 'xlsx');
  assert.equal(raw[1].attributes.kind, 'skill');
  for (const item of raw.slice(calls.length, calls.length + 3)) assert.equal(item.attributes['skill.name'], undefined);
  assert.deepEqual(collectDiagnosisSkills(raw), []);

  let lookups = 0;
  const replay = createCollectorReplay(undefined, async (context, requests, verify) => {
    assert.equal(context.principalId, 'collector-fixture');
    assert.deepEqual(requests, ['xlsx']);
    assert.deepEqual(verify, ['xlsx']);
    lookups++;
    return [{ name: 'xlsx', version: 7, digest, contentSha256: createHash('sha256').update(content).digest('hex') }];
  });
  await replay.ingest('traces', input);
  assert.equal(lookups, 1);
  const [{ detail, executions }] = await replay.read();
  assert.deepEqual(executions[0].skills, ['xlsx']);
  assert.equal(lookups, 1, 'indexing must use the accepted binding, not look up the current version again');
  for (const item of detail.spans) {
    const loaded = calls.some(call => call.spanId === item.spanId);
    assert.equal(item.attributes['skill.version'], loaded ? 7 : undefined);
    if (loaded) {
      assert.equal(item.attributes['gen_ai.tool.name'], 'skill_tool');
      assert.equal(item.attributes['agent_insight.skill.content_sha256'], undefined);
      assert.equal(item.attributes['gen_ai.tool.call.result'],
        raw.find(span => span.spanId === item.spanId)?.attributes['gen_ai.tool.call.result']);
    }
  }
  assert.deepEqual(collectDiagnosisSkills(detail.spans), [{ name: 'xlsx', version: 7, digest }]);
  const failed = { status: { code: 2 } };
  const lookup = { ...tool('4', args, { 'gen_ai.tool.name': 'lookup' }), ...failed };
  const load = { ...tool('5', args, { 'gen_ai.tool.call.result': '{"success":false}' }), ...failed };
  const counts = async (reported: Record<string, string>, withSkill = true) => {
    const { executions: [row] } = await replayCollectorTrace(packet([
      { ...root, attributes: [...root.attributes, ...otlpTextAttributes(reported)] }, lookup, ...(withSkill ? [load] : []),
    ]));
    return [row.toolCallCount, row.toolCallErrorCount];
  };
  assert.deepEqual(await counts({ toolCallErrorCount: '2' }), [1, 1]);
  assert.deepEqual(await counts({ toolCallCount: '2' }), [1, 1]);
  assert.deepEqual(await counts({ toolCallCount: '2', toolCallErrorCount: '2' }), [2, 2]);
  assert.deepEqual(await counts({ toolCallCount: '8' }, false), [8, 1]);
  const malformed = createCollectorReplay(undefined, async () => [{ name: 'xlsx', version: 7, digest }]);
  await malformed.ingest('traces', packet([root,
    tool('1', args, { 'gen_ai.tool.call.arguments': "{'metadata':{'skill_name':'xlsx'}}" }),
    tool('2', args, { 'gen_ai.tool.call.result': "{'success': False, 'error':'not found'}" }),
    tool('5', args, { status: 'failed', 'gen_ai.tool.call.result': '{"success":true}' }),
    tool('4', args, { executionStatus: 'timeout', 'gen_ai.tool.call.result': '{"success":true}' }),
  ]));
  const [invalid] = await malformed.read();
  assert.deepEqual(collectDiagnosisSkills(invalid.detail.spans), []);
  assert.equal(invalid.executions[0].toolCallCount, 1);
  const dir = await mkdtemp(join(tmpdir(), 'jiuwen-snapshot-'));
  const db = join(dir, 'trace.db');
  const schema = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(db, schema);
  const runner = createSqliteRunner(db, schema);
  t.after(async () => { await runner.close(); await rm(dir, { recursive: true, force: true }); });
  const receipts = createObservationTransactions(runner, replay.context.projectId);
  let active: number | undefined = 2;
  const rebatch = createCollectorReplay(undefined, async () => {
    if (active === undefined) throw Error('Catalog temporarily unavailable');
    return active ? [{ name: 'xlsx', version: active, digest, contentSha256: createHash('sha256').update(content).digest('hex') }] : [];
  }, receipts);
  const first = tool('1', args, { 'gen_ai.tool.call.result': '{"success":true}' });
  const fresh = tool('2', args, { 'gen_ai.tool.call.result': '{"success":true}' });
  await rebatch.ingest('traces', packet([root, first]));
  active = 3;
  const enriched = (spans: unknown[]) => ({ resourceSpans: [{
    resource: { attributes: otlpTextAttributes({ 'deployment.environment.name': 'test' }) }, scopeSpans: [{ spans }],
  }] });
  await rebatch.ingest('traces', enriched([first, fresh]));
  const versions = async () => (await rebatch.read())[0].detail.spans.filter(s => s.attributes['skill.name'])
    .sort((a, b) => a.spanId.localeCompare(b.spanId)).map(s => s.attributes['skill.version']);
  assert.deepEqual(await versions(), [2, 3]);
  active = 0;
  await rebatch.ingest('traces', packet([first, others[0]]));
  assert.deepEqual(await versions(), [2, 3]);
  active = 4;
  await rebatch.ingest('traces', packet([tool('1', args, { 'gen_ai.tool.call.result': '{"success":false}' })]));
  assert.deepEqual(await versions(), [undefined, 3]);

  const missing = tool('5', args, { 'gen_ai.tool.call.result': '{"success":true}' });
  const unregistered = tool('6', args);
  const unavailable = tool('7', args);
  active = 0;
  await rebatch.ingest('traces', packet([missing, unregistered]));
  active = undefined;
  await rebatch.ingest('traces', packet([unavailable]));
  active = 5;
  await rebatch.ingest('traces', packet([missing, unregistered, unavailable, tool('8', args)]));
  assert.deepEqual(await versions(), [undefined, 3, undefined, undefined, undefined, 5]);
  const latest = (await receipts.read('observation.trace-batches', rebatch.context, { traceId: span.traceId })).at(-1)!;
  const row = await receipts.read('observation.receipt', rebatch.context, { id: latest.receipt_id });
  const snapshots = JSON.parse(row!.artifact_ref).skillBindings;
  assert.deepEqual(snapshots.map((item: { reason?: string }) => item.reason),
    ['no_active_version', 'no_active_version', 'lookup_failed', undefined]);
  await rebatch.ingest('traces', packet([tool('5', args)]));
  assert.deepEqual(await versions(), [undefined, 3, 5, undefined, undefined, 5]);
  const byCallId = (id: string) => tool('9', { ...args, action: 'open' }, { 'gen_ai.tool.call.id': id });
  await rebatch.ingest('traces', packet([byCallId('first')]));
  active = 6;
  await rebatch.ingest('traces', packet([tool('9', { action: 'open', ...args }, {
    'gen_ai.tool.call.id': 'first',
    'gen_ai.tool.call.result': ' ' + JSON.stringify({ data: { skill_content: content }, success: true }) + ' ',
  })]));
  assert.equal((await versions()).at(-1), 5);
  const noResult = tool('a', args);
  noResult.attributes = noResult.attributes.filter(field => field.key !== 'gen_ai.tool.call.result');
  await rebatch.ingest('traces', packet([byCallId('next'), noResult]));
  assert.deepEqual((await versions()).slice(-2), [6, 6]);

  const replayIds = (id: string, field: string) => [
    tool('b', args, { 'gen_ai.tool.call.arguments': `{"skill_name":"xlsx","file_id":${id}}` }),
    tool('c', args, { 'gen_ai.tool.call.result': `{"success":true,"data":{"request_id":${id}}}` }),
    tool('d', args, { 'gen_ai.tool.id': id }),
    tool('e', args, { [field]: 'same-call' }),
  ];
  await rebatch.ingest('traces', packet(replayIds('1987654321234567890', 'gen_ai.tool.id')));
  active = 7;
  await rebatch.ingest('traces', packet(replayIds('1987654321234567891', 'gen_ai.tool.call.id')));
  assert.deepEqual((await versions()).slice(-4), [7, 7, 7, 6]);
  const deep = '['.repeat(10000) + '0' + ']'.repeat(10000);
  await rebatch.ingest('traces', packet([tool('f', args, {
    'gen_ai.tool.call.result': `{"success":true,"data":{"meta":${deep}}}`,
  })]));
  assert.equal((await versions()).at(-1), 7);

  const explicit = createCollectorReplay(undefined, async () => { throw new Error('Unexpected lookup'); });
  await explicit.ingest('traces', packet([root, tool('e', args, { 'skill.name': 'xlsx', 'skill.version': '3' })]));
  const [declared] = collectDiagnosisSkills((await explicit.read())[0].detail.spans);
  assert.equal(declared.version, 3);
  assert.equal(declared.contentSha256, createHash('sha256').update(content).digest('hex'));
  const truncated = tool('e', args, { 'skill.name': 'xlsx', 'skill.version': '3',
    'gen_ai.tool.call.result': JSON.stringify({ success: true, data: { skill_content: content, truncated: true } }) });
  assert.equal(collectDiagnosisSkills(parseOtlp(packet([truncated])))[0]?.contentSha256, undefined);
  const page = await replay.readSpanPage(span.traceId, 20);
  assert.equal(page.spans.find(item => item.spanId === calls[0].spanId)?.attributes['skill.version'], 7);

  const activeContent = content.replace('read a workbook', 'write a workbook');
  const changed = createCollectorReplay(undefined, async (_, names) => names.map(name => ({
    name, version: 2, digest, contentSha256: createHash('sha256').update(activeContent).digest('hex'),
  })));
  await changed.ingest('traces', packet([root, tool('1', args), tool('2', args, {
    'gen_ai.tool.call.result': JSON.stringify({ success: true, data: { skill_content: activeContent } }),
  }), tool('4', { skill_name: 'annual report' }, { 'gen_ai.tool.call.result': '{"success":true}' }),
  tool('5', { skill_name: '../bad' })]));
  const [indexed] = await changed.read();
  const attrs = (id: string) => indexed.detail.spans.find(item => item.spanId === id.repeat(16))!.attributes;
  assert.equal(attrs('1')['skill.name'], 'xlsx');
  assert.equal(attrs('1')['skill.version'], undefined);
  assert.equal(attrs('1')['skill.digest'], undefined);
  assert.equal(attrs('1')['agent_insight.skill.binding_unverified'], true);
  assert.equal(attrs('2')['skill.version'], 2);
  assert.equal(attrs('4')['skill.name'], 'annual report');
  assert.equal(attrs('4')['skill.version'], 2);
  assert.equal(attrs('5')['skill.name'], undefined);
  assert.deepEqual(indexed.executions[0].skills, ['xlsx', 'annual report']);
  assert.equal(indexed.executions[0].toolCallCount, 1);
});

test('JiuwenSwarm personal and enterprise trajectory wrappers do not count as Agents or model calls', async () => {
  const rootId = 'a'.repeat(16), stepId = 'b'.repeat(16), modelId = 'c'.repeat(16);
  const invokeId = '1'.repeat(16), iterationId = '2'.repeat(16);
  const childId = '8'.repeat(16), childStep = '9'.repeat(16), childModel = '3'.repeat(16), childTool = '4'.repeat(16);
  const delegated = [
    { id: childId, kind: 'agent', name: 'agent.verifier.invoke', operation: 'invoke_agent', parent: rootId },
    { id: childStep, kind: 'step', name: 'agent.verifier.react_iteration.1', operation: 'invoke_agent', parent: rootId },
    { id: childModel, kind: 'inference', name: 'chat', operation: 'chat', parent: childStep },
    { id: childTool, kind: 'tool', name: 'bash', operation: 'execute_tool', parent: childStep },
  ];
  const childIds = new Set(delegated.map(item => item.id));
  const typical = [
    { id: rootId, kind: 'agent', operation: 'invoke_agent', parent: undefined },
    { id: stepId, kind: 'step', operation: 'invoke_agent', parent: rootId },
    { id: modelId, kind: 'inference', operation: 'chat', parent: stepId },
    { id: 'd'.repeat(16), kind: 'reasoning', operation: 'chat', parent: modelId },
    { id: 'e'.repeat(16), kind: 'tool', operation: 'execute_tool', parent: stepId },
    { id: 'f'.repeat(16), kind: 'event', operation: undefined, parent: stepId },
  ];
  for (const sessionKey of ['openjiuwen.execution.subject.session_id', 'agentteam.session.id']) {
    const personal = sessionKey === 'openjiuwen.execution.subject.session_id';
    const scope = personal ? [
      { ...typical[0], kind: 'turn', name: 'agent.agent.code.normal.process_cli_fixture' },
      { id: invokeId, kind: 'agent', name: 'agent.main_agent.invoke', parent: rootId, operation: 'invoke_agent' },
      { id: iterationId, kind: 'agent', name: 'agent.main_agent.task_iteration.1', parent: invokeId, operation: 'invoke_agent' },
      ...typical.slice(1).map(item => ({ ...item, parent: item.parent === rootId ? iterationId : item.parent, name: item.kind })),
    ] : [...typical.map(item => ({ ...item, name: item.kind })), ...delegated];
    const { detail, executions } = await replayCollectorTrace({ resourceSpans: [{
      resource: { attributes: otlpTextAttributes({ 'service.name': 'jiuwenswarm' }) },
      scopeSpans: [{ spans: scope.map(item => ({ ...span, spanId: item.id, parentSpanId: item.parent, name: item.name,
        attributes: otlpTextAttributes({ 'openjiuwen.trajectory.record.kind': item.kind,
          ...(item.operation && { 'gen_ai.operation.name': item.operation }),
          [sessionKey]: personal ? 'process_cli_fixture' : 'fixture-session', 'openjiuwen.request.id': 'fixture-request',
          'openjiuwen.execution.subject.id': childIds.has(item.id) ? 'verifier' : 'main',
          'openjiuwen.execution.subject.kind': childIds.has(item.id) ? 'subagent' : 'main_agent',
          'openjiuwen.execution.subject.display_name': childIds.has(item.id) ? 'verifier' : 'order-agent',
          ...(childIds.has(item.id) && { 'openjiuwen.execution.subject.parent_id': 'main' }),
          ...(item.kind === 'agent' && { 'gen_ai.agent.name': childIds.has(item.id) ? 'verifier' : 'order-agent' }),
          ...(item.kind === 'inference' && { 'gen_ai.request.model': 'fixture', 'gen_ai.usage.input_tokens': '12', 'gen_ai.usage.output_tokens': '5' }),
          ...(item.kind === 'tool' && { 'gen_ai.tool.name': 'lookup_order' }),
        }) })) }],
    }] });
    const [execution] = executions;
    assert.equal(executions.length, personal ? 1 : 2);
    assert.equal(execution.agentName, 'order-agent');
    assert.equal(execution.llmCalls, personal ? 1 : 2);
    assert.equal(execution.toolCallCount, personal ? 1 : 2);
    assert.equal(execution.tokens, personal ? 17 : 34);
    assert.deepEqual(detail.spans.map(item => [item.spanId, item.parentSpanId]),
      scope.map(item => [item.id, item.id === childStep ? childId : item.parent]));
    assert.ok(detail.spans.every(item => item.attributes['openjiuwen.request.id'] === 'fixture-request'));
    assert.equal(detail.spans.find(item => item.spanId === stepId)?.attributes.kind, 'chain');
    if (personal) {
      for (const id of [invokeId, iterationId]) {
        const attributes = detail.spans.find(item => item.spanId === id)?.attributes;
        assert.equal(attributes?.kind, 'chain');
        assert.equal(attributes?.['gen_ai.operation.name'], undefined);
      }
    } else {
      const [verifier] = executions.filter(row => row.spanId === childId);
      assert.equal(verifier.llmCalls, 1);
      assert.equal(verifier.toolCallCount, 1);
    }
  }
});

test('Jiuwen keeps the main Agent name when the unnamed native turn arrives last', async () => {
  const subject = { 'openjiuwen.execution.subject.id': 'main', 'openjiuwen.execution.subject.kind': 'main_agent' };
  const root = { ...span, name: 'Main Agent', spanId: span.parentSpanId, parentSpanId: undefined, attributes: [
    ...otlpTextAttributes({ ...subject, 'service.name': 'jiuwenswarm', 'openjiuwen.trajectory.record.kind': 'turn',
      'gen_ai.conversation.id': 'session', 'gen_ai.operation.name': 'invoke_agent' }),
    { key: 'openjiuwen.trace.root', value: { boolValue: true } },
  ] };
  const invoke = { ...span, name: 'agent.internal.invoke', attributes: otlpTextAttributes({
    ...subject, 'service.name': 'jiuwenswarm', 'openjiuwen.trajectory.record.kind': 'agent', 'gen_ai.agent.name': '需求助手',
  }) };
  for (const first of [invoke, root]) {
    const replay = createCollectorReplay();
    await replay.ingest('traces', packet([first]));
    const [partial] = await replay.read();
    if (first === invoke) assert.equal(partial.executions[0].agentName, '需求助手');
    await replay.ingest('traces', packet([first === invoke ? root : invoke]));
    const [{ detail, executions }] = await replay.read();
    assert.equal(detail.rootSpanId, root.spanId);
    assert.deepEqual(executions.map(row => row.agentName), ['需求助手']);
    const fields = detail.spans.find(row => row.spanId === root.spanId)!.attributes;
    assert.equal(fields['agent.name'], '需求助手');
    assert.equal(fields['service.name'], 'jiuwenswarm');
    assert.equal(fields['gen_ai.agent.name'], undefined);
  }
  const enterprise = 'jiuwen-ee-' + 'a'.repeat(32);
  const session = { ...root, attributes: [...root.attributes,
    ...otlpTextAttributes({ 'openjiuwen.execution.subject.display_name': 'Main Agent' }),
    { key: 'agent_insight.session_turn', value: { boolValue: true } }] };
  const { detail } = await replayCollectorTrace(packet([session, invoke]));
  const anchor = detail.spans.find(item => item.spanId === detail.rootSpanId)!;
  assert.equal(anchor.name, 'Main Agent');
  assert.equal(anchor.attributes['agent.name'], '需求助手');
  const [page] = parseOtlp(packet([root]));
  assert.equal(projectJiuwenRoot([page], page.spanId, '需求助手')[0].attributes['agent.name'], '需求助手');
  assert.equal(projectJiuwenRoot([page], page.spanId, 'jiuwenswarm')[0], page);
  for (const [key, value] of [['gen_ai.agent.name', 'explicit'], ['gen_ai.agent.id', enterprise]]) {
    const named = { ...root, attributes: [...root.attributes, ...otlpTextAttributes({ [key]: value })] };
    const { executions } = await replayCollectorTrace(packet([named, invoke]));
    assert.equal(executions[0].agentName, value);
  }
});

test('Jiuwen resolves only one top-level Leader and never borrows a member or unrelated name', async () => {
  const report = (id: string, role: string, subject: string, name: string, parent = '') => ({
    ...span, spanId: id.repeat(16), attributes: otlpTextAttributes({
      'openjiuwen.trajectory.record.kind': 'step', 'openjiuwen.execution.subject.kind': role,
      'openjiuwen.execution.subject.id': subject, 'openjiuwen.execution.subject.parent_id': parent, 'gen_ai.agent.name': name,
    }),
  });
  const root = { ...span, spanId: span.parentSpanId, name: 'team.demo', parentSpanId: undefined,
    attributes: otlpTextAttributes({ 'openjiuwen.agent.mode': 'team' }) };
  const leader = report('1', 'team_leader', 'lead', '发布助手');
  const member = report('2', 'team_member', 'worker', 'reporter');
  const replay = (reports: unknown[], service = 'jiuwenswarm') => replayCollectorTrace({ resourceSpans: [{
    resource: { attributes: otlpTextAttributes({ 'service.name': service }) }, scopeSpans: [{ spans: [...reports, root] }],
  }] });
  const team = await replay([member, leader, { ...leader, spanId: '4'.repeat(16) }]);
  assert.deepEqual(team.executions.map(row => row.agentName), ['发布助手', 'reporter']);
  const pending = await replayCollectorTrace(packet([{ ...member, attributes: [
    ...member.attributes, ...otlpTextAttributes({ 'service.name': 'jiuwenswarm' }),
  ] }]));
  assert.equal(pending.executions[0].agentName, 'jiuwenswarm');
  assert.equal(pending.detail.spans[0].attributes['gen_ai.agent.name'], 'reporter');
  const solo = await replay([leader, report('5', 'team_leader', 'nested', 'nested', 'lead')]);
  assert.equal(solo.executions[0].agentName, '发布助手');
  for (const reports of [[member], [report('4', 'subagent', 'sub', 'sub')],
    [leader, member, report('4', 'team_leader', 'lead', 'conflict')],
    [leader, report('4', 'team_leader', 'other', '发布助手')]]) {
    assert.equal((await replay(reports)).executions[0].agentName, 'jiuwenswarm');
  }
  assert.equal((await replay([leader], 'other-service')).executions[0].agentName, 'other-service');
});

test('JiuwenSwarm team spans follow their declared subject across OTLP batches', async () => {
  const leader = '1'.repeat(16), expertA = '2'.repeat(16), expertB = '3'.repeat(16);
  const step = '4'.repeat(16), leaderModel = '5'.repeat(16), claim = '6'.repeat(16);
  const dispatchA = '7'.repeat(16), dispatchB = '8'.repeat(16), browserA = '9'.repeat(16), browserB = 'a'.repeat(16);
  const modelA = 'b'.repeat(16), browserTool = 'c'.repeat(16), toolOnly = 'd'.repeat(16), nestedDispatch = 'e'.repeat(16);
  const event = (spanId: string, parentSpanId: string | undefined, kind: string, id?: string, role?: string,
    extra: Record<string, string> = {}) => ({
    ...span, spanId, parentSpanId, name: extra['gen_ai.tool.name'] ?? id ?? kind, attributes: otlpTextAttributes({
      'openjiuwen.trajectory.record.kind': kind,
      'openjiuwen.execution.subject.session_id': 'shared-session',
      ...(id && { 'openjiuwen.execution.subject.id': id }),
      ...(role && { 'openjiuwen.execution.subject.kind': role }),
      ...extra,
    }),
  });
  const exportPacket = (spans: unknown[]) => ({ resourceSpans: [{
    resource: { attributes: otlpTextAttributes({ 'service.name': 'jiuwenswarm' }) }, scopeSpans: [{ spans }],
  }] });
  const outer = { ...span, name: 'external', parentSpanId: undefined, endTimeUnixNano: undefined, spanId: leader };
  const message = "type='message' index=0 payload={'event_type': 'team.completed', 'member_count': 3, 'task_count': 2} source_member='team-leader' role=<TeamRole.LEADER: 'leader'>";
  const checkTeam = async (output: string, expected: string, status?: string, parent = leader) => {
    const trace = createCollectorReplay();
    const team = { ...span, name: 'team.jiuwen_team_web_demo', parentSpanId: parent, spanId: expertA,
      attributes: otlpTextAttributes({ 'openjiuwen.agent.mode': 'team', 'agentteam.team.leader': 'team-leader',
        'openjiuwen.span.output': output }) };
    await trace.ingest('traces', exportPacket([{ ...outer, attributes: otlpTextAttributes(status ? { traceStatus: status } : {}) }]));
    await trace.ingest('traces', exportPacket([team]));
    const [result] = await trace.read();
    assert.equal(result.detail.status, expected, output);
    assert.equal(result.executions[0].traceStatus, expected);
  };
  const reordered = createCollectorReplay();
  const completion = { ...span, name: 'team.demo', parentSpanId: step, spanId: expertA,
    attributes: otlpTextAttributes({ 'openjiuwen.agent.mode': 'team', 'agentteam.team.leader': 'team-leader',
      'openjiuwen.span.output': message }) };
  await reordered.ingest('traces', exportPacket([completion]));
  assert.equal((await reordered.read())[0].detail.status, 'running');
  const wrapper = { ...span, name: 'wrapper', parentSpanId: leader, spanId: step };
  await reordered.ingest('traces', exportPacket([outer, wrapper]));
  const finished = (await reordered.read())[0].detail;
  assert.equal(finished.status, 'success');
  assert.equal(finished.latencyMs, 150);
  for (const [parent, outcome] of [[wrapper, 'failed'], [{ ...wrapper, name: 'team.outer' }, 'running'],
    [{ ...wrapper, parentSpanId: expertA }, 'running']] as const) {
    const nested = createCollectorReplay();
    await nested.ingest('traces', exportPacket([outer, parent, { ...completion, status: { code: 'STATUS_CODE_ERROR' } }]));
    assert.equal((await nested.read())[0].detail.status, outcome);
  }
  await checkTeam(message, 'success');
  await checkTeam(JSON.stringify({ type: 'message', source_member: 'team-leader', role: 'leader',
    payload: { event_type: 'team.completed' } }), 'success');
  await checkTeam(message.replace("source_member='team-leader'", "source_member='member'"), 'running');
  await checkTeam(message.replace('team.completed', 'task.completed'), 'running');
  await checkTeam(JSON.stringify({ text: message }), 'running');
  const fabricated = { ...completion, attributes: [
    { key: 'agent_insight.jiuwen_team_completed', value: { boolValue: true } },
  ] };
  assert.equal(parseOtlp(exportPacket([fabricated]))[0].attributes['agent_insight.jiuwen_team_completed'], undefined);
  await checkTeam(message, 'running', undefined, expertB);
  await checkTeam(message, 'failed', 'failed');
  await checkTeam(message, 'running', 'running');
  const legacy = createCollectorReplay();
  const call = (spanId: string, input: string, output: string) => ({ ...span, name: 'llm.call', parentSpanId: leader, spanId,
    attributes: otlpTextAttributes({ 'gen_ai.request.model': 'test', 'gen_ai.usage.prompt_tokens': input,
      'gen_ai.usage.completion_tokens': output, 'gen_ai.usage.input_tokens': 'N/A' }) });
  await legacy.ingest('traces', exportPacket([outer, call(modelA, '7', '3'), call(leaderModel, 'N/A', 'NaN')]));
  const [legacyTrace] = await legacy.read();
  assert.equal(legacyTrace.executions[0].modelCalls?.length, 2);
  assert.equal(legacyTrace.executions[0].tokens, 10);
  const replay = createCollectorReplay();
  const loadId = 'f'.repeat(16);
  await replay.ingest('traces', exportPacket([
    event(claim, leaderModel, 'tool', 'b', 'team_member', { 'gen_ai.tool.name': 'claim_task' }),
    event(modelA, undefined, 'inference', undefined, undefined, { 'gen_ai.agent.id': 'runtime-a' }),
    event(browserTool, browserB, 'tool', undefined, undefined, { 'gen_ai.tool.name': 'browser_navigate' }),
    event(loadId, browserB, 'tool', undefined, undefined, {
      'gen_ai.tool.name': 'skill_tool', 'gen_ai.tool.input': '{"skill_name":"xlsx"}',
    }),
    event(toolOnly, leaderModel, 'tool', 'tool-only', 'team_member', { 'gen_ai.tool.name': 'read_file' }),
  ]));
  await replay.ingest('traces', exportPacket([
    event(leader, undefined, 'agent', 'leader', 'team_leader'),
    event(leaderModel, leader, 'inference', 'leader', 'team_leader'),
    event(expertA, undefined, 'agent', 'a', 'team_member', { 'gen_ai.agent.id': 'runtime-a', 'gen_ai.agent.name': 'expert',
      'openjiuwen.execution.subject.parent_id': 'b' }),
    event(expertB, undefined, 'agent', 'b', 'team_member', { 'gen_ai.agent.name': 'expert' }),
    event(step, expertB, 'step', 'b', 'team_member'),
    event(dispatchA, expertA, 'tool', 'a', 'team_member', { 'gen_ai.tool.name': 'task_tool' }),
    event(dispatchB, step, 'tool', 'b', 'team_member', { 'gen_ai.tool.name': 'task_tool' }),
    event(browserA, dispatchA, 'agent', 'a/browser', 'subagent', { 'gen_ai.agent.name': 'browser_agent' }),
    event(browserB, dispatchB, 'agent', 'b/browser', 'subagent', { 'gen_ai.agent.name': 'browser_agent' }),
    event(nestedDispatch, step, 'tool', 'b', 'team_member', { 'gen_ai.tool.name': 'spawn_teammate',
      'gen_ai.tool.call.result': '{"data":{"subagent_id":"a"}}' }),
  ]));
  const [{ detail, executions }] = await replay.read();
  const byId = new Map(detail.spans.map(item => [item.spanId, item]));
  assert.equal(detail.rootSpanId, leader);
  assert.equal(byId.get(claim)?.parentSpanId, expertB);
  assert.equal(byId.get(modelA)?.parentSpanId, expertA);
  assert.equal(byId.get(expertA)?.parentSpanId, nestedDispatch);
  assert.equal(byId.get(expertB)?.parentSpanId, leader);
  assert.equal(byId.get(browserA)?.parentSpanId, dispatchA);
  assert.equal(byId.get(browserB)?.parentSpanId, dispatchB);
  assert.equal(byId.get(browserTool)?.parentSpanId, browserB);
  assert.equal(byId.get(loadId)?.attributes['skill.name'], 'xlsx');
  assert.equal(byId.get(loadId)?.parentSpanId, browserB);
  const skillPage = await replay.readSpanPage(detail.traceId, 1, loadId);
  assert.equal(skillPage.spans.find(item => item.spanId === loadId)?.parentSpanId, browserB);
  assert.equal(skillPage.spans.find(item => item.spanId === browserB)?.parentSpanId, dispatchB);
  assert.deepEqual(executions.filter(item => item.skills?.includes('xlsx')).map(item => item.spanId), [browserB]);
  assert.deepEqual([browserA, browserB].map(id => byId.get(id)?.attributes.kind), ['agent', 'agent']);
  assert.deepEqual([dispatchA, dispatchB].map(id => byId.get(id)?.attributes.kind), ['task', 'task']);
  assert.deepEqual(executions.filter(item => item.agentName === 'expert').map(item => item.spanId).sort(), [expertA, expertB]);
  const toolOnlyAgent = byId.get(byId.get(toolOnly)!.parentSpanId!);
  assert.equal(toolOnlyAgent?.attributes.kind, 'agent');
  assert.equal(toolOnlyAgent?.parentSpanId, leader);
  const focusPage = await replay.readSpanPage(detail.traceId, 1, toolOnlyAgent!.spanId);
  assert.equal(focusPage.rootSpanId, detail.rootSpanId);
  assert.equal(focusPage.spans.find(item => item.spanId === toolOnlyAgent!.spanId)?.parentSpanId, leader);
  assert.equal(detail.spans.filter(item => item.attributes.kind === 'task').length, 3);
  const graph = buildNativeCollaboration(detail, 0, 50);
  assert.equal(graph.nodes.filter(node => node.name === 'browser_agent').length, 2);
  assert.ok(graph.automaticEvents.some(edge => edge.fromSessionId === expertB && edge.toSessionId === expertA &&
    edge.fromAnchor.spanId === nestedDispatch));
  const page = await replay.readSpanPage(detail.traceId, 1, browserTool);
  const pageSpans = new Map(page.spans.map(item => [item.spanId, item]));
  assert.equal(page.rootSpanId, leader);
  assert.equal(page.spanCount, detail.spanCount);
  assert.ok(page.nextSpanCursor);
  assert.equal(pageSpans.get(claim)?.parentSpanId, expertB);
  assert.equal(pageSpans.get(browserTool)?.parentSpanId, browserB);
  assert.equal(pageSpans.get(browserB)?.parentSpanId, dispatchB);
  assert.equal(pageSpans.get(dispatchB)?.parentSpanId, step);
  assert.equal(pageSpans.get(expertB)?.parentSpanId, leader);
  assert.equal(pageSpans.has(expertA), false);
  const focused = await replay.readSpanPage(detail.traceId, 1, expertA);
  assert.equal(focused.spans.find(item => item.spanId === expertA)?.parentSpanId, nestedDispatch);
  const archive = createIndexedExecutionArchive({
    async getTraceDetail() { throw new Error('Opening a team member must not load the entire Trace'); },
    getTraceSpanPage(_context, traceId, query) { return replay.readSpanPage(traceId, query.limit, query.focus); },
  }, { async listExecutions() { return { items: [] }; } });
  assert.equal((await archive.reliability(replay.context, detail.traceId + ':' + expertA)).anomalyCount, 0);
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
