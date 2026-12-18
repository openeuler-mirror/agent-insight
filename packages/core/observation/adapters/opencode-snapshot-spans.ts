import type { FrameworkInteraction } from '../interfaces/observation-framework-service';
import type { ObservationValue } from '../interfaces/trace-service';

type Data = Readonly<Record<string, ObservationValue>>;
type OpenCodeSnapshotSpan = {
  key: string;
  name: string;
  start: number;
  end?: number;
  parent?: string;
  attributes: Readonly<Record<string, ObservationValue | undefined>>;
};

const record = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const list = (value: unknown): readonly ObservationValue[] => Array.isArray(value) ? value : [];
const text = (...values: unknown[]) => values.find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
const integer = (input: unknown) => {
  const value = typeof input === 'string' && /^\d+$/.test(input) ? Number(input) : input;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
};
const time = (value: unknown) => {
  const ms = integer(value) ?? (typeof value === 'string' ? Date.parse(value) : NaN);
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 18_446_744_073_709 ? ms : undefined;
};

function usageAttributes(usage: Data) {
  const cache = record(usage.cache);
  const input = integer(usage.input);
  const output = integer(usage.output);
  const reasoning = integer(usage.reasoning);
  const cacheRead = integer(cache.read);
  const cacheWrite = integer(cache.write);
  const reportedTotal = integer(usage.total);
  if (![input, output, reasoning, cacheRead, cacheWrite, reportedTotal].some(value => value !== undefined && value > 0)) return {};
  const inputWithCache = input === undefined ? undefined : input + (cacheRead ?? 0) + (cacheWrite ?? 0);
  const extraReasoning = reasoning ?? 0;
  const outputWithReasoning = output === undefined ? undefined : output + (extraReasoning > output ? extraReasoning : 0);
  return {
    'gen_ai.usage.input_tokens': inputWithCache, 'gen_ai.usage.output_tokens': outputWithReasoning,
    'gen_ai.usage.total_tokens': reportedTotal || (inputWithCache ?? 0) + (outputWithReasoning ?? 0),
    'gen_ai.usage.reasoning.output_tokens': reasoning,
    'gen_ai.usage.cache_read.input_tokens': cacheRead, 'gen_ai.usage.cache_creation.input_tokens': cacheWrite,
  };
}

function targetSession(result: unknown) {
  if (typeof result !== 'string') return text(record(result).sessionID, record(result).session_id);
  const closed = result.match(/^\s*<subagent sessionID="(ses_[\w-]+)" state="(?:running|completed|error)">[\s\S]*<\/subagent>\s*$/);
  const old = result.match(/^\s*<task id="(ses_[\w-]+)" state="(?:running|completed|error)">[\s\S]*<\/task>\s*$/);
  const header = result.match(/^\s*task_id:[\t ]*(ses_[\w-]+)(?=[\t ]*(?:\(|\r?\n|$))/);
  return closed?.[1] ?? old?.[1] ?? header?.[1];
}

function projectedTools(data: Data, owner: string | undefined, messageKey: string, messageTime: number) {
  const specs = [
    ...list(data.parts).map(record).filter(part => part.type === 'tool'),
    ...list(data.tool_calls).map(record),
  ];
  const calls = new Map<string, OpenCodeSnapshotSpan>();
  for (const [index, current] of specs.entries()) {
    const state = record(current.state);
    const fn = record(current.function);
    const name = text(fn.name, current.tool, current.name);
    if (!name) continue;
    const part = current.type === 'tool';
    const id = text(current.callID, part ? undefined : current.id);
    const key = 'opencode-tool:' + JSON.stringify([owner, id ?? messageKey, id ? null : index]);
    const previous = calls.get(key);
    const status = text(state.status, current.state);
    const timing = record(current.timing ?? state.time);
    const start = time(timing.started_at ?? timing.start) ?? previous?.start ?? messageTime;
    const end = time(timing.completed_at ?? timing.end) ?? previous?.end;
    const output = current.output ?? state.output ?? previous?.attributes['gen_ai.tool.call.result'];
    const arguments_ = fn.arguments ?? state.input ?? previous?.attributes['gen_ai.tool.call.arguments'];
    const error = status === undefined ? previous?.attributes['otel.status_code'] : ['error', 'failed', 'cancelled', 'interrupted'].includes(status) ? 'ERROR' : undefined;
    calls.set(key, { key, name, parent: messageKey, start, end: end === undefined ? undefined : Math.max(start, end),
      attributes: {
        'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': name, 'gen_ai.tool.call.id': id,
        'gen_ai.tool.call.arguments': arguments_, 'gen_ai.tool.call.result': output, 'otel.status_code': error,
      } });
  }
  return [...calls.values()];
}

export function projectOpenCodeSnapshot(
  items: readonly FrameworkInteraction[], taskId: string, startTime: number,
  eventKey: (item: FrameworkInteraction, index: number) => string,
): OpenCodeSnapshotSpan[] {
  type Child = { name?: string; start: number; end: number; input?: ObservationValue; output?: ObservationValue };
  const children = new Map<string, Child>();
  const parents = new Map<string, { owner?: string; tool: OpenCodeSnapshotSpan }>();
  const messages = new Map<string, OpenCodeSnapshotSpan>();
  const tools = new Map<string, OpenCodeSnapshotSpan>();
  const childKey = (id: string) => 'opencode-agent:' + id;
  for (const [index, item] of items.entries()) {
    const data = item.data ?? {};
    const session = text(data.subagent_session_id);
    const owner = session !== taskId ? session : undefined;
    const timing = record(data.timeInfo);
    const start = time(timing.created) ?? item.timestamp ?? startTime;
    const end = Math.max(start, time(timing.completed) ?? item.timestamp ?? start);
    const role = item.role;
    const id = text(data.messageID, data.message_id, data.id);
    const key = id ? 'opencode-message:' + JSON.stringify([owner, id]) : eventKey(item, index);
    if (owner) {
      const prior = children.get(owner);
      children.set(owner, { name: text(data.subagent_name, prior?.name), start: Math.min(prior?.start ?? start, start),
        end: Math.max(prior?.end ?? end, end),
        input: prior?.input ?? (role === 'opencode' || role === 'user' ? item.content : undefined),
        output: role === 'subagent' && text(item.content) ? item.content : prior?.output });
    }
    const calls = projectedTools(data, owner, key, start);
    for (const call of calls) {
      tools.set(call.key, call);
      const target = ['task', 'subagent'].includes(call.name) && call.attributes['otel.status_code'] !== 'ERROR'
        ? targetSession(call.attributes['gen_ai.tool.call.result']) : undefined;
      if (target && target !== owner && target !== taskId && !parents.has(target)) parents.set(target, { owner, tool: call });
    }
    const model = text(data.modelID, data.model);
    const usage = usageAttributes(record(data.usage));
    const modelCall = data.trace_kind === 'llm' || (role === 'assistant' || role === 'subagent') &&
      (Boolean(model) || calls.length > 0 || Boolean(text(item.content)) || Object.keys(usage).length > 0);
    messages.set(key, {
      key, parent: owner === undefined ? undefined : childKey(owner), name: text(item.type, role) ?? 'interaction',
      start, end, attributes: {
        role, content: item.content, interaction: item.data,
        ...(modelCall ? { 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': model,
          'gen_ai.provider.name': text(data.providerID), output: text(item.content), ...usage } : {}),
      },
    });
  }
  const validParents = new Map<string, boolean>();
  const childSpans: OpenCodeSnapshotSpan[] = [];
  for (const [id, child] of children) {
    const reportedParent = parents.get(id);
    const seen = new Set<string>();
    let node: string | undefined = id;
    while (node && !seen.has(node) && !validParents.has(node)) {
      seen.add(node);
      node = parents.get(node)?.owner;
    }
    const valid = node === undefined || validParents.get(node) === true;
    for (const visited of seen) validParents.set(visited, valid);
    childSpans.push({
      key: childKey(id), parent: valid ? reportedParent?.tool.key : undefined,
      name: child.name ?? id, start: child.start, end: child.end,
      attributes: { 'gen_ai.operation.name': 'invoke_agent', 'agent.framework': 'opencode',
        'agent.name': child.name, subagentName: child.name, subagentSessionId: id, 'task.id': id,
        input: child.input, output: child.output },
    });
  }
  return [...messages.values(), ...tools.values(), ...childSpans];
}
