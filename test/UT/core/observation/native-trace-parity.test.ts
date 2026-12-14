import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexedExecutions } from '../../../../packages/core/observation/application/indexed-observation';
import { buildNativeCollaboration } from '../../../../packages/core/observation/application/native-collaboration';
import { createHash } from 'node:crypto';
import type { AnalyticalStore, ArtifactStore, TransactionalStore } from '../../../../packages/core/foundation/storage';
import { createErrorReporter } from '../../../../packages/core/foundation/common/errors/runtime';
import type { ObservationOperations } from '../../../../packages/core/observation/interfaces/internal/storage-operations';
import { structureClaudeSubagents } from '../../../../packages/core/observation/adapters/framework-otlp-logs';
import { conversationStructureAttributes, isConversationLog, presentConversationLogTrace } from '../../../../packages/core/observation/application/conversation-log-trace';
import { createObservation, traceRunStatus } from '../../../../packages/core/observation/application/observation';
import { canonicalObservationJson, parseOtlp, parseTraceImport } from '../../../../packages/core/observation/application/trace-input';
import type { ObservationSpan, ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';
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

test('reads legacy Benchmark pages and indexed Token counts without loading all 5000 spans', async () => {
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'benchmark-trace-read' };
  const logger = { log() {} };
  const store = {
    async read(operation) {
      if (operation === 'observation.trace-batches') return [{ receipt_id: 'published-receipt', principal_id: 'owner', state: 'indexed' }];
      assert.equal(operation, 'observation.deletion-masks');
      return [];
    },
  } as TransactionalStore<ObservationOperations>;
  for (const framework of ['opencode', 'xiaoo'] as const) {
    const traceId = framework === 'opencode' ? 'a'.repeat(32) : 'b'.repeat(32);
    const rootId = '1'.repeat(16);
    const modelId = '2'.repeat(16);
    const toolId = '3'.repeat(16);
    const prompt = 'Inspect the first user request';
    const makeSpan = (spanId: string, name: string, parentSpanId: string | undefined, startTimeUnixNano: string, kind: string,
      fields: ObservationSpan['attributes']): ObservationSpan => ({
      traceId, spanId, name, parentSpanId, startTimeUnixNano, endTimeUnixNano: '20000000',
      attributes: { 'service.name': 'harbor', 'agent_insight.source': 'otlp',
        ...(framework === 'opencode' ? { 'openinference.span.kind': kind.toUpperCase() } :
          { 'gen_ai.span.kind': kind, 'witty.agent.name': 'xiaoo' }), ...fields },
    });
    const saved = [
      makeSpan(rootId, framework, undefined, '0', 'agent', framework === 'opencode'
        ? { 'atif.schema_version': 'ATIF-v1.7', 'agent.name': 'build', 'llm.token_count.total': '17', 'input.value': prompt } : {}),
      makeSpan(modelId, 'fixture/model', rootId, '12000000', 'llm', framework === 'opencode'
        ? { 'llm.token_count.prompt': '12', 'llm.token_count.completion': '5', 'gen_ai.prompt': 'A different model input' }
        : { 'gen_ai.usage.input_tokens': '12', 'gen_ai.usage.output_tokens': '5', 'gen_ai.prompt': prompt }),
      makeSpan(toolId, 'read', modelId, '17000000', 'tool', { 'tool.name': 'read' }),
    ];
    const all = [...saved, ...Array.from({ length: 4997 }, (_, index) =>
      makeSpan((index + 4).toString(16).padStart(16, '0'), 'later model call', rootId, '19000000', 'llm',
        framework === 'opencode' ? { 'llm.token_count.total': 1 } : { 'gen_ai.usage.total_tokens': 1 }))];
    let fullReads = 0;
    const analytical = {
      async query(operation, _context, input) {
        if (operation === 'observation.read-spans') {
          assert.deepEqual(input.traceIds, [traceId]);
          fullReads++;
          return saved;
        }
        assert.equal(operation, 'observation.span-page');
        assert.equal(input.traceId, traceId);
        const start = input.after ? all.findIndex(span => span.spanId === input.after.id) + 1 : 0;
        return { spans: all.slice(start, start + input.limit + 1), benchmarkUserPrompt: prompt,
          anchors: start > 0 ? [saved[0]] : [], count: all.length, root: rootId, tokens: 5014 };
      },
    } as Pick<AnalyticalStore<ObservationOperations>, 'append' | 'query'>;
    const service = createObservation(store, analytical, {} as ArtifactStore, createErrorReporter(logger), logger, 'read', 500);
    const detail = await service.getTraceDetail(context, traceId);
    const first = await service.getTraceSpanPage(context, traceId, { limit: 1 });
    const second = await service.getTraceSpanPage(context, traceId, { limit: 1, cursor: first.nextSpanCursor });
    const last = await service.getTraceSpanPage(context, traceId, { limit: 1, cursor: second.nextSpanCursor });
    assert.equal(detail.traceId, traceId, 'existing Case links still address the same Trace');
    assert.equal(detail.rootSpanId, rootId);
    assert.equal(first.summaryTokens, 5014);
    const page30 = await service.getTraceSpanPage(context, traceId, { limit: 30 });
    assert.equal(page30.spans.length, 30);
    assert.equal(page30.summaryTokens, 5014);
    assert.equal(fullReads, 1, 'only the explicit full-detail request reads all spans');
    const original = detail.spans;
    assert.equal(original.length, detail.spanCount);
    assert.deepEqual(original.map(span => [span.spanId, span.parentSpanId]), saved.map(span => [span.spanId, span.parentSpanId]));
    assert.deepEqual(original.map(span => span.attributes['gen_ai.operation.name']), ['invoke_agent', 'chat', 'execute_tool']);
    const user = detail.displayUserSpan;
    assert.ok(user);
    assert.equal(user.attributes.content, prompt);
    assert.equal(user.parentSpanId, rootId);
    assert.deepEqual(first.displayUserSpan, user);
    assert.deepEqual(page30.displayUserSpan, user);
    assert.equal(second.displayUserSpan, undefined);
    assert.equal(second.spans.find(span => span.spanId === modelId)?.attributes['gen_ai.usage.input_tokens'], '12');
    assert.equal(last.spans.find(span => span.spanId === toolId)?.attributes['gen_ai.tool.name'], 'read');
    assert.ok(saved.every(span => span.attributes['gen_ai.operation.name'] === undefined), 'historical rows remain unchanged');
  }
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

function conversationEvent(framework: 'claudecode' | 'codeagent', sequence: number, name: string, time: number,
  attributes: ObservationSpan['attributes'] = {}): ObservationSpan {
  const at = String(BigInt(time) * 1_000_000n);
  return { traceId: 'b'.repeat(32), spanId: sequence.toString(16).padStart(16, '0'), name,
    startTimeUnixNano: at, endTimeUnixNano: at, attributes: {
      'agent_insight.source': 'otlp-log', 'agent_insight.framework': framework, 'task.id': 'session', 'event.name': name,
      ...attributes,
    } };
}

test('restores Claude Code native completion timing, partial pages and confirmed delegation ownership', () => {
  const event = (seq: number, name: string, time: number, attributes: ObservationSpan['attributes'] = {}) =>
    conversationEvent('claudecode', seq, name, time, { 'prompt.id': 'prompt', ...attributes });
  const user = event(1, 'user_prompt', 10, { role: 'user', input: 'Inspect the order' });
  const main = event(2, 'api_request', 120, { duration_ms: '100', query_source: 'sdk' });
  const delegation = event(3, 'tool_result', 320, { 'gen_ai.tool.name': 'Agent', 'gen_ai.tool.call.id': 'delegation',
    duration_ms: 190, 'agent_insight.claude.subagent_type': 'order-verifier' });
  const child = event(4, 'subagent_completed', 318, { duration_ms: 188, agent_type: 'order-verifier', 'agent.source': 'flagSettings' });
  const childModel = event(5, 'api_request', 230, { query_source: 'agent:custom', duration_ms: 90, request_id: 'child-request' });
  const childRead = event(6, 'tool_result', 260, { request_id: 'child-request', duration_ms: 21, 'gen_ai.tool.name': 'Read' });
  const unknown = event(7, 'api_request', 420, { duration_ms: 'invalid' });
  const input = [childRead, user, child, unknown, delegation, main, childModel];
  const full = presentConversationLogTrace(input)!;
  const read = (row: ObservationSpan, view = full) => view.spans.find(span => span.spanId === row.spanId)!;
  assert.equal(full.spans[0].name, 'Claude Code');
  assert.equal(read(main).parentSpanId, full.rootSpanId);
  assert.deepEqual([read(main).startTimeUnixNano, read(main).endTimeUnixNano], ['20000000', '120000000']);
  assert.equal(read(delegation).parentSpanId, full.rootSpanId);
  assert.equal(read(child).parentSpanId, delegation.spanId);
  assert.equal(read(childModel).parentSpanId, child.spanId);
  assert.deepEqual([read(childRead).parentSpanId, read(childRead).startTimeUnixNano], [child.spanId, '239000000']);
  assert.equal(read(unknown).endTimeUnixNano, undefined);
  assert.equal(main.startTimeUnixNano, '120000000');
  const compact: ReadonlySet<string> = new Set(conversationStructureAttributes);
  const structure = input.map(span => ({ ...span,
    attributes: Object.fromEntries(Object.entries(span.attributes).filter(([key]) => compact.has(key))) }));
  const page = presentConversationLogTrace([childModel], structure)!;
  assert.equal(page.rootSpanId, full.rootSpanId);
  assert.deepEqual(read(childModel, page), read(childModel));
  assert.ok(page.spans.some(span => span.spanId === child.spanId));
  assert.ok(page.spans.some(span => span.spanId === delegation.spanId));
  const extraDelegation = event(8, 'tool_result', 320, { ...delegation.attributes, 'gen_ai.tool.call.id': 'another' });
  assert.equal(read(childModel, presentConversationLogTrace([...input, extraDelegation])!).parentSpanId, full.rootSpanId);
  const ongoingDelegation = event(9, 'tool_decision', 135, { decision: 'accept', 'gen_ai.tool.name': 'Agent',
    'gen_ai.tool.call.id': 'ongoing', 'agent_insight.claude.subagent_type': 'other-verifier' });
  assert.equal(read(childModel, presentConversationLogTrace([...input, ongoingDelegation])!).parentSpanId, full.rootSpanId);
  const imported = presentConversationLogTrace([read(main)], [full.spans[0]])!;
  assert.equal(imported.rootSpanId, full.rootSpanId);
  assert.equal(imported.added, 0);
  assert.equal(isConversationLog({ ...main, attributes: { ...main.attributes, 'agent_insight.source': 'otlp' } }), false);
});

test('restores CodeAgent matched request intervals and explicit child-run hierarchy without guessing duplicate pairs', () => {
  const event = (seq: number, name: string, time: number, attributes: ObservationSpan['attributes'] = {}) =>
    conversationEvent('codeagent', seq, name, time, { 'execution.agent_run_id': 'session', ...attributes });
  const childRun = { 'execution.agent_run_id': 'worker', 'execution.parent_agent_run_id': 'session', agent_name: 'Verifier' };
  const user = event(1, 'user_prompt', 10, { role: 'user', input: 'Inspect the order' });
  const mainRequest = event(2, 'api_request', 20, { inference_id: 'main' });
  const main = event(3, 'api_response', 75, { inference_id: 'main', 'gen_ai.operation.name': 'chat' });
  const delegationRequest = event(4, 'tool_request', 80, { 'gen_ai.tool.call.id': 'delegation',
    'gen_ai.tool.name': 'Agent', 'gen_ai.tool.call.arguments': '{"subagent_type":"Verifier"}' });
  const start = event(5, 'agent.start', 90, childRun);
  const childRequest = event(6, 'api_request', 100, { ...childRun, inference_id: 'verify' });
  const child = event(7, 'api_response', 150, { ...childRun, inference_id: 'verify', 'gen_ai.operation.name': 'chat' });
  const stop = event(8, 'agent.end', 170, childRun);
  const delegation = event(9, 'tool_response', 180, { 'gen_ai.tool.call.id': 'delegation',
    'gen_ai.operation.name': 'execute_tool', 'agent_insight.codeagent.child_run_id': 'worker',
    'gen_ai.tool.call.result': 'Verified' });
  const unknown = event(10, 'api_response', 190, { inference_id: 'missing' });
  const duplicate = event(11, 'api_request', 110, { ...childRun, inference_id: 'verify' });
  const unlinked = event(12, 'agent.start', 195, { 'execution.agent_run_id': 'unlinked' });
  const toolFallback = { 'otel.log.trace_id': 'c'.repeat(32), 'otel.log.span_id': 'd'.repeat(16), 'gen_ai.tool.name': 'Read' };
  const toolRequest = event(13, 'tool_request', 210, toolFallback);
  const toolResponse = event(14, 'tool_response', 230, toolFallback);
  const memoryRun = { 'execution.agent_run_id': 'memory', 'execution.parent_agent_run_id': 'session' };
  const memoryStart = event(15, 'agent.start', 240, memoryRun);
  const memoryWork = event(16, 'api_request', 250, { ...memoryRun, query_source: 'extract_memories' });
  const input = [delegation, child, main, delegationRequest, childRequest, user, unknown, stop, start, mainRequest,
    unlinked, toolRequest, toolResponse, memoryStart, memoryWork];
  const full = presentConversationLogTrace(input)!;
  const read = (row: ObservationSpan, view = full) => view.spans.find(span => span.spanId === row.spanId)!;
  assert.equal(full.spans[0].name, 'CodeAgent');
  assert.equal(read(main).parentSpanId, full.rootSpanId);
  assert.deepEqual([read(main).startTimeUnixNano, read(main).endTimeUnixNano], ['20000000', '75000000']);
  assert.equal(read(delegation).parentSpanId, full.rootSpanId);
  assert.deepEqual([read(delegation).startTimeUnixNano, read(delegation).endTimeUnixNano], ['80000000', '180000000']);
  assert.equal(read(delegation).attributes['gen_ai.tool.name'], 'Agent');
  assert.equal(read(delegation).attributes['gen_ai.tool.call.arguments'], '{"subagent_type":"Verifier"}');
  assert.equal(read(delegationRequest).parentSpanId, delegation.spanId);
  assert.equal(read(start).parentSpanId, delegation.spanId);
  assert.equal(read(start).endTimeUnixNano, '170000000');
  assert.equal(read(child).parentSpanId, start.spanId);
  assert.equal(read(child).startTimeUnixNano, '100000000');
  assert.equal(read(unknown).endTimeUnixNano, undefined);
  assert.equal(read(unlinked).attributes['gen_ai.operation.name'], undefined);
  assert.deepEqual([read(toolResponse).startTimeUnixNano, read(toolResponse).endTimeUnixNano], ['210000000', '230000000']);
  assert.equal(read(memoryStart).attributes['gen_ai.operation.name'], undefined);
  const partial = presentConversationLogTrace([child], input)!;
  assert.equal(partial.rootSpanId, full.rootSpanId);
  assert.deepEqual(read(child, partial), read(child));
  assert.ok(partial.spans.some(span => span.spanId === start.spanId));
  assert.ok(partial.spans.some(span => span.spanId === delegation.spanId));
  const ambiguous = presentConversationLogTrace([...input, duplicate])!;
  assert.equal(read(child, ambiguous).endTimeUnixNano, undefined);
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
  const second = [
    span('da'.repeat(8), 'LLM request', 'llm.request', { 'llm.request.message_preview': 'Continue' }, identity),
    span('db'.repeat(8), 'LLM response', 'llm.response', { 'llm.response.model': 'test-model',
      'llm.response.content_text': 'Confirmed', 'llm.response.prompt_tokens': '2', 'llm.response.completion_tokens': '1' }, identity),
    span('dc'.repeat(8), 'LLM call', 'llm.call', { 'llm.call.model': 'test-model' }, identity),
  ].map(item => ({ ...item, startTimeUnixNano: '63000000000', endTimeUnixNano: '65000000000' }));
  const packet = { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: second }] }] };
  await replay.ingest('traces', packet);
  await replay.ingest('traces', packet);
  const resumed = await replay.read();
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0].executions[0].llmCalls, 2);
  assert.equal(resumed[0].executions[0].tokens, 13);
  assert.equal(resumed[0].executions[0].output, 'Confirmed');
});

test('projects Jiuwen delegation to the reported child subject and leaves main iterations in the same execution', () => {
  const main = { 'openjiuwen.execution.subject.id': 'main', 'openjiuwen.execution.subject.kind': 'main_agent' };
  const root: ObservationSpan = { traceId: 'b'.repeat(32), spanId: '1'.repeat(16), name: 'Jiuwen root', startTimeUnixNano: '1000000',
    attributes: { ...main, 'gen_ai.operation.name': 'invoke_agent', 'openjiuwen.trace.root': true } };
  const iteration = { ...root, spanId: '2'.repeat(16), parentSpanId: root.spanId, name: 'task_iteration.1',
    attributes: { ...main, 'gen_ai.operation.name': 'invoke_agent', 'deepagent.task.iteration': '1' } };
  const delegate = { ...root, spanId: '3'.repeat(16), parentSpanId: root.spanId, name: 'execute_tool subagent_spawn',
    attributes: { ...main, 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'subagent_spawn',
      'gen_ai.tool.call.result': '{"success":true,"data":{"subagent_id":"worker-session"}}' } };
  const child = { ...root, spanId: '4'.repeat(16), parentSpanId: root.spanId, name: 'worker',
    attributes: { 'gen_ai.operation.name': 'invoke_agent', 'openjiuwen.execution.subject.kind': 'subagent',
      'openjiuwen.execution.subject.id': 'worker', 'openjiuwen.execution.subject.session_id': 'worker-session',
      'openjiuwen.execution.subject.parent_id': 'main', 'openjiuwen.execution.subject.display_name': 'Arithmetic Checker' } };
  const trace = testTrace([root, iteration, delegate, child]);
  assert.equal(indexedExecutions(trace).length, 2);
  const graph = buildNativeCollaboration(trace, 0, 50);
  assert.deepEqual(graph.nodes.map(node => node.spanId), [root.spanId, child.spanId]);
  assert.equal(graph.automaticEvents.length, 1);
  assert.equal(graph.automaticEvents[0].fromAnchor.spanId, delegate.spanId);
  assert.equal(graph.automaticEvents[0].toSessionId, child.spanId);
});
