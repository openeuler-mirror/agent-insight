import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationSpan } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { indexTraceSpans, traceDisplayDurationMs } from '../../../../../apps/web/src/lib/modules/observation/trace-detail';
import { traceAgentProfile, traceAgentTimelineTree } from '../../../../../apps/web/src/lib/modules/observation/trace-agent-detail';

function span(spanId: string, parentSpanId: string | undefined, kind: string, index: number,
  attributes: ObservationSpan['attributes'] = {}): ObservationSpan {
  return { traceId: 'test', spanId, parentSpanId, name: spanId, startTimeUnixNano: String(index * 1000000),
    endTimeUnixNano: String((index + 1) * 1000000), attributes: { kind, ...attributes } };
}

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
