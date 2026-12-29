import type { ObservedExecution, ObservationExecutionProjection } from '../interfaces/observation-browser-service';
import { belongsToJiuwenAgent, isAgentOperation, isJiuwenInternalAgentSpan, isJiuwenSkillLoader, type ObservationSpan, type ObservationTraceDetail, type ObservationValue, type TraceStatus } from '../interfaces/trace-service';
import { benchmarkModelPrompt } from '../adapters/harbor-benchmark-otlp';
import { provisionalJiuwenChild } from '../adapters/jiuwen-otlp';
import { frameworkCompletion } from './stored-framework-intake';

export function traceRunStatus(root: ObservationSpan | undefined, completedTeam?: ObservationSpan): TraceStatus {
  if (!root) return 'running';
  const { attributes } = root;
  const execution = attributes.executionStatus ?? attributes.execution_status;
  if (execution === 'in_progress') return 'running';
  if (execution === 'completed') return 'success';
  if (execution === 'failed' || execution === 'interrupted') return execution;
  const reported = attributes.traceStatus ?? attributes.trace_status;
  if (reported === 'running' || reported === 'timed_out' || reported === 'success' || reported === 'failed' || reported === 'interrupted') return reported;
  if (attributes['otel.status_code'] === 'ERROR') return 'failed';
  if (completedTeam) return completedTeam.attributes['otel.status_code'] === 'ERROR' ? 'failed' : 'success';
  if (root.parentSpanId && root.attributes['agent_insight.jiuwen_team_completed']) return 'running';
  return root.endTimeUnixNano !== undefined || typeof attributes.executionId === 'string' ? 'success' : 'running';
}

export function text(...items: unknown[]): string | undefined {
  return items.find((item): item is string => typeof item === 'string' && Boolean(item.trim()));
}

function measure(...items: unknown[]): number | undefined {
  return items.flatMap(item => {
    const value = typeof item === 'number' ? item : typeof item === 'string' && /^\d+(?:\.\d+)?$/.test(item) ? Number(item) : NaN;
    return Number.isFinite(value) && value >= 0 ? [value] : [];
  })[0];
}

function timestamp(nanos: string) {
  return new Date(Number(BigInt(nanos) / 1_000_000n)).toISOString();
}
function duration(span: ObservationSpan) {
  return span.endTimeUnixNano === undefined ? undefined : Number(BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano)) / 1_000_000;
}
function total(values: (number | undefined)[]) {
  const known = values.filter((value): value is number => value !== undefined);
  return known.length ? known.reduce((count, value) => count + value, 0) : undefined;
}
function strings(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item.trim()) : [];
}
function operation(span: ObservationSpan) {
  return span.attributes['gen_ai.operation.name'];
}
function modelName(span: ObservationSpan) {
  return text(span.attributes['gen_ai.response.model'], span.attributes['gen_ai.request.model'], span.attributes.model);
}
function isModel(span: ObservationSpan) {
  return span.attributes.kind === 'llm' || operation(span) === 'chat' || operation(span) === 'generate_content' ||
    operation(span) === 'text_completion' || operation(span) === 'embeddings';
}
function isTool(span: ObservationSpan) {
  return span.attributes.kind === 'tool' || (operation(span) === 'execute_tool' && !isJiuwenSkillLoader(span));
}
function isAgent(span: ObservationSpan) {
  if (isJiuwenInternalAgentSpan(span)) return false;
  return typeof span.attributes.executionId === 'string' || span.attributes.kind === 'agent' ||
    isAgentOperation(span);
}
function agentName(span: ObservationSpan) {
  return text(span.attributes.subagentName, span.attributes.agentName, span.attributes['agent.name'], span.attributes['gen_ai.agent.name'], span.attributes['service.name']);
}

function firstValue(...values: (ObservationValue | undefined)[]) {
  return values.find(value => value != null && (typeof value !== 'string' || value.trim()));
}

function agentValues(root: ObservationSpan, own: readonly ObservationSpan[]) {
  const attrs = root.attributes;
  const messages = own.filter(span => span.attributes.role === 'assistant' || span.attributes.role === 'user' || isModel(span))
    .sort((a, b) => Number(BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano)) || a.spanId.localeCompare(b.spanId));
  const replies = messages.filter(span => span.attributes.role !== 'user');
  const input = firstValue(attrs.query, attrs.input, attrs['input.value']) ??
    messages.map(({ attributes: a }) => firstValue(a.role === 'user' ? a.content : undefined, a.input, a['input.value'])).find(value => value != null);
  const output = firstValue(attrs.finalResult, attrs.output, attrs['output.value']) ??
    replies.map(({ attributes: a }) => firstValue(a.output, a['output.value'], a.content)).reverse().find(value => value != null);
  return { input, output };
}

function harborOpenCodeInput(root: ObservationSpan, framework: string | undefined, spans: readonly ObservationSpan[]) {
  const a = root.attributes;
  if (a['service.name'] !== 'harbor' || !text(a['atif.schema_version']) ||
      (framework !== 'opencode' && text(a['gen_ai.agent.name'], a['agent.name'], a['witty.agent.name']) !== 'opencode')) return;
  const input = text(a['input.value']);
  if (input) return input;
  const models = spans.filter(span => span !== root && !isAgent(span) &&
    (isModel(span) || text(span.attributes['openinference.span.kind'])?.toUpperCase() === 'LLM'));
  models.sort((a, b) => Number(BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano)) || a.spanId.localeCompare(b.spanId));
  for (const { attributes } of models) {
    const prompt = benchmarkModelPrompt(attributes, 'opencode');
    if (prompt) return prompt;
  }
  return 'OTel Session';
}

export function indexedExecutions(trace: ObservationTraceDetail): ObservedExecution[] {
  const byId = new Map(trace.spans.map(span => [span.spanId, span]));
  const root = byId.get(trace.rootSpanId ?? '') ?? trace.spans.find(span => !span.parentSpanId) ?? trace.spans[0];
  if (!root) return [];
  const agents = trace.spans.filter(span => span !== root && isAgent(span));
  const members = new Set([root.spanId, ...agents.map(span => span.spanId)]);
  const groups = new Map<string, ObservationSpan[]>();
  const owners = new Map<string, string | undefined>();
  for (const span of trace.spans) {
    const path = new Set<string>();
    let parent: string | undefined = span.spanId;
    while (parent && !members.has(parent) && !owners.has(parent) && !path.has(parent)) {
      path.add(parent);
      parent = byId.get(parent)?.parentSpanId;
    }
    const resolved = parent && members.has(parent) ? parent : parent && owners.get(parent);
    for (const id of path) owners.set(id, resolved);
    const owner = resolved || root.spanId;
    if (isJiuwenSkillLoader(span) && !belongsToJiuwenAgent(span, byId.get(owner)!, !agents.length, !!resolved)) continue;
    const group = groups.get(owner) ?? [];
    group.push(span);
    groups.set(owner, group);
  }
  const primary = provisionalJiuwenChild(root) ? text(root.attributes['service.name']) : agentName(root);
  const names = [...new Set([...(primary ? [primary] : []), ...agents.flatMap(span => agentName(span) ?? [])])];
  const ended = frameworkCompletion(trace.spans, root);
  const reportedOutput = trace.spans.filter(item => typeof item.attributes['agent_insight.framework.output'] === 'string')
    .reduce<ObservationSpan | undefined>((last, item) => !last || BigInt(item.startTimeUnixNano) > BigInt(last.startTimeUnixNano) ? item : last, undefined);
  const make = (span: ObservationSpan, children: readonly ObservationSpan[], isSubagent: boolean): ObservedExecution => {
    const a = span.attributes;
    const pendingLoad = span.parentSpanId && !byId.has(span.parentSpanId) && isJiuwenSkillLoader(span);
    const framework = text(a.framework, a['agent_insight.framework'], a['agent.framework'], root.attributes.framework);
    const selected = isSubagent ? agentValues(span, children) : undefined;
    const modelCandidates = children.filter(isModel);
    const modelCalls = modelCandidates.filter(call => call.attributes['agent_insight.model.aggregate'] !== true);
    const modelSpans = modelCalls.length ? modelCalls : modelCandidates;
    const toolSpans = children.filter(isTool);
    const reportedTools = measure(a.toolCallCount);
    const reportedErrors = measure(a.toolCallErrorCount);
    // A partial total may include Skill loads that are excluded from ordinary tool spans.
    const deriveToolCounts = (reportedTools === undefined) !== (reportedErrors === undefined) && children.some(isJiuwenSkillLoader);
    const models = modelSpans.flatMap(call => {
      const name = modelName(call);
      return name ? [{ name, durationMs: duration(call),
        inputTokens: measure(call.attributes['gen_ai.usage.input_tokens'], call.attributes.inputTokens),
        outputTokens: measure(call.attributes['gen_ai.usage.output_tokens'], call.attributes.outputTokens),
        cost: measure(call.attributes.cost, call.attributes['gen_ai.usage.cost']) }] : [];
    });
    const tools = toolSpans.flatMap(call => {
      const name = text(call.attributes['gen_ai.tool.name'], call.attributes.toolName, call.name);
      return name ? [{ name, durationMs: duration(call), failed: call.attributes['otel.status_code'] === 'ERROR' || call.attributes.status === 'error' }] : [];
    });
    const inputTokens = measure(a.inputTokens, a['gen_ai.usage.input_tokens']) ?? total(modelSpans.map(call => measure(call.attributes['gen_ai.usage.input_tokens'])));
    const outputTokens = measure(a.outputTokens, a['gen_ai.usage.output_tokens']) ?? total(modelSpans.map(call => measure(call.attributes['gen_ai.usage.output_tokens'])));
    const traceStatus = isSubagent ? traceRunStatus(span) : trace.status;
    const relatedAgents = isSubagent ? names.filter(name => name === agentName(span)) : names;
    return {
      executionId: isSubagent ? trace.traceId + ':' + span.spanId : trace.traceId,
      traceId: trace.traceId,
      spanId: isSubagent ? span.spanId : undefined,
      traceRevision: trace.revision,
      taskId: text(a.taskId, a.task_id, a['task.id'], a['gen_ai.conversation.id']),
      timestamp: isSubagent ? timestamp(span.startTimeUnixNano) : trace.timestamp,
      status: 'unscored',
      skillScore: measure(a['agent_insight.skill.score'], a.skill_score, a.skillScore),
      traceStatus,
      spanCount: children.length,
      framework, platform: text(a.platform, framework),
      agentName: isSubagent ? agentName(span) : primary,
      name: span.name,
      input: text(a.query, a.input, selected?.input) ?? (!isSubagent ? harborOpenCodeInput(span, framework, children) : undefined) ?? text(span.name),
      output: text(a.finalResult, a.output, selected?.output, !isSubagent ? reportedOutput?.attributes['agent_insight.framework.output'] : undefined),
      sourceKind: text(a.sourceKind, a['agent_insight.source'], trace.sourceKind),
      traceHost: text(a['host.name'], a['hostname'], a['hostName'], a['hostIp'], a['host.ip'], a['device.id'], a['deviceId']),
      traceUser: text(a.traceUser, a.user, a['enduser.id']),
      ownership: a.ownership === 'system' || a.agentOwnership === 'system' ? 'system' : 'user',
      isSubagent,
      anomaly: a.anomalyStatus === 'detected' || a.anomaly === 'abnormal' ? 'abnormal' : a.anomalyStatus === 'detecting' ? 'detecting' : 'normal',
      label: text(a.label),
      model: text(modelName(span), models.every(call => call.name === models[0].name) ? models[0]?.name : undefined),
      latencyMs: !isSubagent && trace.latencyMs !== undefined ? trace.latencyMs ?? undefined :
        duration(span) ?? measure(a.latency) ??
          (!isSubagent && ended ? Number(BigInt(ended.startTimeUnixNano) - BigInt(span.startTimeUnixNano)) / 1_000_000 : undefined),
      modelTimeMs: total(modelSpans.map(duration)),
      toolTimeMs: total(toolSpans.map(duration)),
      tokens: measure(a.tokens, a['gen_ai.usage.total_tokens']) ?? total([inputTokens, outputTokens]),
      inputTokens, outputTokens,
      cost: measure(a.cost, a['gen_ai.usage.cost']) ?? total(modelSpans.map(call => measure(call.attributes.cost, call.attributes['gen_ai.usage.cost']))),
      toolCallCount: deriveToolCounts || reportedTools === undefined ? toolSpans.length : reportedTools,
      toolCallErrorCount: deriveToolCounts || reportedErrors === undefined ? tools.filter(item => item.failed).length : reportedErrors,
      llmCalls: measure(a.llmCallCount) ?? modelSpans.length,
      skills: pendingLoad ? [] : [...new Set([...strings(a.skills), ...[a['skill.name']].flatMap(item => text(item) ?? []),
        ...(groups.get(span.spanId) ?? []).flatMap(item => isJiuwenSkillLoader(item) ? text(item.attributes['skill.name']) ?? [] : [])])],
      agents: relatedAgents,
      subagentName: text(a.subagentName), subagentType: text(a.subagentType),
      modelCalls: models, toolCalls: tools,
      faultType: text(a.faultType),
      faultSeverity: text(a.faultSeverity),
      faultRecovered: typeof a.faultRecovered === 'boolean' ? a.faultRecovered : undefined,
    };
  };
  return [make(root, trace.spans, false), ...agents.map(span => make(span, groups.get(span.spanId) ?? [span], true))];
}

export function indexedExecutionTrace(trace: ObservationTraceDetail, spanId: string): ObservationTraceDetail | undefined {
  const root = trace.spans.find(span => span.spanId === spanId);
  const primary = trace.spans.find(span => span.spanId === trace.rootSpanId) ??
    trace.spans.find(span => !span.parentSpanId) ?? trace.spans[0];
  if (!root || root === primary || !isAgent(root)) return undefined;
  const children = new Map<string, ObservationSpan[]>();
  for (const span of trace.spans) {
    if (!span.parentSpanId) continue;
    const group = children.get(span.parentSpanId) ?? [];
    group.push(span);
    children.set(span.parentSpanId, group);
  }
  const visited = new Set<string>();
  const own: ObservationSpan[] = [];
  const pending = [{ span: root, delegated: false }];
  while (pending.length) {
    const { span, delegated } = pending.pop()!;
    if (visited.has(span.spanId)) continue;
    visited.add(span.spanId);
    if (!delegated) own.push(span);
    for (const child of children.get(span.spanId) ?? []) {
      pending.push({ span: child, delegated: delegated || isAgent(child) });
    }
  }
  const { input, output } = agentValues(root, own);
  const { parentSpanId: _parent, ...detached } = root;
  const attrs = root.attributes;
  const selected = { ...detached, attributes: { ...attrs,
    ...(input != null && firstValue(attrs.query, attrs.input, attrs['input.value']) == null && { input }),
    ...(output != null && firstValue(attrs.finalResult, attrs.output, attrs['output.value']) == null && { output }) } };
  const scoped = [selected, ...trace.spans.filter(span => span !== root && visited.has(span.spanId))];
  const start = timestamp(root.startTimeUnixNano);
  const summary = { id: trace.traceId, traceId: trace.traceId, revision: trace.revision, rootSpanId: spanId,
    timestamp: start, startedAt: start, name: root.name, agentName: agentName(root), status: traceRunStatus(root),
    latencyMs: duration(root), spanCount: scoped.length };
  return { ...summary, trace: summary, spans: scoped, indexing: trace.indexing, sourceKind: trace.sourceKind,
    interactions: { items: scoped.map(span => ({ id: span.spanId, name: span.name })) } };
}

export function splitIndexedExecution(id: string): { traceId: string; spanId?: string } | undefined {
  const [traceId, spanId, ...rest] = id.split(':');
  if (rest.length || !/^[0-9a-f]{32}$/.test(traceId) || (spanId !== undefined && !/^[0-9a-f]{16}$/.test(spanId))) return undefined;
  return { traceId, spanId };
}

export const executionProjection: ObservationExecutionProjection = {
  identify: splitIndexedExecution,
  summarize: indexedExecutions,
};
