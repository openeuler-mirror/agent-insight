/* eslint-disable @typescript-eslint/no-explicit-any -- malformed OTLP fixtures intentionally violate the runtime schema */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { normalizeAutoGenOtlpTraces } from '@/lib/ingest/otel/autogen';
import { normalizeClaudeOtlpTraces } from '@/lib/ingest/claude-otel/otlp-json';
import { normalizeOtlpTraces } from '@/lib/ingest/otel/normalize';
import { aggregateOtelTraceEvents } from '@/lib/ingest/otel/aggregate';
import { computeCallStats } from '@/lib/fleet/call-stats';
import { autoGenAdapter, autoGenCallStatsInteractions } from '@/lib/ingest/adapters/autogen';
import { getTraceLifecycle } from '@/lib/observe/trace-lifecycle';
import { buildAgentCallTree, type AgentNode } from '@/lib/engine/observability/agent-trace';

for (const version of ['075', '0.4.9', '0.5.7', '0.6.2']) {
  test(`real AutoGen ${version}: concurrent teams, ownership, tools, deduplication and tree`, () => {
    const body = JSON.parse(fs.readFileSync(`test/fixtures/autogen/${version}.json`, 'utf8'));
    const events = normalizeOtlpTraces(body, { authenticatedUser: 'autogen-test' });
    const streaming = aggregateOtelTraceEvents('autogen-smoke-stream', events)!;
    assert.equal(streaming.llm_call_count, 1);
    assert.equal(streaming.final_result, 'streamed answer');
    // Historical fixtures predate cancellation metadata; do not infer it from missing output.
    const cancelled = events.filter(e => e.sessionId === 'autogen-smoke-cancel');
    assert.ok(cancelled.filter(e => ['chain', 'agent', 'llm'].includes(e.kind)).every(e => e.attributes['agent.insight.status'] === 'completed'));
    const cancelledRecord = aggregateOtelTraceEvents('autogen-smoke-cancel', cancelled)!;
    assert.ok(cancelledRecord.trace_completed_at);
    const lifecycle = getTraceLifecycle(cancelledRecord.trace_completed_at, cancelledRecord);
    assert.equal(lifecycle.traceStatus, 'success');
    assert.equal(lifecycle.traceStatusReason, 'session-ended');
    const failedEvents = cancelled.map(e => ({ ...e, attributes: { ...e.attributes, 'agent.insight.status': 'failed' } }));
    const failedRecord = aggregateOtelTraceEvents('autogen-smoke-cancel', failedEvents)!;
    assert.equal(getTraceLifecycle(failedRecord.trace_completed_at, failedRecord).traceStatusReason, 'execution-failed');
    for (const scenario of ['normal', 'failure']) {
      const id = `autogen-smoke-${scenario}`;
      const record = aggregateOtelTraceEvents(id, [...events, ...events])!;
      assert.ok(record);
      assert.equal(getTraceLifecycle(record.trace_completed_at, record).traceStatus, 'success');
      const incomplete = aggregateOtelTraceEvents(id, events.map(e => ({ ...e, attributes: { ...e.attributes, 'autogen.incomplete': true } })))!;
      assert.ok(incomplete.failures?.some(f => f.failure_type === 'autogen-trace-incomplete'));
      assert.equal(getTraceLifecycle(incomplete.trace_completed_at, incomplete).traceStatus, 'success');
      assert.equal(record.framework, 'autogen');
      assert.equal(record.user, 'autogen-test');
      assert.equal(record.llm_call_count, 2);
      assert.equal(record.tool_call_count, 1);
      assert.equal(record.tool_call_error_count, scenario === 'failure' ? 1 : 0);
      assert.equal(record.final_result, 'reviewed');
      const rows = record.interactions as any[];
      const toolRow = rows.find(r => r.tool_calls?.some((c: any) => c.function.name === 'lookup'));
      assert.equal(toolRow.subagent_name, 'researcher');
      assert.ok(toolRow.requestMessages.some((m: any) => m.role === 'system' && m.content));
      assert.ok(toolRow.requestMessages.some((m: any) => m.role === 'user' && m.content === 'Research Trace'));
      assert.ok(toolRow.subagent_session_id.startsWith(id + '/agent/'));
      const tool = toolRow.tool_calls[0];
      assert.equal(tool.id, 'call-1');
      assert.equal(JSON.parse(tool.function.arguments).query, scenario === 'failure' ? 'fail' : 'Trace');
      assert.match(tool.output, scenario === 'failure' ? /intentional tool failure/ : /found:Trace/);
      const tree = buildAgentCallTree(rows);
      assert.ok(tree);
      const countLlms = (node: NonNullable<typeof tree>): number => node.stats.llmCalls + node.children.reduce((sum, child) => sum + countLlms(child), 0);
      assert.equal(countLlms(tree), 2);
      assert.equal(tree.children.length, 2);
      assert.deepEqual(tree.children.map(c => c.agentName).sort(), ['researcher', 'reviewer']);
      for (const agent of events.filter(e => e.sessionId === id && e.kind === 'agent')) {
        const child: AgentNode = tree.children.find(c => c.agentName === agent.attributes['gen_ai.agent.name'])!;
        assert.equal(child.startedAt, agent.startTimeMs);
        assert.equal(child.endedAt, agent.startTimeMs + agent.latencyMs);
        assert.equal(child.stats.durationMs, agent.latencyMs);
      }
    }
  });
}


test('AutoGen project name uses the existing root Span name and preserves legacy fallback', () => {
  const body = JSON.parse(fs.readFileSync('test/fixtures/autogen/0.4.9.json', 'utf8'));
  const events = normalizeOtlpTraces(body, { authenticatedUser: 'autogen-test' });
  const id = 'autogen-smoke-normal';
  const renamed = events.map(e => e.sessionId === id && e.kind === 'chain' ? { ...e, name: 'FinancialReporter' } : e);
  const record = aggregateOtelTraceEvents(id, renamed)!;
  assert.equal(record.agentName, 'FinancialReporter');
  assert.equal(buildAgentCallTree(record.interactions as any[])?.agentName, 'FinancialReporter');
  assert.equal(record.llm_call_count, 2);
  assert.equal(record.tool_call_count, 1);
  const legacy = events.map(e => e.sessionId === id && e.kind === 'chain' ? { ...e, name: 'AutoGen task' } : e);
  assert.equal(aggregateOtelTraceEvents(id, legacy)!.agentName, 'AutoGen task');
  assert.equal(aggregateOtelTraceEvents(id, renamed.map(e => e.kind === 'chain' ? { ...e, name: '' } : e))!.agentName, 'AutoGen task');
});


test('AutoGen malformed OTLP containers, timestamps and usage are safe', () => {
  for (const body of [null, {}, { resourceSpans: {} }, { resourceSpans: [null, { scopeSpans: {} }, { scopeSpans: [null, { spans: {} }] }] }]) {
    assert.doesNotThrow(() => normalizeAutoGenOtlpTraces(body));
  }
  const body = JSON.parse(fs.readFileSync('test/fixtures/autogen/075.json', 'utf8'));
  for (const resource of body.resourceSpans) for (const scope of resource.scopeSpans) for (const span of scope.spans) {
    span.startTimeUnixNano = 'invalid'; span.endTimeUnixNano = {};
    span.events = [null, { name: 'autogen.message', attributes: [], timeUnixNano: 'invalid' }];
    for (const attr of span.attributes || []) if (attr.key.startsWith('gen_ai.usage.')) attr.value = { stringValue: 'Infinity' };
  }
  body.resourceSpans.push(null, { scopeSpans: null });
  const events = normalizeOtlpTraces(body);
  assert.ok(events.length);
  assert.ok(events.every(e => Number.isFinite(e.startTimeMs) && Number.isFinite(e.usage.total_tokens)));
  assert.doesNotThrow(() => aggregateOtelTraceEvents('autogen-smoke-normal', events));
});

test('AutoGen aggregate safely handles malformed model messages and tool events', async () => {
  const { autoGenOtelTraceAdapter } = await import('@/lib/ingest/otel/adapters/autogen');
  assert.equal(autoGenOtelTraceAdapter.aggregate('broken', [null, { kind: 'chain', attributes: null }] as any), null);
  assert.equal(autoGenOtelTraceAdapter.aggregate('broken', null as any), null);
  const body = JSON.parse(fs.readFileSync('test/fixtures/autogen/075.json', 'utf8'));
  const events = normalizeOtlpTraces(body);
  for (const event of events) {
    event.name = {} as any;
    event.startTimeMs = NaN;
    event.latencyMs = Infinity;
    event.usage = null as any;
    if (event.kind === 'llm') event.attributes['input.value'] = '{"not":"an array"}';
    if (event.kind === 'agent') event.attributes['autogen.messages'] = [null,
      { data: '{"type":"ToolCallRequestEvent","content":[null,{}]}' },
      { data: '{"type":"ToolCallExecutionEvent","content":{}}' },
      { data: '{"type":"ToolCallExecutionEvent","content":[null,{}]}' },
      { data: 'invalid JSON' }];
  }
  const result = autoGenOtelTraceAdapter.aggregate('broken', events);
  assert.ok(result);
  assert.equal(result.tokens, 0);
  assert.ok(result.timestamp);
  assert.ok(Number.isFinite(result.timestamp instanceof Date ? result.timestamp.getTime() : Date.parse(result.timestamp)));
  assert.doesNotThrow(() => JSON.stringify(result));
});


test('AutoGen role lookup and error details reject object coercion and prototype keys', async () => {
  const { autoGenOtelTraceAdapter } = await import('@/lib/ingest/otel/adapters/autogen');
  const body = JSON.parse(fs.readFileSync('test/fixtures/autogen/075.json', 'utf8'));
  const events = normalizeOtlpTraces(body);
  const llm = events.find(e => e.kind === 'llm')!;
  llm.attributes['input.value'] = JSON.stringify([
    { type: { toString: null, valueOf: null }, content: 'object type' },
    { type: '__proto__', content: 'prototype type' },
    { type: 'toString', content: 'inherited property' },
    { type: 'SystemMessage', content: 'valid system' },
  ]);
  const sessionEvents = events.filter(e => e.sessionId === llm.sessionId);
  const root = sessionEvents.find(e => e.kind === 'chain')!;
  root.attributes['agent.insight.status'] = 'failed';
  root.attributes['error.message'] = { toString: null, valueOf: null };
  const result = autoGenOtelTraceAdapter.aggregate(llm.sessionId, sessionEvents)!;
  assert.equal(result.failures?.[0]?.context, 'failed');
  const row = result.interactions.find((r: any) => r.spanId === llm.spanId)!;
  assert.deepEqual(row.requestMessages.map((m: any) => m.role), ['user', 'user', 'user', 'system']);
});


test('AutoGen execution status uses standard OTLP status instead of private attributes', () => {
  for (const [code, expected] of [[2, 'failed'], ['STATUS_CODE_ERROR', 'failed'], [1, 'completed'], [0, 'completed'], [undefined, 'completed']] as const) {
    const body = JSON.parse(fs.readFileSync('test/fixtures/autogen/075.json', 'utf8'));
    for (const resource of body.resourceSpans) for (const scope of resource.scopeSpans) for (const span of scope.spans) {
      span.status = { code, message: code === 2 ? 'model error' : '' };
      span.attributes = [...(span.attributes || []).filter((a: any) => a.key !== 'autogen.status'), { key: 'autogen.status', value: { stringValue: code === 2 ? 'completed' : 'cancelled' } }];
    }
    const events = normalizeOtlpTraces(body, { authenticatedUser: 'autogen-test' });
    assert.ok(events.length);
    assert.ok(events.every(e => e.attributes['agent.insight.status'] === expected));
    const record = aggregateOtelTraceEvents('autogen-smoke-normal', events)!;
    assert.equal(getTraceLifecycle(record.trace_completed_at, record).traceStatus, expected === 'failed' ? 'failed' : 'success');
  }
});


test('AutoGen routing preserves unmarked spans sharing the autogen resource', () => {
  const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });
  const span = (id: string, attributes: any[]) => ({ traceId: 'trace-' + id, spanId: id,
    name: 'chat.completions', startTimeUnixNano: '1000000000', endTimeUnixNano: '2000000000', attributes });
  const marked = span('marked', [attr('agent.insight.framework', 'autogen'), attr('session.id', 'task'),
    attr('agent.insight.span.kind', 'llm'), attr('gen_ai.request.model', 'replay')]);
  const unmarked = span('unmarked', [attr('gen_ai.request.model', 'other-model')]);
  const incomplete = span('missing-session', [attr('agent.insight.framework', 'autogen'), attr('gen_ai.request.model', 'replay')]);
  const opts = { receivedAt: '2026-11-19T00:00:00.000Z', authenticatedUser: 'routing-test' };
  for (const scopes of [[{ spans: [marked, unmarked, incomplete] }], [{ spans: [marked] }, { spans: [unmarked, incomplete] }]]) {
    const body = { resourceSpans: [{ resource: { attributes: [attr('service.name', 'autogen')] }, scopeSpans: scopes }] };
    const original = JSON.stringify(body);
    const events = normalizeOtlpTraces(body, opts);
    assert.equal(events.filter(e => e.spanId === 'marked').length, 1);
    assert.equal(events.find(e => e.spanId === 'marked')?.sessionId, 'task');
    const expected = normalizeClaudeOtlpTraces({ resourceSpans: [{ ...body.resourceSpans[0], scopeSpans: [{ spans: [unmarked, incomplete] }] }] }, opts);
    assert.deepEqual(events.filter(e => e.spanId !== 'marked'), expected);
    assert.equal(events.length, 3);
    assert.equal(JSON.stringify(body), original);
  }
});

test('AutoGen service name alone falls back to the existing parser', () => {
  const body = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'autogen' } }] },
    scopeSpans: [{ spans: [{ traceId: 'native-trace', spanId: 'native-model', name: 'chat.completions',
      startTimeUnixNano: '1000000000', endTimeUnixNano: '2000000000', attributes: [
        { key: 'gen_ai.request.model', value: { stringValue: 'replay' } },
      ] }] }] }] };
  const expected = normalizeClaudeOtlpTraces(body);
  const opts = { receivedAt: '2026-11-19T00:00:00.000Z' };
  assert.equal(expected.length, 1);
  assert.deepEqual(normalizeOtlpTraces(body, opts), normalizeClaudeOtlpTraces(body, opts));
});


test('AutoGen four-version statistics projection preserves the Agent tree and real calls', () => {
  for (const version of ['075', '0.4.9', '0.5.7', '0.6.2']) {
    const body = JSON.parse(fs.readFileSync(`test/fixtures/autogen/${version}.json`, 'utf8'));
    const events = normalizeOtlpTraces(body).map(e => e.kind === 'llm' ? { ...e, latencyMs: 1250 } : e);
    for (const scenario of ['normal', 'failure']) {
      const record = aggregateOtelTraceEvents('autogen-smoke-' + scenario, events)!;
      const before = JSON.stringify(record.interactions);
      const tree = buildAgentCallTree(record.interactions);
      const stats = computeCallStats(autoGenCallStatsInteractions(record.interactions), { fallbackModel: record.model });
      assert.equal(Object.values(stats.llm).reduce((n, m) => n + m.n, 0), record.llm_call_count);
      assert.equal(Object.values(stats.llm).reduce((n, m) => n + m.unkN, 0), 0);
      assert.equal(Object.values(stats.llm).reduce((n, m) => n + m.sumMs, 0), 2500);
      assert.equal(Object.values(stats.tool).reduce((n, t) => n + t.n, 0), record.tool_call_count);
      assert.equal(Object.values(stats.tool).reduce((n, t) => n + t.errN, 0), record.tool_call_error_count);
      assert.equal(stats.tool.task, undefined);
      assert.equal(JSON.stringify(record.interactions), before);
      assert.deepEqual(buildAgentCallTree(record.interactions), tree);
      assert.deepEqual(tree?.children.map(c => c.stats.llmCalls), [1, 1]);
    }
  }
});

test('AutoGen statistics excludes markers rather than tool names and preserves real tools on synthetic hosts', () => {
  const rows = [{ role: 'assistant', trace_synthetic: true, tool_calls: [
    { trace_synthetic: true, function: { name: 'task' }, duration_ms: 1000 },
    { function: { name: 'task' }, duration_ms: 300, state: 'success' },
  ] }, { role: 'subagent', spanId: 'nested-model', subagent_session_id: 'nested-agent', model: 'replay',
    timeInfo: { created: 1000, completed: 2200 }, toolCalls: [{ name: 'lookup', duration_ms: 100 }] },
  { role: 'subagent', trace_synthetic: true, spanId: 'agent-boundary', model: 'replay' },
  { role: 'subagent', content: 'Agent summary' }];
  const before = JSON.stringify(rows);
  const stats = computeCallStats(autoGenCallStatsInteractions(rows));
  assert.equal(stats.llm.replay.n, 1);
  assert.equal(stats.llm.replay.sumMs, 1200);
  assert.equal(stats.tool.task.n, 1);
  assert.equal(stats.tool.lookup.n, 1);
  assert.equal(JSON.stringify(rows), before);
  assert.doesNotThrow(() => computeCallStats(autoGenCallStatsInteractions([null, 1, [], {},
    { role: 'subagent', spanId: '', tool_calls: [null, 4, {}] }])));
});


test('AutoGen official loader events reuse Skill rendering without converting ordinary tools', () => {
  for (const version of ['075', '0.4.9', '0.5.7', '0.6.2']) {
    const body = JSON.parse(fs.readFileSync(`test/fixtures/autogen/${version}.json`, 'utf8'));
    const source = normalizeOtlpTraces(body).filter(e => e.sessionId === 'autogen-smoke-normal');
    const run = source.find(e => e.kind === 'agent' && e.attributes['gen_ai.agent.name'] === 'researcher')!.attributes['autogen.agent.run_id'];
    const events = source.map(e => {
      const attrs = { ...e.attributes };
      if (e.kind === 'agent' && attrs['autogen.agent.run_id'] === run) {
        attrs['autogen.messages'] = [
          { time: 1000, data: JSON.stringify({ type: 'ToolCallRequestEvent', content: [
            { id: 'load-1', name: 'load_skill', arguments: JSON.stringify({ name: 'financial-analysis', version: 1 }) },
            { id: 'normal-1', name: 'lookup', arguments: JSON.stringify({ query: 'skill word in an ordinary query' }) },
          ] }) },
          { time: 1200, data: JSON.stringify({ type: 'ToolCallExecutionEvent', content: [
            { call_id: 'load-1', name: 'load_skill', content: 'Analyze the financial inputs. Never invent numbers.', is_error: false },
            { call_id: 'normal-1', name: 'lookup', content: 'ordinary result', is_error: false },
          ] }) },
        ];
      }
      if (e.kind === 'tool') {
        attrs['gen_ai.tool.call.id'] = 'load-1'; attrs.tool_name = 'load_skill';
        return { ...e, attributes: attrs, startTimeMs: 1000, latencyMs: 200 };
      }
      return { ...e, attributes: attrs };
    });
    const record = aggregateOtelTraceEvents('autogen-smoke-normal', events)!;
    const tree = buildAgentCallTree(record.interactions)!;
    const researcher = tree.children.find(c => c.agentName === 'researcher')!;
    const reviewer = tree.children.find(c => c.agentName === 'reviewer')!;
    const skill = researcher.events.find(e => e.kind === 'skill')!;
    assert.equal(skill.name, 'financial-analysis');
    assert.equal(skill.args.name, 'financial-analysis');
    assert.equal(skill.args.version, 1);
    assert.equal(skill.output, 'Analyze the financial inputs. Never invent numbers.');
    assert.equal(skill.completedAt! - skill.startedAt!, 200);
    assert.equal(researcher.events.filter(e => e.kind === 'skill').length, 1);
    assert.equal(researcher.events.filter(e => e.kind === 'tool').length, 1);
    assert.equal(reviewer.events.filter(e => e.kind === 'skill').length, 0);
    assert.equal(record.llm_call_count, 2);
    assert.equal(record.tool_call_count, 2);
    assert.deepEqual(autoGenAdapter.extractSkills!(record.interactions), [{ name: 'financial-analysis', version: 1 }]);
  }
});

for (const version of ['0.4.9', '0.5.7', '0.6.2', '0.7.5']) {
  test(`AutoGen ${version}: SDK OTLP lifecycle distinguishes success, failure and interruption`, () => {
    const body = JSON.parse(fs.readFileSync(`test/fixtures/autogen/cancellation-${version}.json`, 'utf8'));
    const events = normalizeOtlpTraces(body);
    const sessions = [...new Set(events.filter(e => e.framework === 'autogen').map(e => e.sessionId))];
    assert.equal(sessions.length, 10);
    for (const id of sessions) {
      const record = aggregateOtelTraceEvents(id, events)!;
      const expected = id.includes('success') ? 'completed' : id.includes('failure') ? 'failed' : 'interrupted';
      assert.equal(record.executionStatus, expected, id);
      assert.ok(record.trace_completed_at, id);
      assert.equal(getTraceLifecycle(record.trace_completed_at, record).traceStatus,
        expected === 'completed' ? 'success' : expected, id);
      assert.equal(record.failures?.some(f => f.failure_type === 'autogen-task-failed'), expected === 'failed', id);
      if (expected === 'interrupted') {
        const owned = events.filter(e => e.framework === 'autogen' && e.sessionId === id);
        for (const event of owned.filter(e => ['chain', 'agent', 'llm'].includes(e.kind))) {
          assert.equal(event.attributes['agent.insight.status'], 'cancelled', `${id}:${event.kind}`);
        }
        const rows = record.interactions as any[];
        assert.ok(rows.filter(row => row.model).every(row => row.status === 'cancelled'), id);
        const spawns = rows.flatMap(row => row.tool_calls || []).filter(call => call.trace_synthetic);
        assert.ok(spawns.length > 0 && spawns.every(call => call.state === 'cancelled'), id);
      }
    }
  });
}
