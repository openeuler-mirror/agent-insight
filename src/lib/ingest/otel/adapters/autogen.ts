/* eslint-disable @typescript-eslint/no-explicit-any */
import type { OtelTraceAdapter } from './types';
import type { OtelTraceEvent } from '../types';

const array = (value: any): any[] => Array.isArray(value) ? value : [];
const object = (value: any): boolean => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value: any): number => {
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : 0;
  return Number.isFinite(n) ? Math.max(0, n) : 0;
};
const asString = (value: unknown, fallback = ''): string => typeof value === 'string' ? value : fallback;
const roles = new Map<string, string>([
  ['SystemMessage', 'system'], ['UserMessage', 'user'],
  ['AssistantMessage', 'assistant'], ['FunctionExecutionResultMessage', 'tool'],
]);

function parse(value: any): any {
  try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return value; }
}
function text(value: any): string {
  const p = parse(value);
  try { return typeof p === 'string' ? p : typeof p?.content === 'string' ? p.content : JSON.stringify(p ?? '') ?? ''; } catch { return ''; }
}
const time = (n: any): number => { const value = count(n); return value <= 8640000000000000 ? value : 0; };
const iso = (n: number) => new Date(time(n)).toISOString();
const end = (e: OtelTraceEvent) => time(e.startTimeMs + e.latencyMs);

export const autoGenOtelTraceAdapter: OtelTraceAdapter = {
  id: 'autogen',
  matches: events => array(events).some(e => e?.framework === 'autogen'),
  aggregate(sessionId, events) {
    if (typeof sessionId !== 'string' || !sessionId || !Array.isArray(events)) return null;
    events = array(events).filter(e => object(e) && object(e.attributes)).map(e => ({
      ...e, startTimeMs: time(e.startTimeMs), latencyMs: time(e.latencyMs),
      usage: { input_tokens: count(e.usage?.input_tokens), output_tokens: count(e.usage?.output_tokens), total_tokens: count(e.usage?.total_tokens) },
    }));
    const root = events.find(e => e.kind === 'chain' && e.attributes['agent.insight.trace.completed'])
      || events.find(e => e.kind === 'chain');
    if (!root) return null;
    const agentName = (typeof root.name === 'string' ? root.name.trim() : '') || 'AutoGen task';
    const status = root.attributes['agent.insight.status'];
    const failures = [];
    if (status === 'failed') failures.push({
      failure_type: 'autogen-task-failed',
      description: 'AutoGen task failed',
      context: asString(root.attributes['error.message'], status),
      recovery: '',
    });
    if (events.some(e => e.attributes['autogen.incomplete'])) failures.push({
      failure_type: 'autogen-trace-incomplete',
      description: 'AutoGen Trace is incomplete: OpenTelemetry dropped events',
      context: 'Tool requests or results may be missing; counts are a lower bound.',
      recovery: 'Review OpenTelemetry SpanLimits before rerunning the task.',
    });
    const agents = events.filter(e => e.kind === 'agent' && typeof e.attributes['autogen.agent.run_id'] === 'string' && e.attributes['autogen.agent.run_id']);
    const llms = events.filter(e => e.kind === 'llm');
    const interactions: any[] = [{ role: 'user', content: text(root.attributes['input.value']), timestamp: iso(root.startTimeMs) }];
    const byCall = new Map<string, any>();
    for (const agent of agents) {
      const run = agent.attributes['autogen.agent.run_id'];
      const parentRun = agent.attributes['autogen.agent.parent_run_id'];
      interactions.push({ role: parentRun ? 'subagent' : 'assistant', subagent_session_id: parentRun,
        trace_synthetic: true, agent: parentRun ? undefined : agentName,
        content: '', timestamp: iso(agent.startTimeMs), tool_calls: [{
        id: `spawn:${run}`, type: 'function', trace_synthetic: true, state: agent.attributes['agent.insight.status'] === 'cancelled' ? 'cancelled' : agent.attributes['agent.insight.status'] === 'failed' ? 'error' : 'success',
        error: agent.attributes['error.message'],
        function: { name: 'task', arguments: JSON.stringify({ subagent_type: asString(agent.attributes['gen_ai.agent.name'], 'unknown'),
          subagent_session_id: run, description: text(agent.attributes['input.value']) }) },
        output: text(agent.attributes['output.value']), timing: { started_at: iso(agent.startTimeMs), completed_at: iso(end(agent)) },
      }] });
      interactions.push({ role: 'subagent', subagent_session_id: run, subagent_name: asString(agent.attributes['gen_ai.agent.name'], 'unknown'),
        trace_synthetic: true, content: '', timestamp: iso(agent.startTimeMs),
        timeInfo: { created: iso(agent.startTimeMs), completed: iso(end(agent)) } });
      const owned: any[] = [];
      for (const llm of llms.filter(e => e.attributes['autogen.agent.run_id'] === run)) {
        const row: any = { role: 'subagent', subagent_session_id: run, subagent_name: asString(agent.attributes['gen_ai.agent.name'], 'unknown'),
          agent: asString(agent.attributes['gen_ai.agent.name'], 'unknown'), model: llm.model, content: text(llm.attributes['output.value']),
          spanId: llm.spanId, traceId: llm.traceId, parentSpanId: llm.parentSpanId,
          requestMessages: array(parse(llm.attributes['input.value'])).filter(object).map((m: any) => ({
            role: roles.get(asString(m.type)) || asString(m.role, 'user'), content: m.content })),
          usage: { input_tokens: llm.usage.input_tokens, output_tokens: llm.usage.output_tokens, total: llm.usage.total_tokens },
          status: llm.attributes['agent.insight.status'], error: llm.attributes['error.message'],
          timestamp: iso(llm.startTimeMs), timeInfo: { created: iso(llm.startTimeMs), completed: iso(end(llm)) } };
        owned.push(row); interactions.push(row);
        const result = parse(llm.attributes['output.value']);
        if (Array.isArray(result)) for (const call of result) if (object(call) && typeof call.id === 'string') byCall.set(`${run}:${call.id}`, row);
      }
      const requests = new Map<string, any>();
      const usedSpans = new Set<string | undefined>();
      for (const entry of array(agent.attributes['autogen.messages'])) {
        if (!object(entry)) continue;
        const message = parse(entry.data);
        if (message?.type === 'ToolCallRequestEvent') for (const call of array(message.content)) {
          if (object(call) && typeof call.id === 'string') requests.set(call.id, call);
        }
        if (message?.type !== 'ToolCallExecutionEvent') continue;
        for (const result of array(message.content)) {
          if (!object(result) || typeof result.call_id !== 'string') continue;
          const call = requests.get(result.call_id);
          const ambiguous = [...requests.values()].filter(c => c.name === call?.name).length > 1;
          const native = events.find(e => e.kind === 'tool' && !usedSpans.has(e.spanId) && e.attributes['autogen.agent.run_id'] === run
            && (e.attributes['gen_ai.tool.call.id'] === result.call_id || (!ambiguous && !e.attributes['gen_ai.tool.call.id'] && e.attributes.tool_name === call?.name)));
          if (native) usedSpans.add(native.spanId);
          let host = byCall.get(`${run}:${result.call_id}`) || owned.at(-1);
          if (!host) {
            host = { role: 'subagent', subagent_session_id: run, subagent_name: asString(agent.attributes['gen_ai.agent.name'], 'unknown'), content: '', timestamp: iso(entry.time) };
            interactions.push(host);
          }
          (host.tool_calls ||= []).push({ id: result.call_id, type: 'function', state: result.is_error ? 'error' : 'success',
            function: { name: asString(call?.name, asString(result.name, 'unknown')), arguments: asString(call?.arguments, '{}') },
            output: result.content, result: result.content, error: result.is_error ? result.content : undefined,
            timing: { started_at: iso(native?.startTimeMs || entry.time), completed_at: iso(native ? end(native) : entry.time) } });
        }
      }
    }
    const tools = interactions.flatMap(i => i.tool_calls || []).filter(t => !t.trace_synthetic);
    return { task_id: sessionId, framework: 'autogen', agent: 'autogen', agentName,
      executionStatus: status === 'cancelled' ? 'interrupted' : status === 'failed' ? 'failed' : root.attributes['agent.insight.trace.completed'] ? 'completed' : undefined,
      failures,
      query: text(root.attributes['input.value']), final_result: text(root.attributes['output.value']),
      timestamp: new Date(root.startTimeMs), trace_started_at: new Date(root.startTimeMs),
      trace_completed_at: root.attributes['agent.insight.trace.completed'] ? new Date(end(root)) : undefined,
      latency: root.latencyMs, model: llms[0]?.model || 'unknown', user: root.user,
      tokens: llms.reduce((s, e) => count(s + e.usage.total_tokens), 0),
      input_tokens: llms.reduce((s, e) => count(s + e.usage.input_tokens), 0),
      output_tokens: llms.reduce((s, e) => count(s + e.usage.output_tokens), 0),
      llm_call_count: llms.length, tool_call_count: tools.length,
      tool_call_error_count: tools.filter(t => t.state === 'error').length, interactions };
  },
};
