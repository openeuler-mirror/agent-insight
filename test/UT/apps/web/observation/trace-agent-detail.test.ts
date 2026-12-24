import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationSpan } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { indexTraceSpans, projectLangfuseDisplayTree, traceAgentStatistics, traceDisplayDurationMs, traceSpanPayload, traceUsage } from '../../../../../apps/web/src/lib/modules/observation/trace-detail';
import { traceAgentProfile, traceAgentTimelineTree } from '../../../../../apps/web/src/lib/modules/observation/trace-agent-detail';

function span(spanId: string, parentSpanId: string | undefined, kind: string, index: number,
  attributes: ObservationSpan['attributes'] = {}): ObservationSpan {
  return { traceId: 'test', spanId, parentSpanId, name: spanId, startTimeUnixNano: String(index * 1000000),
    endTimeUnixNano: String((index + 1) * 1000000), attributes: { kind, ...attributes } };
}

test('Langfuse child Agent statistics match execution ownership while its full nested tree remains available', () => {
  const agent = { 'langfuse.observation.type': 'agent' };
  const index = indexTraceSpans([
    span('root', undefined, 'agent', 1, agent), span('supervisor', 'root', 'agent', 2, agent),
    span('supervisor-llm', 'supervisor', 'llm', 3, { 'gen_ai.usage.total_tokens': 870 }),
    span('delegation', 'supervisor', 'tool', 4), span('worker', 'delegation', 'agent', 5, agent),
    span('worker-llm', 'worker', 'llm', 6, { 'gen_ai.usage.total_tokens': 804 }),
    span('worker-tool', 'worker', 'tool', 7),
  ]);
  const full = traceAgentStatistics(index, 'root');
  const supervisor = traceAgentStatistics(index, 'supervisor');
  const worker = traceAgentStatistics(index, 'worker');
  assert.equal(full.ownOnly, false);
  assert.equal(traceUsage(full.rows.map(row => row.span)).total, 1674);
  assert.equal(supervisor.ownOnly, true);
  assert.deepEqual(supervisor.rows.map(row => row.span.spanId), ['supervisor-llm', 'delegation']);
  assert.equal(traceUsage(supervisor.rows.map(row => row.span)).total, 870);
  assert.equal(traceUsage(worker.rows.map(row => row.span)).total, 804);
  assert.deepEqual(traceAgentProfile(index, 'supervisor').children.map(row => row.span.spanId), ['worker']);
});

test('keeps Agent timeline events and nesting scoped to explicit span ownership', () => {
  const index = indexTraceSpans([
    { ...span('root', undefined, 'agent', 3), endTimeUnixNano: undefined },
    span('llm', 'root', 'llm', 1), span('read', 'llm', 'tool', 2),
    span('independent', 'root', 'tool', 3), span('task', 'root', 'task', 4), span('child', 'task', 'agent', 5),
    span('child-llm', 'child', 'llm', 6), span('child-task', 'child', 'task', 7),
    span('grandchild', 'child-task', 'agent', 8), span('unrelated', undefined, 'tool', 20),
  ]);
  const rootTime = index.agentTimelineRanges.get('root')!;
  assert.deepEqual([rootTime.start, rootTime.end], [1000000n, 9000000n]);
  assert.deepEqual(index.agentTimelineRanges.get('child'), { start: 5000000n, end: 9000000n });
  assert.equal(index.agentTimelineRanges.has('llm'), false);
  assert.equal(index.byId.get('root')?.span.startTimeUnixNano, '3000000');
  assert.equal(index.byId.get('root')?.span.endTimeUnixNano, undefined);
  assert.equal(index.byId.get('llm')?.end, 2000000n);
  assert.equal(traceDisplayDurationMs(index, index.byId.get('root')!, 3), 3);
  assert.equal(traceDisplayDurationMs(index, index.byId.get('child')!, 3), 4);
  assert.equal(traceDisplayDurationMs(index, index.byId.get('llm')!, 3), 1);
  const root = traceAgentProfile(index, 'root');
  assert.deepEqual(root.events.map(row => row.span.spanId), ['llm', 'read', 'independent', 'task']);
  assert.deepEqual(root.children.map(row => row.span.spanId), ['child']);
  assert.equal(root.childrenByEvent.get('task')?.[0].span.spanId, 'child');
  assert.equal(traceAgentProfile(index, 'child').parent?.span.spanId, 'root');
  assert.equal(traceAgentProfile(index, 'child').depth, 1);
  assert.equal(traceAgentProfile(index, 'grandchild').parent?.span.spanId, 'child');
  assert.equal(traceAgentProfile(index, 'grandchild').depth, 2);

  const tree = traceAgentTimelineTree(root.events, index);
  assert.deepEqual(tree.map(node => node.row.span.spanId), ['llm', 'independent', 'task']);
  assert.deepEqual(tree[0].children.map(node => node.row.span.spanId), ['read']);
  assert.deepEqual(traceAgentTimelineTree(root.events.filter(row => row.kind === 'tool'), index).map(node => node.row.span.spanId), ['read', 'independent']);
});

test('uses recorded context and Skill versions, excluding plain user text and nested Agent actions from prompt tabs', () => {
  const index = indexTraceSpans([
    span('root', undefined, 'agent', 0, { input: 'user text', systemPrompts: [{ text: 'Top-level instructions', length: 24, sha256: '12345678' }] }),
    span('llm', 'root', 'llm', 1, { 'gen_ai.system_instructions': JSON.stringify([{ type: 'text', content: 'Top-level instructions' }]),
      'gen_ai.input.messages': [{ role: 'user', content: 'Plain user message' }, { role: 'system', parts: [{ type: 'text', content: 'Model instructions' }] }],
      hookContexts: [{ text: 'Hook-provided text', hookName: 'config', hookEvent: 'SessionStart' }] }),
    span('skill', 'root', 'skill', 2, { 'skill.name': 'readme-check', 'skill.version': '2.1.0' }),
    span('repeat', 'root', 'skill', 3, { 'skill.name': 'readme-check', 'skill.version': '2.1.0' }),
    span('child', 'root', 'agent', 4, { systemPrompt: 'Child instructions' }),
    span('legacy-system', 'root', 'span', 5, { role: 'system', content: 'Legacy system prompt',
      interaction: { system_prompt_sha256: '87654321', system_prompt_modelID: 'claude' } }),
    span('legacy-hook', 'root', 'span', 6, { role: 'hook_context', content: 'Legacy hook', hook_name: 'old-hook' }),
  ]);
  const profile = traceAgentProfile(index, 'root');
  assert.deepEqual(profile.prompts.map(entry => entry.text), ['Top-level instructions', 'Model instructions', 'Legacy system prompt']);
  assert.equal(profile.prompts[0].sha256, '12345678');
  assert.equal(profile.prompts[2].modelID, 'claude');
  assert.equal(profile.hooks[0].hookEvent, 'SessionStart');
  assert.equal(profile.hooks[1].hookName, 'old-hook');
  assert.deepEqual(profile.events.map(row => row.span.spanId), ['llm', 'skill', 'repeat']);
  assert.deepEqual(profile.skills, [{ name: 'readme-check', version: '2.1.0' }]);
  assert.deepEqual(traceAgentProfile(index, 'child').prompts.map(entry => entry.text), ['Child instructions']);
});

test('Langfuse display collapses framework wrappers while keeping their original spans and meaningful or failed leaves', () => {
  const chain = { 'langfuse.observation.type': 'chain' };
  const index = indexTraceSpans([
    span('root', undefined, 'agent', 1, chain),
    span('LangGraph', 'root', 'chain', 2, chain),
    span('model', 'LangGraph', 'chain', 3, chain),
    span('llm', 'model', 'llm', 4),
    span('RetrievalSession.as_tools', 'root', 'chain', 5, { ...chain, output: { tool: 'search' } }),
    span('tools', 'root', 'chain', 6, { ...chain, 'otel.status_code': 'ERROR' }),
  ]);
  const projected = projectLangfuseDisplayTree(index);
  assert.deepEqual(projected.items.map(row => row.span.spanId), ['root', 'llm', 'RetrievalSession.as_tools', 'tools']);
  assert.equal(projected.byId.get('llm')?.span.parentSpanId, 'root');
  assert.equal(index.byId.get('llm')?.span.parentSpanId, 'model');
  assert.ok(projectLangfuseDisplayTree(index, 'model').byId.has('model'));
});

test('Langfuse Agent evidence displays canonical list input and result while retaining the raw payload', () => {
  const child = span('worker', 'root', 'agent', 1, { 'langfuse.observation.type': 'agent',
    input: { messages: [{ role: 'user', content: 'question' }] },
    query: 'question', output: { messages: [{ role: 'assistant', content: 'result' }] }, finalResult: 'result' });
  assert.equal(traceSpanPayload(child).input, 'question');
  assert.equal(traceSpanPayload(child).output, 'result');
  assert.deepEqual(child.attributes.input, { messages: [{ role: 'user', content: 'question' }] });
});
