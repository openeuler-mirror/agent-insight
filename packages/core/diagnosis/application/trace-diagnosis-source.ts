import { isAgentOperation, isFailedJiuwenSkillLoad, isJiuwenInternalAgentSpan, isJiuwenSkillLoader, type ObservationSpan } from '../../observation/interfaces/trace-service';

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
const pick = (a: ObservationSpan['attributes'], keys: string[]) => {
  for (const key of keys) if (a[key] !== undefined && a[key] !== null) return a[key];
};

const isUser = (a: ObservationSpan['attributes']) => a.role === 'user' || a.role === 'human' ||
  a.kind === 'user' || a.trace_kind === 'user' || a['openjiuwen.trajectory.record.kind'] === 'turn';

// A Jiuwen Skill load is a call by the current agent, not an independent execution.
const interactionKind = (span: ObservationSpan) =>
  isJiuwenSkillLoader(span) ? 'tool' : String(span.attributes.kind ?? span.attributes['gen_ai.operation.name'] ?? '');

// A load may name its owner even when its branch cannot supply finding anchors.
export function jiuwenVersionLoads(root: ObservationSpan, byId: ReadonlyMap<string, ObservationSpan>,
  executions: ReadonlySet<string>, linked: ReadonlySet<string>) {
  const subject = (span: ObservationSpan) => {
    const id = span.attributes['openjiuwen.execution.subject.id'];
    return typeof id === 'string' ? id.trim() : '';
  };
  const owner = subject(root);
  const loads: ObservationSpan[] = [];
  for (const span of byId.values()) {
    if (!isJiuwenSkillLoader(span) || span.attributes['agent_insight.skill.owner_unresolved'] === true) continue;
    if (linked.has(span.spanId)) {
      loads.push(span);
      continue;
    }
    if (!owner || subject(span) !== owner) continue;
    // A shared subject ID must not cross an independent execution boundary.
    let parent = span.parentSpanId;
    const seen = new Set<string>();
    while (parent && parent !== root.spanId && !executions.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      parent = byId.get(parent)?.parentSpanId;
    }
    if (!parent || parent === root.spanId) loads.push(span);
  }
  return loads;
}

export function spanBundle(traceId: string, spans: readonly ObservationSpan[]) {
  const ordered = [...spans].sort((a, b) => a.startTimeUnixNano.length - b.startTimeUnixNano.length ||
    a.startTimeUnixNano.localeCompare(b.startTimeUnixNano) || a.spanId.localeCompare(b.spanId));
  const byId = new Map(ordered.map(s => [s.spanId, s]));
  const hasJiuwenLoad = ordered.some(isJiuwenSkillLoader);
  const agents = new Map(ordered.filter(span => {
    if (isJiuwenSkillLoader(span)) return false;
    const kind = interactionKind(span);
    if (kind === 'skill' || kind === 'execute_skill') return true;
    if (hasJiuwenLoad && isJiuwenInternalAgentSpan(span)) return false;
    return ['agent', 'execute_agent', 'invoke_agent'].includes(kind) || (hasJiuwenLoad && isAgentOperation(span)) ||
      (typeof span.attributes.executionId === 'string' && !span.attributes.role);
  }).map(s => [s.spanId, s]));
  const leader = ordered.find(s => !s.parentSpanId && agents.has(s.spanId) &&
    s.attributes['openjiuwen.execution.subject.kind'] === 'team_leader');
  const fallback = leader ?? ordered.find(s => !s.parentSpanId) ?? ordered[0];
  if (fallback) agents.set(fallback.spanId, fallback);
  const owner = (span: ObservationSpan): ObservationSpan | undefined => {
    let node = span;
    const seen = new Set<string>();
    while (node.parentSpanId && !seen.has(node.spanId)) {
      if (agents.has(node.spanId)) return node;
      seen.add(node.spanId);
      const parent = byId.get(node.parentSpanId);
      if (!parent) break;
      node = parent;
    }
    return agents.get(node.spanId) ?? (leader ? undefined : fallback);
  };
  const groups = new Map<string, ObservationSpan[]>();
  for (const span of ordered) {
    const id = owner(span)?.spanId;
    if (!id) continue;
    const group = groups.get(id) ?? [];
    group.push(span);
    groups.set(id, group);
  }
  const executions = [...agents.values()].map(agent => {
    const interactions: Record<string, unknown>[] = [];
    const team = ['team_leader', 'team_member'].includes(text(agent.attributes['openjiuwen.execution.subject.kind']));
    const agentName = team ? text(agent.attributes['gen_ai.agent.name']) || agent.name : agent.name;
    const group = groups.get(agent.spanId) ?? [];
    const models = group.filter(({ attributes: a }) => a.kind === 'llm' ||
      ['chat', 'generate_content', 'text_completion', 'embeddings'].includes(String(a['gen_ai.operation.name'])));
    const calls = models.filter(s => s.attributes['agent_insight.model.aggregate'] !== true);
    const modelIds = new Set((calls.length ? calls : models).map(span => span.spanId));
    const reasoning = new Map<string, string[]>();
    for (const { attributes: a, parentSpanId } of group) {
      if (a['openjiuwen.trajectory.record.kind'] !== 'reasoning' || !parentSpanId || !modelIds.has(parentSpanId)) continue;
      const chunks = reasoning.get(parentSpanId) ?? [];
      chunks.push(text(a['gen_ai.output.messages'] ?? a.content ?? a.output));
      reasoning.set(parentSpanId, chunks);
    }
    const hasUserEvents = group.some(span => isUser(span.attributes)) || (team && !!agent.attributes.input);
    const prompts = new Set<string>();
    const projectedCalls = new Set(group.filter(s => ['tool','execute_tool'].includes(interactionKind(s)))
      .flatMap(s => typeof s.attributes['gen_ai.tool.call.id'] === 'string' ? [s.attributes['gen_ai.tool.call.id']] : []));
    for (const span of group) {
      const a = span.attributes;
      const kind = interactionKind(span);
      const loader = isJiuwenSkillLoader(span);
      const input = pick(a, ['gen_ai.input.messages', 'llm.input_messages', 'requestMessages', 'input', 'input.value', 'query']);
      const output = pick(a, ['gen_ai.output.messages', 'output', 'output.value', 'content', 'gen_ai.tool.call.result']);
      const rawStatus = pick(a, ['otel.status_code', 'tool.status', 'status', 'executionStatus', 'traceStatus']);
      const error = text(pick(a, ['exception.message', 'errorMessage', 'error', 'otel.status_message']));
      const failed = a['tool.status'] === 'failed' || (loader && isFailedJiuwenSkillLoad(span)) || rawStatus === 2 || /^(ERROR|error|failed|failure|timeout|timed_out|interrupted)$/.test(String(rawStatus));
      const source = { _source_span: span.spanId, spanId: span.spanId, timestamp: new Date(Number(BigInt(span.startTimeUnixNano) / 1_000_000n)).toISOString(),
        agent: agentName, ...(team && { teamAgent: true, sourceTraceId: a['agent_insight.native.trace_id'] ?? traceId,
          sourceSpanId: a['agent_insight.native.span_id'] ?? span.spanId }), name: span.name, trace_kind: modelIds.has(span.spanId) ? 'llm' : kind,
        modelID: modelIds.has(span.spanId) ? text(a['gen_ai.response.model'] ?? a['gen_ai.request.model'] ?? a.model) || undefined : undefined, status: failed ? 'error' : 'success', error: error || undefined };
      const original = record(a.interaction);
      if (!loader && Object.keys(original).length) {
        if (a.role === 'tool' && projectedCalls.has(String(original.tool_call_id))) continue;
        const calls = Array.isArray(original.tool_calls) ? original.tool_calls.filter(call => !projectedCalls.has(String(record(call).id))) : undefined;
        const parts = Array.isArray(original.parts) ? original.parts.filter(part => record(part).type !== 'tool' || !projectedCalls.has(String(record(part).callID))) : undefined;
        interactions.push({ ...original, ...source, role: a.role === 'opencode' ? 'user' : a.role ?? original.role ?? 'assistant',
          content: original.content ?? a.content ?? '', tool_calls: calls, parts });
        continue;
      }
      if (kind === 'tool' || kind === 'execute_tool') {
        const skill = loader && a['skill.name'] ? { name: a['skill.name'],
          ...(a['skill.version'] != null && { version: a['skill.version'] }) } : undefined;
        interactions.push({ ...source, role: 'assistant', content: '',
          reasoning_content: text(a.reasoning_content ?? a['gen_ai.reasoning']), tool_calls: [{
          id: text(a['gen_ai.tool.call.id'] ?? span.spanId), type: 'function',
          function: { name: text(a['gen_ai.tool.name'] ?? a.toolName ?? span.name),
            arguments: text(loader ? a['gen_ai.tool.call.arguments'] ?? a['gen_ai.tool.input'] ?? a.input ?? a['input.value']
              : pick(a, ['gen_ai.tool.call.arguments', 'arguments', 'input', 'input.value'])) },
          ...(skill && { skill }),
          state: failed ? 'error' : 'success',
          output: team && output == null && a['gen_ai.tool.output'] == null && !error ? undefined :
            text(loader ? a['gen_ai.tool.call.result'] ?? a['gen_ai.tool.output'] ?? output : output ?? a['gen_ai.tool.output']) || error,
        }] });
        continue;
      }
      // The session summary repeats the first prompt and the last answer.
      if (a['agent_insight.session_root'] === true ||
          (a['agent_insight.model.aggregate'] === true && calls.length) ||
          (a['openjiuwen.trajectory.record.kind'] === 'reasoning' && span.parentSpanId && reasoning.has(span.parentSpanId))) continue;
      if (a.role === 'system' || kind === 'system' || a.trace_kind === 'system') {
        interactions.push({ ...source, role: 'system', trace_kind: 'system', content: text(a.content ?? input ?? output) });
        continue;
      }
      if (isUser(a)) {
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
              (message.role === 'system' || (!hasUserEvents && ['user', 'human'].includes(String(message.role))))) {
            const promptKey = team ? JSON.stringify(message) : '';
            if (team && prompts.has(promptKey)) continue;
            if (team) prompts.add(promptKey);
            interactions.push({ ...source, role: message.role === 'human' ? 'user' : message.role,
              trace_kind: message.role === 'system' ? 'system' : 'user', content: text(message.content ?? message.parts) });
          }
        }
      }
      if (team && !modelIds.has(span.spanId)) {
        if (span === agent && input && !Array.isArray(messages)) interactions.push({ ...source, role: 'user', trace_kind: 'user', content: text(input) });
        continue;
      }
      if (span === agent && modelIds.size && !modelIds.has(span.spanId) && !a.role) continue;
      const thought = a.reasoning_content ?? a['gen_ai.reasoning'] ?? a.reasoning ?? reasoning.get(span.spanId)?.join('\n');
      if (output !== undefined || thought || modelIds.has(span.spanId)) {
        interactions.push({ ...source, role: 'assistant', content: text(output),
          reasoning_content: text(thought),
          requestMessages: Array.isArray(messages) ? messages : undefined });
      }
    }
    const parent = agent !== fallback && agent.parentSpanId && byId.has(agent.parentSpanId)
      ? owner(byId.get(agent.parentSpanId)!) : undefined;
    return { execution: { id: traceId + ':' + agent.spanId, taskId: agent.spanId, agentName, ...(team && {
        teamAgent: true, isSubagent: agent !== fallback, coverage: agent.attributes['agent_insight.team.coverage'] ??
          (agent.attributes['evaluation.team.evidence'] ? 'history' : 'trace'),
        nativeTraceId: agent.attributes['agent_insight.native.trace_id'],
      }),
      llmCallCount: modelIds.size || (interactions.some(row => row.role === 'assistant' && !row.tool_calls) ? undefined : 0),
      parentExecutionId: parent ? traceId + ':' + parent.spanId : null,
      timestamp: interactions[0]?.timestamp, framework: text(agent.attributes['agent_insight.framework'] ?? agent.attributes.framework),
      query: text(agent.attributes.query) }, session: { interactions } };
  });
  return { format: 'agent-insight.trace-bundle', version: 1, rootExecutionId: fallback ? traceId + ':' + fallback.spanId : traceId, executions };
}
