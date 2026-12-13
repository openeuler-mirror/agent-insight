import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
const pick = (a: ObservationSpan['attributes'], keys: string[]) => {
  for (const key of keys) if (a[key] !== undefined && a[key] !== null) return a[key];
};

export function spanBundle(traceId: string, spans: readonly ObservationSpan[]) {
  const ordered = [...spans].sort((a, b) => a.startTimeUnixNano.length - b.startTimeUnixNano.length ||
    a.startTimeUnixNano.localeCompare(b.startTimeUnixNano) || a.spanId.localeCompare(b.spanId));
  const byId = new Map(ordered.map(s => [s.spanId, s]));
  const agents = new Map(ordered.filter(s => ['agent', 'execute_agent', 'invoke_agent', 'skill', 'execute_skill'].includes(
    String(s.attributes.kind ?? s.attributes['gen_ai.operation.name'])) || typeof s.attributes.executionId === 'string' && !s.attributes.role).map(s => [s.spanId, s]));
  const fallback = ordered.find(s => !s.parentSpanId) ?? ordered[0];
  if (fallback) agents.set(fallback.spanId, fallback);
  const owner = (span: ObservationSpan): ObservationSpan => {
    let node = span;
    const seen = new Set<string>();
    while (node.parentSpanId && !seen.has(node.spanId)) {
      if (agents.has(node.spanId)) return node;
      seen.add(node.spanId);
      const parent = byId.get(node.parentSpanId);
      if (!parent) break;
      node = parent;
    }
    return agents.get(node.spanId) ?? fallback;
  };
  const groups = new Map<string, ObservationSpan[]>();
  for (const span of ordered) { const id = owner(span).spanId; const group = groups.get(id) ?? []; group.push(span); groups.set(id, group); }
  const executions = [...agents.values()].map(agent => {
    const interactions: Record<string, unknown>[] = [];
    const group = groups.get(agent.spanId) ?? [];
    const hasUserEvents = group.some(({ attributes: a }) =>
      a.role === 'user' || a.role === 'human' || a.kind === 'user' || a.trace_kind === 'user');
    const projectedCalls = new Set(group.filter(s => ['tool','execute_tool'].includes(String(s.attributes.kind ?? s.attributes['gen_ai.operation.name'])))
      .flatMap(s => typeof s.attributes['gen_ai.tool.call.id'] === 'string' ? [s.attributes['gen_ai.tool.call.id']] : []));
    for (const span of group) {
      const a = span.attributes;
      const kind = String(a.kind ?? a['gen_ai.operation.name'] ?? '');
      const input = pick(a, ['gen_ai.input.messages', 'llm.input_messages', 'requestMessages', 'input', 'input.value', 'query']);
      const output = pick(a, ['gen_ai.output.messages', 'output', 'output.value', 'content', 'gen_ai.tool.call.result']);
      const rawStatus = pick(a, ['otel.status_code', 'status', 'executionStatus', 'traceStatus']);
      const error = text(pick(a, ['exception.message', 'errorMessage', 'error', 'otel.status_message']));
      const failed = rawStatus === 2 || /^(ERROR|error|failed|failure|timeout|timed_out|interrupted)$/.test(String(rawStatus));
      const source = { _source_span: span.spanId, spanId: span.spanId, timestamp: new Date(Number(BigInt(span.startTimeUnixNano) / 1_000_000n)).toISOString(),
        agent: agent.name, name: span.name, trace_kind: kind, status: failed ? 'error' : 'success', error: error || undefined };
      const original = record(a.interaction);
      if (Object.keys(original).length) {
        if (a.role === 'tool' && projectedCalls.has(String(original.tool_call_id))) continue;
        const calls = Array.isArray(original.tool_calls) ? original.tool_calls.filter(call => !projectedCalls.has(String(record(call).id))) : undefined;
        const parts = Array.isArray(original.parts) ? original.parts.filter(part => record(part).type !== 'tool' || !projectedCalls.has(String(record(part).callID))) : undefined;
        interactions.push({ ...original, ...source, role: a.role === 'opencode' ? 'user' : a.role ?? original.role ?? 'assistant',
          content: original.content ?? a.content ?? '', tool_calls: calls, parts });
        continue;
      }
      if (kind === 'tool' || kind === 'execute_tool') {
        interactions.push({ ...source, role: 'assistant', content: '',
          reasoning_content: text(a.reasoning_content ?? a['gen_ai.reasoning']), tool_calls: [{
          id: text(a['gen_ai.tool.call.id'] ?? span.spanId), type: 'function',
          function: { name: text(a['gen_ai.tool.name'] ?? a.toolName ?? span.name),
            arguments: text(pick(a, ['gen_ai.tool.call.arguments', 'arguments', 'input', 'input.value'])) },
          state: failed ? 'error' : 'success', output: text(output) || error,
        }] });
        continue;
      }
      // The session summary repeats the first prompt and the last answer.
      if (a['agent_insight.session_root'] === true) continue;
      if (a.role === 'user' || a.role === 'human' || kind === 'user' || a.trace_kind === 'user') {
        const prompt = a.content ?? a.input ?? a['input.value'] ?? a.query ?? input;
        interactions.push({ ...source, role: 'user', trace_kind: 'user',
          content: text(prompt ?? (a['agent_insight.session_turn'] === true ? undefined : output)) });
        continue;
      }
      let messages = input;
      if (typeof messages === 'string') { try { messages = JSON.parse(messages); } catch {} }
      if (Array.isArray(messages)) {
        for (const message of messages) {
          if (message && typeof message === 'object' &&
              (message.role === 'system' || (!hasUserEvents && ['user', 'human'].includes(String(message.role)))))
            interactions.push({ ...source, role: message.role === 'human' ? 'user' : message.role,
              trace_kind: message.role === 'system' ? 'system' : 'user', content: text(message.content) });
        }
      }
      if (output !== undefined || a.reasoning_content || a['gen_ai.reasoning']) {
        interactions.push({ ...source, role: 'assistant', content: text(output),
          reasoning_content: text(a.reasoning_content ?? a['gen_ai.reasoning']),
          requestMessages: Array.isArray(messages) ? messages : undefined });
      }
    }
    return { execution: { id: traceId + ':' + agent.spanId, taskId: agent.spanId, agentName: agent.name,
      parentExecutionId: agent !== fallback && agent.parentSpanId && byId.has(agent.parentSpanId) ? traceId + ':' + owner(byId.get(agent.parentSpanId) ?? fallback).spanId : null,
      timestamp: interactions[0]?.timestamp, framework: text(agent.attributes['agent_insight.framework'] ?? agent.attributes.framework),
      query: text(agent.attributes.query) }, session: { interactions } };
  });
  return { format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: fallback ? traceId + ':' + fallback.spanId : traceId, executions };
}
