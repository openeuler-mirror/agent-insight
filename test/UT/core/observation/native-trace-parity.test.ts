import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexedExecutions } from '../../../../packages/core/observation/application/indexed-observation';
import { buildNativeCollaboration } from '../../../../packages/core/observation/application/native-collaboration';
import { createHash } from 'node:crypto';
import type { AnalyticalStore, ArtifactStore, TransactionalStore } from '../../../../packages/core/foundation/storage';
import { createErrorReporter } from '../../../../packages/core/foundation/common/errors/runtime';
import type { ObservationOperations } from '../../../../packages/core/observation/application/storage-operations';
import { structureClaudeSubagents } from '../../../../packages/core/observation/adapters/framework-otlp-logs';
import { createObservation, traceRunStatus } from '../../../../packages/core/observation/application/observation';
import { canonicalObservationJson, parseOtlp, parseTraceImport } from '../../../../packages/core/observation/application/trace-input';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';
import { createCollectorReplay } from '../../../support/observation-collector';

test('preserves imported native call evidence without treating ordinary tools as Agents', () => {
  const started = '2026-11-28T01:00:00.000Z';
  const { spans } = parseTraceImport({
    format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: 'root',
    executions: [
      {
        execution: { id: 'root', agentName: 'Planner', framework: 'opencode', taskId: 'ses_root', timestamp: started },
        session: { interactions: [{ role: 'assistant', timestamp: '2026-11-28T01:00:01.000Z',
          content: 'Inspect the evidence.',
          tool_calls: [
            { id: 'call-worker', function: { name: 'task' }, output: 'task_id: ses_worker' },
            { id: 'call-ordinary', function: { name: 'read' }, output: { session_id: 'not-an-agent' } },
            { id: 'call-ambiguous', function: { name: 'spawn_agent' }, output: [{ sessionId: 'one' }, { sessionId: 'two' }] },
            { id: 'call-failed', function: { name: 'task' }, state: 'failed', output: { sessionId: 'failed' } },
            { id: 'call-unlinked', function: { name: 'task' }, output: { sessionId: 'external' } },
          ] }] },
      },
      {
        execution: { id: 'worker', parentExecutionId: 'root', taskId: 'ses_worker', agentName: 'Worker', timestamp: started },
        session: { interactions: [] },
      },
    ],
  }, 'test');
  const [root, interaction, worker] = spans;
  assert.equal(interaction.startTimeUnixNano, '1795827601000000000');
  assert.equal(interaction.attributes.content, 'Inspect the evidence.');
  assert.equal(worker.attributes.taskId, 'ses_worker');
  const trace: ObservationTraceDetail = {
    id: root.traceId, traceId: root.traceId, name: root.name, rootSpanId: root.spanId, revision: 'r1',
    startedAt: started, timestamp: started, spanCount: spans.length, status: 'success',
    trace: { id: root.traceId, revision: 'r1', spanCount: spans.length, timestamp: started, status: 'success' },
    interactions: { items: [] }, spans,
  };
  const graph = buildNativeCollaboration(trace, 0, 50);
  assert.equal(graph.collaborationId, root.traceId);
  assert.deepEqual(graph.nodes.map(({ name }) => name), ['Planner', 'Worker', 'external']);
  assert.equal(graph.automaticEvents.length, 2);
  assert.equal(graph.automaticEvents[0].fromAnchor.spanId, interaction.spanId);
  assert.equal(graph.automaticEvents[0].toSessionId, worker.spanId);
  assert.equal(graph.nodes.at(-1)?.traceResolution, 'unresolved');
  const next = buildNativeCollaboration(trace, 1, 1);
  assert.deepEqual(next.automaticEvents, [graph.automaticEvents[1]]);
  assert.equal(next.nextOffset, null);
});

test('reports live, completed and failed OTLP root spans distinctly', () => {
  const span = {
    traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'live trace', startTimeUnixNano: '1000000',
  };
  const root = (extra = {}) => parseOtlp({ resourceSpans: [{ scopeSpans: [{ spans: [{ ...span, ...extra }] }] }] })[0];
  assert.equal(traceRunStatus(root()), 'running');
  assert.equal(traceRunStatus(root({ endTimeUnixNano: '2000000' })), 'success');
  assert.equal(traceRunStatus(root({ endTimeUnixNano: '2000000', status: { code: 'STATUS_CODE_ERROR' } })), 'failed');
  assert.equal(traceRunStatus({ ...root(), attributes: { executionId: 'legacyArchive' } }), 'success');
});

function testTrace(spans: ObservationTraceDetail['spans']): ObservationTraceDetail {
  const [root] = spans;
  return { id: root.traceId, traceId: root.traceId, name: root.name, rootSpanId: root.spanId, spans,
    timestamp: '2026-11-30T00:00:00Z', spanCount: spans.length, status: 'success',
    trace: { id: root.traceId, revision: 'test', spanCount: spans.length, timestamp: '2026-11-30T00:00:00Z', status: 'success' },
    interactions: { items: [] }, revision: 'test' };
}

test('uses the same Harbor OpenCode task source when projecting raw Trace spans', () => {
  const root = { traceId: 'a'.repeat(32), spanId: '1'.repeat(16), name: 'opencode', startTimeUnixNano: '1000000',
    attributes: { 'service.name': 'harbor', 'atif.schema_version': 'ATIF-v1.7', framework: 'opencode', 'agent.name': 'build' } };
  const model = { ...root, spanId: '2'.repeat(16), parentSpanId: root.spanId, name: 'model', startTimeUnixNano: '2000000',
    attributes: { 'openinference.span.kind': 'LLM', 'input.value': JSON.stringify({ messages: [
      { role: 'system', content: 'Use safe tools' }, { role: 'user', content: 'Inspect files' },
    ] }) } };
  const [execution] = indexedExecutions(testTrace([root, model]));
  assert.equal(execution.input, 'Inspect files');
  assert.equal(execution.agentName, 'build');
  const withInput = { ...root, attributes: { ...root.attributes, 'input.value': 'Original instruction' } };
  assert.equal(indexedExecutions(testTrace([withInput, model]))[0].input, 'Original instruction');
  assert.equal(indexedExecutions(testTrace([root]))[0].input, 'OTel Session');
});

test('links the actual Pi child under its delegation tool and resolves the Hermes session alias without an extra edge', () => {
  for (const framework of ['pi-agent', 'hermes']) {
    const traceId = 'a'.repeat(32);
    const root = { traceId, spanId: '1'.repeat(16), name: 'Main', startTimeUnixNano: '1000000',
      attributes: { 'agent_insight.framework': framework } };
    const tool = { ...root, spanId: '2'.repeat(16), parentSpanId: root.spanId, name: 'Delegate',
      attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': framework === 'hermes' ? 'task' : 'subagent',
        ...(framework === 'hermes' && { 'gen_ai.tool.call.result': { session_id: 'hermes-child' } }) } };
    const child = { ...root, spanId: '3'.repeat(16), parentSpanId: tool.spanId, name: 'Worker',
      attributes: { 'openinference.span.kind': 'AGENT', ...(framework === 'hermes' &&
        { 'agent_insight.framework': 'hermes', 'hermes.session_id': 'hermes-child', 'gen_ai.operation.name': 'invoke_agent' }) } };
    const graph = buildNativeCollaboration(testTrace([root, tool, child]), 0, 50);
    assert.deepEqual(graph.nodes.map(node => node.spanId), [root.spanId, child.spanId]);
    assert.equal(graph.automaticEvents.length, 1);
    assert.equal(graph.automaticEvents[0].fromAnchor.spanId, tool.spanId);
    assert.equal(graph.automaticEvents[0].toSessionId, child.spanId);
    assert.equal(graph.resolutionComplete, true);
  }
});


test('QwenPaw native OTLP keeps usage and tool results on the correct Agent', () => {
  const traceId = 'a'.repeat(32);
  const resourceSession = 'qwenpaw-parent';
  const primary = '1'.repeat(16), model = '2'.repeat(16), delegation = '3'.repeat(16);
  const child = '4'.repeat(16), childModel = '5'.repeat(16), childTool = '6'.repeat(16);
  const attributes = (items: Record<string, string>) => Object.entries(items).map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const span = (spanId: string, name: string, at: number, data: Record<string, string>, parentSpanId?: string) =>
    ({ traceId, spanId, name, parentSpanId, startTimeUnixNano: String(at * 1000000),
      endTimeUnixNano: String((at + 1) * 1000000), attributes: attributes(data) });
  const usage = { 'openinference.span.kind': 'LLM', 'llm.token_count.prompt': '12', 'llm.token_count.completion': '6',
    'gen_ai.request.model': 'fixture-model' };
  const spans = parseOtlp({ resourceSpans: [{
    resource: { attributes: attributes({ 'service.name': 'qwenpaw', 'agent.insight.framework': 'qwenpaw', 'session.id': resourceSession }) },
    scopeSpans: [{ spans: [
      span(primary, 'agent', 1, { 'openinference.span.kind': 'AGENT', 'input.value': 'Read order.txt', 'output.value': 'Verified' }),
      span(model, 'llm.fixture', 2, usage, primary),
      span(delegation, 'tool.spawn_subagent', 3, { 'openinference.span.kind': 'TOOL', 'tool.name': 'spawn_subagent' }, primary),
      span(child, 'agent', 4, { 'openinference.span.kind': 'AGENT', 'session.id': 'qwenpaw-child',
        'qwenpaw.parent_session_id': resourceSession, 'subagent.session.id': 'qwenpaw-child' }, primary),
      span(childModel, 'llm.fixture', 5, usage, child),
      span(childTool, 'tool.read_file', 6, { 'openinference.span.kind': 'TOOL', 'tool.name': 'read_file',
        'tool.result': 'Verified from order.txt' }, child),
      span('7'.repeat(16), 'qwenpaw.session.end', 7, {}),
    ] }],
  }] });
  const trace = testTrace(spans);
  const [root, worker] = indexedExecutions(trace);
  assert.deepEqual([root.framework, root.taskId, root.input, root.output, root.tokens, root.llmCalls, root.toolCallCount],
    ['qwenpaw', resourceSession, 'Read order.txt', 'Verified', 36, 2, 2]);
  assert.deepEqual([worker.spanId, worker.taskId, worker.tokens, worker.llmCalls, worker.toolCallCount],
    [child, 'qwenpaw-child', 18, 1, 1]);
  assert.equal(spans.find(item => item.spanId === childTool)?.attributes['gen_ai.tool.call.result'], 'Verified from order.txt');
  const graph = buildNativeCollaboration(trace, 0, 50);
  assert.deepEqual(graph.nodes.map(node => node.spanId), [primary, child]);
  assert.deepEqual(graph.automaticEvents.map(edge => [edge.fromSessionId, edge.toSessionId]), [[primary, child]]);
});

test('assigns Claude model and assistant events using explicit prompt scope and native agent sources', () => {
  const traceId = 'a'.repeat(32);
  const base = { traceId, startTimeUnixNano: '1000000' };
  const attributes = { 'agent_insight.framework': 'claudecode', 'prompt.id': 'prompt' };
  const root = { ...base, spanId: '1'.repeat(16), name: 'user_prompt', attributes };
  const model = { ...base, spanId: '2'.repeat(16), name: 'api_request',
    attributes: { ...attributes, 'query_source': 'agent:builtin:general-purpose' } };
  const ordinary = { ...base, spanId: '3'.repeat(16), name: 'tool_result',
    attributes: { ...attributes, 'gen_ai.tool.name': 'Read' } };
  const completed = { ...base, spanId: '4'.repeat(16), name: 'subagent_completed', startTimeUnixNano: '2000000',
    attributes: { ...attributes, agent_type: 'general-purpose' } };
  const spans = structureClaudeSubagents([root, model, ordinary, completed], root.spanId);
  assert.equal(spans[1].parentSpanId, completed.spanId);
  assert.equal(spans[2].parentSpanId, undefined);
  assert.equal(spans[3].parentSpanId, root.spanId);
  assert.equal(spans[3].startTimeUnixNano, model.startTimeUnixNano);
  assert.equal(spans[3].endTimeUnixNano, completed.startTimeUnixNano);
  assert.equal(buildNativeCollaboration(testTrace(spans), 0, 50).automaticEvents[0]?.toSessionId, completed.spanId);
  const another = { ...completed, spanId: '5'.repeat(16) };
  assert.equal(structureClaudeSubagents([root, model, completed, another], root.spanId)[1].parentSpanId, undefined);
  const dispatch = (id: string) => ({ ...ordinary, spanId: id.repeat(16), name: 'tool_decision',
    attributes: { ...attributes, tool_name: 'Agent', tool_use_id: id, decision: 'accept', tool_parameters: '{"subagent_type":"general-purpose"}' } });
  assert.equal(structureClaudeSubagents([root, model, dispatch('6'), dispatch('7'), completed], root.spanId)[1].parentSpanId, undefined);
  const addressed = { ...model, attributes: { ...model.attributes, agent_id: 'specific' } };
  const child = { ...another, attributes: { ...another.attributes, agent_id: 'specific' } };
  assert.equal(structureClaudeSubagents([root, addressed, completed, child], root.spanId)[1].parentSpanId, child.spanId);
});


test('DeepSeek Harness links explicit parent sessions in both directions and honors indexed ownership and deletion', async () => {
  const context = { projectId: 'workspace', workspaceId: 'workspace', principalId: 'admin', requestId: 'test' };
  const fixture = (sessionId: string, principal_id: string, parentId?: string, deleted = false) => {
    const traceId = createHash('sha256').update(canonicalObservationJson(
      [context.projectId, context.workspaceId, principal_id, 'deepseek-harness', sessionId])).digest('hex').slice(0, 32);
    const span = { traceId, spanId: traceId.slice(0, 16), name: 'turn/start', startTimeUnixNano: '1000000',
      attributes: { 'agent_insight.source': 'otlp-log', 'agent_insight.framework': 'deepseek-harness', 'task.id': sessionId,
        ...(parentId && { 'session.parent_id': parentId }) } };
    return { span, deleted, principal_id };
  };
  const parent = fixture('parent', 'owner');
  const child = fixture('child', 'owner', 'parent');
  const foreign = fixture('foreign', 'other', 'parent');
  const removed = fixture('removed', 'owner', 'parent', true);
  const indexed = new Map([parent, child, foreign, removed].map(item => [item.span.traceId, item]));
  const store = {
    async read(operation, _context, input) {
      if (operation === 'observation.deletion-masks') {
        return input.traceIds.flatMap(id => indexed.get(id)?.deleted ? [{ trace_id: id, span_id: '' }] : []);
      }
      if (operation === 'observation.related-log-trace-batches') {
        assert.equal(input.expectedOwner, 'owner');
        return input.traceIds.flatMap(id => {
          const row = indexed.get(id);
          return row?.principal_id === input.expectedOwner ? [{ trace_id: id, receipt_id: id, principal_id: row.principal_id }] : [];
        });
      }
      assert.equal(operation, 'observation.trace-batches');
      assert.equal(input.expectedOwner, undefined, 'candidate authorization uses a single batch read');
      const row = indexed.get(input.traceId);
      return row ? [{ principal_id: row.principal_id, receipt_id: input.traceId, state: 'indexed' }] : [];
    },
  } as TransactionalStore<ObservationOperations>;
  const analytical = {
    async query(operation, _context, input) {
      if (operation === 'observation.related-log-traces') {
        assert.ok(['parent', 'child'].includes(input.parentSessionId));
        return input.parentSessionId === 'parent' ? [child, foreign, removed].map(item => item.span.traceId) : [];
      }
      assert.equal(operation, 'observation.read-spans');
      assert.ok(!input.traceIds.includes(foreign.span.traceId));
      return input.traceIds.map(id => indexed.get(id)?.span).filter(Boolean);
    },
  } as Pick<AnalyticalStore<ObservationOperations>, 'append' | 'query'>;
  const logger = { log() {} };
  const service = createObservation(store, analytical, {} as ArtifactStore, createErrorReporter(logger), logger, 'read', 5_000);
  const fromParent = await service.getNativeCollaboration(context, parent.span.traceId, { offset: 0, limit: 50 });
  assert.deepEqual(fromParent.nodes.map(node => node.traceId), [parent.span.traceId, child.span.traceId]);
  assert.equal(fromParent.automaticEvents[0]?.toSessionId, fromParent.nodes[1]?.sessionId);
  const fromChild = await service.getNativeCollaboration(context, child.span.traceId, { offset: 0, limit: 50 });
  assert.deepEqual(fromChild.nodes.map(node => node.traceId), [child.span.traceId, parent.span.traceId]);
  assert.equal(fromChild.automaticEvents[0]?.fromSessionId, fromChild.nodes[1]?.sessionId);
  assert.equal(fromChild.automaticEvents[0]?.toSessionId, fromChild.nodes[0]?.sessionId);
});

test('LlamaIndex keeps one graph node per reported instance and anchors a unique name-scoped handoff', () => {
  const traceId = 'a'.repeat(32);
  const traceAttributes = { 'agent_insight.framework': 'llamaindex' };
  const root = { traceId, spanId: '1'.repeat(16), name: 'AgentWorkflow.run', startTimeUnixNano: '1000000', attributes: traceAttributes };
  const worker = { ...root, spanId: '2'.repeat(16), parentSpanId: root.spanId, name: 'AgentWorkflow.run_agent_step',
    attributes: { ...traceAttributes, 'gen_ai.operation.name': 'invoke_agent', 'agent.name': 'Specialist', 'agent.instance.id': 'specialist-one' } };
  const next = { ...worker, spanId: '3'.repeat(16), startTimeUnixNano: '2000000' };
  const tool = { ...worker, spanId: '4'.repeat(16), name: 'AgentWorkflow.call_tool',
    attributes: { ...traceAttributes, 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'handoff',
      'gen_ai.tool.call.arguments': '{"to_agent":"Specialist"}' } };
  const graph = buildNativeCollaboration(testTrace([root, next, tool, worker]), 0, 50);
  assert.deepEqual(graph.nodes.map(node => node.spanId), [root.spanId, worker.spanId]);
  assert.equal(graph.automaticEvents.length, 1);
  assert.equal(graph.automaticEvents[0].description, 'handoff');
  assert.equal(graph.automaticEvents[0].fromAnchor.spanId, tool.spanId);
});

test('AcTrail native OTLP preserves framework, model usage and tool evidence across export batches', async () => {
  const traceId = 'a'.repeat(32);
  const identity = '1'.repeat(16), request = '2'.repeat(16), response = '3'.repeat(16), call = '4'.repeat(16);
  const tool = '5'.repeat(16), toolResult = '6'.repeat(16);
  const attributes = (items: Record<string, string | number>) => Object.entries(items).map(([key, value]) => ({
    key, value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value },
  }));
  const resource = { attributes: attributes({ 'service.name': 'existing-monitor-profile', 'actrail.trace.id': 42 }) };
  const scope = { name: 'actrail.semantic_actions' };
  const span = (spanId: string, name: string, kind: string, values: Record<string, string | number>, parentSpanId?: string) => ({
    traceId, spanId, parentSpanId, name, startTimeUnixNano: '1000000', endTimeUnixNano: '2000000',
    attributes: attributes({ 'actrail.action.kind': kind, ...values }),
  });
  const input = [
    span(identity, 'Agent identity', 'agent.identity', {}),
    span(request, 'LLM request', 'llm.request', { 'llm.request.message_preview': 'Check fixture' }, identity),
    span(response, 'LLM response', 'llm.response', {
      'llm.response.model': 'test-model', 'llm.response.content_text': 'Fixture verified',
      'llm.response.prompt_tokens': '7', 'llm.response.completion_tokens': '3',
    }, identity),
    span(call, 'LLM call', 'llm.call', { 'llm.call.model': 'test-model' }, identity),
    span(tool, 'Read tool', 'llm.tool_call', { 'llm.tool_call.id': 'action-read', 'llm.tool_call.name': 'read_file' }, response),
    span(toolResult, 'Read result', 'llm.tool_result', { 'llm.tool_result.id': 'action-read', 'llm.tool_result.content_json': '"fixture contents"' }, tool),
  ];
  const replay = createCollectorReplay();
  for (const item of input) await replay.ingest('traces', { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: [item] }] }] });
  const traces = await replay.read();
  assert.equal(traces.length, 1);
  const { detail: { spans, rootSpanId }, executions: [execution] } = traces[0];
  assert.equal(rootSpanId, identity);
  assert.equal(spans.length, input.length);
  assert.equal(execution.framework, 'actrail');
  assert.equal(execution.model, 'test-model');
  assert.equal(execution.tokens, 10);
  assert.equal(execution.llmCalls, 1);
  assert.equal(execution.toolCallCount, 1);
  assert.equal(execution.output, 'Fixture verified');
  assert.equal(spans[1].attributes.input, 'Check fixture');
  assert.equal(spans[4].attributes['gen_ai.tool.call.id'], 'action-read');
  assert.equal(spans[4].parentSpanId, response);
  assert.equal(spans[5].attributes['gen_ai.tool.call.id'], 'action-read');
  assert.equal(spans[5].attributes.output, '"fixture contents"');
  assert.equal(spans[5].parentSpanId, tool);
  assert.equal(spans[0].attributes['service.name'], 'existing-monitor-profile');
});
