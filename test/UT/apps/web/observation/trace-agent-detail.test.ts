import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationSpan, TeamRunEvidence, TraceDetail } from '../../../../../apps/web/src/lib/api/modules/observation/observation';
import { traceSpawnedChild } from '../../../../../apps/web/src/lib/modules/observation/trace-event-detail';
import { defaultTraceBranches, indexTraceSpans, isTeamAgent, jiuwenSkillLabel, jiuwenTraceViews, linkedMemberSpans, projectLangfuseDisplayTree,
  teamAgentRows, teamAgentView, teamDispatchCount, teamTraceView, traceChildAgent, traceDisplayDurationMs, traceDurationMs,
  traceAgentStatistics, traceOwningAgent, traceSpanPayload, traceSpanFailed, traceSpanName, traceTimelineRange, traceUsage } from '../../../../../apps/web/src/lib/modules/observation/trace-detail';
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

test('Jiuwen business steps follow call time, retaining tool errors and the full timeline for inspection', () => {
  const agent = { ...span('agent', undefined, 'agent', 2000, {
    'agent_insight.source': 'otlp', 'agent_insight.framework': 'jiuwen', 'openjiuwen.trace.root': true,
    'openjiuwen.execution.subject.kind': 'main_agent', 'openjiuwen.trajectory.record.kind': 'turn',
  }), endTimeUnixNano: '5580000000' };
  const request = { ...span('POST /chat', 'agent', 'span', 0), endTimeUnixNano: '8880000000' };
  const spans = [request, agent, span('fastapi.endpoint', 'POST /chat', 'span', 1),
    span('question', 'agent', 'message', 2000, { role: 'user' }),
    span('iteration', 'agent', 'chain', 2100), span('step', 'iteration', 'chain', 2200),
    span('first', 'step', 'llm', 2300, { 'gen_ai.usage.input_tokens': 9000 }),
    span('context.window.commit', 'first', 'chain', 2400),
    span('load', 'step', 'tool', 2500, { 'gen_ai.tool.name': 'skill_tool',
      'gen_ai.tool.call.arguments': '[[{"skill_name":"xlsx"}],{"session":"example"}]' }),
    span('read_file', 'iteration', 'tool', 2600),
    span('POST /orders', 'read_file', 'tool', 2700, { 'http.request.method': 'POST', 'otel.status_code': 'ERROR' }),
    span('last', 'step', 'llm', 2800, { 'gen_ai.usage.output_tokens': 800 })];
  const index = indexTraceSpans(spans, 'agent');
  const { business, full, durationMs } = jiuwenTraceViews(index)!;
  assert.equal(durationMs, 3580);
  assert.deepEqual(business.ordered.map(row => row.id), ['agent', 'question', 'first', 'load', 'read_file', 'POST /orders', 'last']);
  assert.ok(business.ordered.slice(1).every(row => row.depth === 1 && row.parentId === 'agent'));
  assert.equal(traceUsage(business.items.map(item => item.span)).total, 9800);
  assert.ok(traceSpanFailed(business.byId.get('POST /orders')!.span));
  assert.equal(jiuwenSkillLabel(business.byId.get('load')!.span), 'skill_tool (xlsx)');
  assert.equal(jiuwenSkillLabel(business.byId.get('read_file')!.span), undefined);
  assert.equal(jiuwenSkillLabel(span('call', 'step', 'tool', 0, { 'gen_ai.tool.name': 'skill_tool',
    'gen_ai.tool.call.arguments': '{"skill_name":"pdf"}' })), 'skill_tool (pdf)');
  assert.equal(jiuwenSkillLabel(span('bad', 'step', 'tool', 0, { 'gen_ai.tool.name': 'skill_tool',
    'gen_ai.tool.call.arguments': '{"skill_name":"partial' })), 'skill_tool');
  for (const view of [business, full]) {
    const row = view.byId.get('agent')!;
    assert.equal(traceDurationMs(traceTimelineRange(view, row)), 3580);
    assert.equal(traceDisplayDurationMs(view, row, 3580), 3580);
  }
  assert.equal(traceDurationMs(full.byId.get('POST /chat')!), 8880);
  assert.deepEqual(full.ordered, index.ordered);
  assert.equal(full.rowById.get('fastapi.endpoint')?.parentId, 'POST /chat');
  assert.equal(full.byId.get('load')?.span.parentSpanId, 'step');
  assert.equal(index.agentTimelineRanges.get('agent')?.end, 8880000000n);
  const extra = [span('POST /order', 'agent', 'tool', 3000, { 'http.request.method': 'POST' }),
    span('GET /customer', 'read_file', 'span', 3100, { 'http.method': 'GET' }),
    span('failed-step', 'agent', 'chain', 3200, { status: 'error' })];
  const second = jiuwenTraceViews(indexTraceSpans([...spans, ...extra], 'agent'))!;
  assert.deepEqual(second.business.ordered.slice(-3).map(row => row.id), extra.map(row => row.spanId));
  for (const override of [
    { 'agent_insight.framework': 'opencode' }, { 'agent_insight.framework': 'claudecode' },
    { 'openjiuwen.execution.subject.session_id': 'process_cli_personal' }, { 'openjiuwen.agent.mode': 'team' },
    { 'openjiuwen.execution.subject.kind': 'team_leader' }, { 'agent_insight.session_root': true },
    { 'agent_insight.source': 'otlp-log' }, { 'agent_insight.active_duration_ms': '3000' },
  ]) {
    assert.equal(jiuwenTraceViews(indexTraceSpans([{ ...agent, attributes: { ...agent.attributes, ...override } }, request])), undefined);
  }
  for (const other of [span('child', 'agent', 'agent', 3000), span('orphan', 'missing', 'tool', 3001),
    span('sibling', 'step', 'llm', 3002, { 'openjiuwen.execution.subject.kind': 'team_member' })]) {
    assert.equal(jiuwenTraceViews(indexTraceSpans([...spans, other], 'agent')), undefined);
  }
});

test('native Jiuwen service names identify a turn only in the absence of a conflicting framework', () => {
  const request = { ...span('POST /chat', 'agent', 'span', 0), endTimeUnixNano: '8880000000' };
  const views = (overrides: ObservationSpan['attributes']) => jiuwenTraceViews(indexTraceSpans([
    { ...span('agent', undefined, 'agent', 2000, {
      'agent_insight.source': 'otlp', 'service.name': 'jiuwenswarm-agent', 'openjiuwen.trace.root': true,
      'openjiuwen.execution.subject.kind': 'main_agent', 'openjiuwen.trajectory.record.kind': 'turn', ...overrides,
    }), endTimeUnixNano: '5580000000' },
    request, span('fastapi.endpoint', 'POST /chat', 'span', 1), span('chat', 'agent', 'llm', 2300),
  ], 'agent'));
  for (const service of ['jiuwenswarm-agent', 'jiuwenswarm', 'openjiuwen', 'jiuwen']) {
    const result = views({ 'service.name': service });
    assert.ok(result, service);
    assert.deepEqual(result.business.ordered.map(row => row.id), ['agent', 'chat']);
    assert.equal(traceDurationMs(traceTimelineRange(result.full, result.full.byId.get('agent')!)), 3580);
    assert.equal(traceDurationMs(result.full.byId.get('POST /chat')!), 8880);
  }
  for (const override of [
    { 'service.name': 'another-jiuwenswarm-agent' }, { 'agent_insight.framework': 'opencode' },
    { 'agent.framework': 'claude-code' }, { 'agent.insight.framework': 'codex' },
    { 'openjiuwen.execution.subject.session_id': 'process_cli_me' }, { 'openjiuwen.trace.root': false },
  ]) assert.equal(views(override), undefined);
});

test('Jiuwen defers the single-Agent view until indexing and pagination are complete', () => {
  const first = [
    span('agent', undefined, 'agent', 0, {
      'agent_insight.source': 'otlp', 'agent_insight.framework': 'jiuwen', 'openjiuwen.trace.root': true,
      'openjiuwen.execution.subject.kind': 'main_agent', 'openjiuwen.trajectory.record.kind': 'turn',
    }),
    span('step', 'agent', 'chain', 1),
  ];
  const index = indexTraceSpans(first);
  assert.equal(jiuwenTraceViews(index, { nextSpanCursor: 'more' }), undefined);
  assert.equal(jiuwenTraceViews(index, { indexing: true }), undefined);
  const solo = [...first, span('chat', 'step', 'llm', 2)];
  const complete = jiuwenTraceViews(indexTraceSpans(solo), { indexing: false });
  assert.deepEqual(complete?.business.ordered.map(row => row.id), ['agent', 'chat']);
  const multi = indexTraceSpans([...solo, span('child', 'step', 'agent', 3)]);
  assert.equal(jiuwenTraceViews(multi, { indexing: false }), undefined);
  assert.equal(multi.rowById.get('child')?.parentId, 'step');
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

test('Jiuwen team branches isolate calls and durations while retaining the original relationship index', () => {
  const agent = (id: string, parent?: string) => span(id, parent, 'agent', parent ? 3 : 0, {
    'openjiuwen.execution.subject.id': 'team-member:session:team:' + id,
    'openjiuwen.execution.subject.kind': parent ? 'team_member' : 'team_leader',
  });
  const create = { 'gen_ai.tool.name': 'create_task', 'gen_ai.tool.call.result': JSON.stringify({
    success: true, data: { tasks: [{ task_id: 'A' }, { task_id: 'B' }, { task_id: 'A' }] },
  }) };
  const trace = indexTraceSpans([
    agent('team-leader'), span('agent.team-leader.task_iteration.1', 'team-leader', 'chain', 1),
    span('agent.team-leader.react_iteration.1', 'agent.team-leader.task_iteration.1', 'chain', 1),
    span('model', 'agent.team-leader.react_iteration.1', 'model', 1, { tokens: 11 }),
    span('create', 'agent.team-leader.react_iteration.1', 'tool', 2, create),
    span('llm.reasoning', 'model', 'chain', 2), span('global', undefined, 'model', 100, { tokens: 400 }),
    agent('auditor', 'team-leader'), agent('collector', 'team-leader'),
    span('audit', 'auditor', 'model', 4, { tokens: 13 }), span('check', 'audit', 'skill', 7, { 'agent_insight.skill.owner_unresolved': true }),
    span('collect', 'collector', 'model', 5, { tokens: 17 }), span('foreign', 'team-leader', 'tool', 20,
      { 'openjiuwen.execution.subject.id': 'someone-else' }),
  ], 'team-leader');
  assert.equal(isTeamAgent(trace.byId.get('team-leader')?.span), true);
  assert.equal(isTeamAgent(span('build', undefined, 'agent', 0)), false);
  const leader = teamAgentView(trace, 'team-leader');
  assert.deepEqual(leader.ordered.map(item => item.id), ['team-leader', 'model', 'create']);
  assert.equal(leader.byId.get('create')?.span.parentSpanId, 'model');
  assert.equal(trace.byId.get('create')?.span.parentSpanId, 'agent.team-leader.react_iteration.1');
  assert.equal(teamDispatchCount(leader.items.map(item => item.span)), 2);
  assert.equal(teamDispatchCount([span('missing', 'team-leader', 'tool', 2, { 'gen_ai.tool.name': 'create_task' })]), null);
  const exported = teamAgentRows(trace, 'team-leader').map(row => row.span.spanId);
  assert.ok(exported.includes('llm.reasoning'));
  assert.ok(!exported.includes('audit') && !exported.includes('foreign'));
  assert.equal(leader.duration, 3000000n);
  assert.equal(traceOwningAgent(trace, 'check'), 'auditor');
  assert.equal(traceChildAgent(trace, 'auditor')?.spanId, 'auditor');
  assert.deepEqual(traceAgentProfile(trace, 'team-leader').children.map(row => traceSpanName(row.span)), ['auditor', 'collector']);
  const main = teamTraceView(trace, 'team-leader');
  assert.deepEqual(main.ordered.map(item => [item.id, item.depth]), [
    ['team-leader', 0], ['model', 1], ['create', 2], ['auditor', 1], ['audit', 2], ['check', 3],
    ['collector', 1], ['collect', 2],
  ]);
  assert.equal(main.duration, 8000000n);
  assert.equal(traceDisplayDurationMs(main, main.byId.get('team-leader')!), 3);
  assert.equal(traceDisplayDurationMs(main, main.byId.get('auditor')!), 5);
  assert.equal(traceUsage(main.items.map(item => item.span)).total, 41);
  assert.equal(traceUsage(teamAgentRows(main, 'team-leader').map(item => item.span)).total, 11);
  assert.equal(teamDispatchCount(main.items.map(item => item.span)), 2);
  assert.equal(traceOwningAgent(main, 'check'), 'auditor');
  assert.deepEqual(traceAgentProfile(main, 'team-leader').events.map(item => item.span.spanId), ['model', 'create']);
  assert.ok(!main.byId.has('global') && !main.byId.has('foreign'));
  const conflict = agent('conflict', 'team-leader');
  conflict.attributes = { ...conflict.attributes, 'openjiuwen.execution.subject.parent_id': 'someone-else' };
  const nested = indexTraceSpans([agent('team-leader'), span('wrapper', 'team-leader', 'chain', 2),
    agent('worker', 'wrapper'), agent('delegate', 'worker'), span('final', 'team-leader', 'model', 12),
    conflict, { ...agent('another', 'team-leader'), traceId: 'other' }], 'team-leader');
  const tree = teamTraceView(nested, 'team-leader');
  assert.deepEqual(tree.children.get('team-leader'), ['wrapper', 'worker', 'final']);
  assert.deepEqual(tree.children.get('worker'), ['delegate']);
  assert.equal(nested.byId.get('worker')?.span.parentSpanId, 'wrapper');
  assert.equal(teamTraceView(nested, 'worker').items.length, 1);
  // A verified separate member may reuse local span ids without replacing them.
  const root = trace.byId.get('team-leader')!.span;
  const worker = agent('worker', 'team-leader');
  const remote: TraceDetail = { traceId: 'external', revision: 'v1', status: 'success', rootSpanId: 'worker', spans: [
    { ...worker, traceId: 'external', parentSpanId: undefined, attributes: { ...worker.attributes,
      'openjiuwen.execution.subject.parent_id': root.attributes['openjiuwen.execution.subject.id'] } },
    { ...span('model', 'worker', 'model', 6, { tokens: 7 }), traceId: 'external' },
  ] };
  const run: TeamRunEvidence = { traceId: root.traceId, traceRevision: 'main', revision: 'team', conflicts: 0,
    incomplete: false, executionsTotal: 1, handoffsTotal: 0, handoffs: [], executions: [{
      traceId: 'external', spanId: 'worker', revision: 'v1', subject: 'team-member:session:team:worker',
      kind: 'team_member', skills: [], events: 1, failed: false,
    }] };
  const joined = linkedMemberSpans(root, run, remote);
  const combined = teamTraceView(indexTraceSpans([...trace.items.map(item => item.span), ...joined], root.spanId), root.spanId);
  assert.equal(traceUsage(combined.items.map(item => item.span)).total, 48);
  assert.equal(traceOwningAgent(combined, 'external:model'), 'external:worker');
  assert.equal(combined.byId.get('external:worker')?.span.traceId, 'external');
  assert.equal(remote.spans[1].spanId, 'model');
  assert.equal(remote.spans[0].parentSpanId, undefined);
  assert.deepEqual(linkedMemberSpans(root, run, { ...remote, revision: 'v2' }), []);
  assert.deepEqual(linkedMemberSpans(root, run, { ...remote, nextSpanCursor: 'more' }), []);
  assert.deepEqual(linkedMemberSpans(root, { ...run, conflicts: 1 }, remote), []);
  assert.deepEqual(linkedMemberSpans(root, { ...run, executions: [...run.executions, ...run.executions] }, remote), []);
  assert.deepEqual(linkedMemberSpans(agent('different'), run, remote), []);
  const member = teamAgentView(trace, 'auditor');
  assert.deepEqual(teamTraceView(trace, 'auditor').ordered, member.ordered);
  assert.equal(member.duration, 5000000n);
  assert.equal(member.byId.get('check')?.span.attributes['agent_insight.skill.owner_unresolved'], true);
  assert.equal(traceAgentProfile(trace, 'auditor').parent?.span.spanId, 'team-leader');
  assert.deepEqual([leader, member, teamAgentView(trace, 'collector')].map(view =>
    traceUsage(view.items.map(row => row.span)).total), [11, 13, 17]);
});

function nativeTeam() {
  const agent = (id: string) => span(id, id === 'leader' ? undefined : 'leader', 'agent', id === 'leader' ? 1 : 6, {
    'openjiuwen.execution.subject.id': 'team-member:s:t:' + id,
    'openjiuwen.execution.subject.kind': id === 'leader' ? 'team_leader' : 'team_member',
  });
  const tool = (id: string, parent: string, name: string, data: object, time = 4) =>
    span(id, parent, 'tool', time, { 'gen_ai.tool.name': name, 'gen_ai.tool.call.result': JSON.stringify({ success: true, data }) });
  const tasks = [{ task_id: 'a', assignee: 'collector' }, { task_id: 'b', assignee: 'auditor' }];
  const create = (entries = tasks) => tool('create', 'agent.leader.react_iteration.1', 'create_task', { tasks: entries });
  const claim = (id: string, parent: string, task_id: string) => tool(id, parent, 'claim_task', { task_id }, 8);
  const envelope = span('session', undefined, 'span', 0, {
    'openjiuwen.span.input': '你收到一条消息：\n' + JSON.stringify({ type: 'user input', content: 'Check both pages' }),
  });
  const base = [
    { ...envelope, name: 'team.t', endTimeUnixNano: '12000000' }, { ...agent('leader'), name: 'team.t' },
    span('agent.leader.react_iteration.1', 'leader', 'chain', 2), span('llm', 'agent.leader.react_iteration.1', 'model', 2, { tokens: 100 }),
    agent('collector'), agent('auditor'), span('read', 'collector', 'model', 7, { tokens: 20 }),
    span('skill', 'read', 'skill', 9), span('audit', 'auditor', 'model', 7, { tokens: 30 }),
  ];
  const lifetime = span('task.a', 'session', 'span', 5, { 'agentteam.task.id': 'a', 'agentteam.task.assignee': 'collector' });
  const claimed = span('task.a.claimed', 'task.a', 'span', 8, { 'agentteam.task.id': 'a', 'agentteam.task.assignee': 'collector' });
  return { base, tasks, create, claim, lifetime, claimed, tool, agent };
}

test('Jiuwen team projects two verified tasks under the model call without changing the archived spans', () => {
  const { base, create, claim, lifetime, claimed } = nativeTeam();
  const spans = [...base, create(), lifetime, claimed, claim('claim', 'audit', 'b'), claim('repeat', 'audit', 'b'),
    span('team.completed', 'session', 'span', 11), span('unrelated', undefined, 'span', 13)];
  const original = structuredClone(spans);
  const raw = indexTraceSpans(spans, 'leader');
  const view = teamTraceView(raw, 'leader');
  const parent = (id: string) => view.rowById.get(id)?.parentId;
  assert.equal(parent('create'), 'llm');
  assert.equal(parent('task.a'), 'create');
  assert.equal(parent('collector'), 'task.a');
  assert.equal(parent(parent('auditor')!), 'create');
  assert.equal(view.byId.get(parent('auditor')!)?.span.name, 'b');
  assert.equal(traceSpawnedChild(view, view.byId.get('task.a')!.span)?.span.spanId, 'collector');
  assert.equal(traceAgentProfile(view, 'leader').childrenByEvent.get('task.a')?.[0].span.spanId, 'collector');
  assert.equal(traceOwningAgent(view, 'skill'), 'collector');
  assert.equal(view.ordered[1].id, 'user:session');
  assert.equal(traceSpanName(view.byId.get('user:session')!.span), 'Check both pages');
  assert.equal(view.ordered.at(-1)?.id, 'team.completed');
  assert.equal(view.duration, 12000000n);
  assert.equal(view.items.filter(item => item.kind === 'task').length, 2);
  assert.equal(teamDispatchCount(view.items.map(item => item.span)), 2);
  assert.equal(traceUsage(view.items.map(item => item.span)).total, 150);
  assert.equal(traceUsage(teamAgentRows(view, 'leader').map(item => item.span)).total, 100);
  const open = defaultTraceBranches(view);
  assert.ok(view.ordered.every(row => !row.parentId || open.has(row.parentId)));
  assert.equal(teamTraceView(raw, 'leader', undefined, false).rowById.get('collector')?.parentId, 'leader');
  assert.equal(teamTraceView(raw, 'collector').items.length, 3);
  assert.deepEqual(spans, original);
});

test('Jiuwen keeps ambiguous, missing, failed and multi-task assignments at their original scope', () => {
  const { base, create, tasks, claim, lifetime, claimed, tool, agent } = nativeTeam();
  const render = (...extra: ObservationSpan[]) => teamTraceView(indexTraceSpans([...base, ...extra], 'leader'), 'leader');
  const spawn = tool('spawn', 'llm', 'spawn_teammate', { member_name: 'collector' });
  const take = claim('claim', 'read', 'a');
  assert.equal(render(spawn).rowById.get('collector')?.parentId, 'spawn');
  const many = create([...tasks, { task_id: 'c', assignee: 'collector' }]);
  for (const extra of [
    [create(), spawn], [many, take], [many, take, claim('other', 'read', 'c')],
    [create(), take, claim('other', 'audit', 'a')], [create(), take, { ...agent('collector'), spanId: 'duplicate' }],
    [create(), lifetime, { ...claimed, attributes: { ...claimed.attributes, 'agentteam.task.assignee': 'auditor' } }],
    [create(), { ...take, attributes: { ...take.attributes, 'otel.status_code': 'ERROR' } }],
    [create(), { ...take, traceId: 'other' }], [create(), { ...take, attributes: { ...take.attributes, 'gen_ai.tool.call.result': '{' } }],
  ]) {
    const view = render(...extra);
    assert.equal(view.rowById.get('collector')?.parentId, 'leader');
    assert.equal(view.ordered.filter(row => row.id === 'read').length, 1);
    assert.equal(traceUsage(view.items.map(item => item.span)).total, 150);
  }
  assert.equal(render(many, take).ambiguousTasks, false);
  const conflict = render(create(), take, claim('other', 'audit', 'a'));
  assert.equal(conflict.ambiguousTasks, true);
  assert.equal(conflict.taskConflicts?.[0].id, 'a');
  assert.deepEqual(new Set(conflict.taskConflicts?.[0].members), new Set(['collector', 'auditor']));
  const missing = span('missing', 'llm', 'tool', 4, { 'gen_ai.tool.name': 'create_task' });
  const repeated = ['claim1', 'claim2'].map(id => span(id, 'read', 'tool', 9, { 'gen_ai.tool.name': 'claim_task',
    'agentteam.task.id': 'a', 'tool.status': 'completed' }));
  const history = render(missing, ...repeated);
  assert.equal(history.ambiguousTasks, false);
  assert.equal(history.missingReceipt, true);
  assert.equal(history.rowById.get('collector')?.parentId, 'leader');
  assert.equal(teamDispatchCount(history.items.map(item => item.span)), null);
  const verified = render(create(), ...repeated);
  assert.equal(verified.ambiguousTasks, false);
  const task = verified.rowById.get('collector')!.parentId!;
  assert.deepEqual(verified.byId.get(task)?.span.attributes['agentteam.task.claim_calls'], ['claim1', 'claim2']);
  assert.equal(teamDispatchCount(verified.items.map(item => item.span)), 2);
  assert.equal(render(create(), take, span('input', 'leader', 'message', 1, { role: 'user', content: 'original' }))
    .items.filter(item => item.kind === 'message').length, 1);
});

test('explicit delegation takes precedence over a team-level task inference', () => {
  const { base, create, claim } = nativeTeam();
  const source = base.map(item => item.spanId === 'collector' ? { ...item, parentSpanId: 'delegation' } : item);
  const view = teamTraceView(indexTraceSpans([...source, span('delegation', 'llm', 'task', 3),
    create(), claim('claim', 'read', 'a')], 'leader'), 'leader');
  assert.deepEqual(view.children.get('delegation'), ['collector']);
  assert.equal(view.rowById.get('delegation')?.parentId, 'llm');
});
