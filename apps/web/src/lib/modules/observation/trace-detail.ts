import type { ObservationSpan, TraceDetail } from '../../api/modules/observation/observation';
import { evaluationPublicText } from '../../shared/evaluation-public-text';

export const traceKinds = ['agent', 'task', 'model', 'tool', 'skill', 'message', 'ras', 'span'] as const;
export type TraceKind = typeof traceKinds[number];

function toolArguments(fields: ObservationSpan['attributes'], jiuwen = false) {
  const value = fields['gen_ai.tool.call.arguments'] ?? (jiuwen ? fields['gen_ai.tool.input'] : undefined) ?? fields.input;
  if (typeof value === 'string' && (value.length > 2_000_000 || (!jiuwen && !value.trimStart().startsWith('{')))) return {};
  try {
    let parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
    if (jiuwen && Array.isArray(parsed)) parsed = Array.isArray(parsed[0]) ? parsed[0][0] : parsed[0];
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function jiuwenSkillLabel(span: ObservationSpan) {
  const fields = span.attributes;
  if (fields['gen_ai.tool.name'] !== 'skill_tool') return;
  const args = toolArguments(fields, true);
  const name = spanText(fields['skill.name'], fields.skillName, args.skill_name, args.skillName, args.skill, args.name);
  return name ? `skill_tool (${name})` : 'skill_tool';
}

export function traceSpanIsUserMessage(span: ObservationSpan) {
  return span.attributes.role === 'user' || span.attributes.trace_kind === 'user';
}

const jiuwenSubjectId = 'openjiuwen.execution.subject.id';
const jiuwenSubjectKind = 'openjiuwen.execution.subject.kind';

export function traceTaskIteration(span: ObservationSpan) {
  const fields = span.attributes;
  if (!span.parentSpanId || fields['openjiuwen.trace.root'] === true || !spanText(fields[jiuwenSubjectId])) return;
  const iteration = spanNumber(fields['deepagent.task.iteration']);
  return Number.isSafeInteger(iteration) ? iteration : undefined;
}

export function traceSpanKind(span: ObservationSpan): TraceKind {
  const fields = span.attributes;
  const operation = fields['gen_ai.operation.name'];
  if (fields.kind === 'ras' && span.spanId.startsWith('ras:')) return 'ras';
  if (traceTaskIteration(span) !== undefined) return 'span';
  if (fields.kind === 'agent' || typeof fields.executionId === 'string' || operation === 'invoke_agent' || operation === 'create_agent' || operation === 'execute_agent') {
    const nestedMain = span.parentSpanId && fields[jiuwenSubjectKind] === 'main_agent' && fields['openjiuwen.trace.root'] !== true;
    return nestedMain ? 'span' : 'agent';
  }
  if (fields.kind === 'task' || operation === 'delegate_task') return 'task';
  if (fields.kind === 'skill' || typeof fields['skill.name'] === 'string' || operation === 'execute_skill') return 'skill';
  if (fields.kind === 'tool' || operation === 'execute_tool') {
    const framework = spanText(fields['agent.framework'], fields['agent.insight.framework'], fields['agent_insight.framework']);
    if (fields['gen_ai.tool.name'] === 'subagent_spawn' && spanText(fields[jiuwenSubjectId])) return 'task';
    if (framework === 'opencode') {
      const tool = spanText(fields['gen_ai.tool.name'], fields.toolName)?.toLowerCase();
      if (tool === 'task') return 'task';
      if (tool === 'skill' || tool === 'load_skill') return 'skill';
    }
    return 'tool';
  }
  if (fields.kind === 'llm' || fields.kind === 'model' || operation === 'chat' || operation === 'generate_content' || operation === 'text_completion') return 'model';
  return traceSpanIsUserMessage(span) || fields.kind === 'message' || fields.trace_kind === 'message' || spanText(fields.role)
    ? 'message' : 'span';
}

export function spanText(...items: unknown[]): string | undefined {
  return items.find((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

export function traceSpanName(span: ObservationSpan) {
  const fields = span.attributes;
  const kind = traceSpanKind(span);
  if (kind === 'span' && !span.parentSpanId && fields['agent_insight.framework'] === 'jiuwen' &&
      fields['openjiuwen.agent.mode'] === 'team') {
    const leader = spanText(fields['agent.name'], fields['gen_ai.agent.name']);
    if (leader) return evaluationPublicText(leader);
  }
  if (kind === 'agent') {
    const role = fields[jiuwenSubjectKind];
    const displayName = role === 'subagent' || role === 'team_member' ? fields['openjiuwen.execution.subject.display_name'] : undefined;
    const name = spanText(displayName, fields['agent.name'], fields['gen_ai.agent.name'], fields.agentName, span.name);
    return name && evaluationPublicText(name);
  }
  if (kind === 'model' && fields['service.name'] === 'harbor') {
    return spanText(fields['gen_ai.request.model'], fields['gen_ai.response.model'], span.name);
  }
  if (kind === 'tool') return spanText(fields['gen_ai.tool.name'], fields.toolName, span.name);
  if (kind === 'skill') {
    const name = spanText(fields['skill.name'], fields.skillName);
    if (name) return name;
    const args = toolArguments(fields);
    return spanText(args.skill, args.name, args.skill_name, args.skillName, args.id, span.name);
  }
  if (kind === 'message' && traceSpanIsUserMessage(span)) {
    const payload = traceSpanPayload(span);
    const message = spanText(payload.content, payload.input);
    const firstLine = message?.split(/\r?\n/).map(line => line.trim()).find(Boolean);
    if (firstLine) return firstLine;
  }
  const name = spanText(span.name);
  return name && evaluationPublicText(name);
}

export function traceSpanFailed(span: ObservationSpan) {
  const fields = span.attributes;
  return [fields['otel.status_code'], fields.status, fields.traceStatus, fields.trace_status,
    fields.executionStatus, fields.execution_status, fields.toolStatus].some(value =>
    typeof value === 'string' && ['error', 'failed', 'interrupted', 'timed_out', 'status_code_error'].includes(value.toLowerCase()));
}

export function spanNumber(...values: unknown[]) {
  for (const value of values) {
    const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    if (Number.isFinite(number) && number >= 0) return number;
  }
}

export function traceSpanUsage(span: ObservationSpan) {
  const fields = span.attributes;
  const input = spanNumber(fields['gen_ai.usage.input_tokens'], fields.inputTokens, fields.input_tokens);
  const output = spanNumber(fields['gen_ai.usage.output_tokens'], fields.outputTokens, fields.output_tokens);
  const cacheRead = spanNumber(fields['gen_ai.usage.cache_read.input_tokens'], fields.cacheReadTokens);
  const cacheWrite = spanNumber(fields['gen_ai.usage.cache_creation.input_tokens'], fields.cacheWriteTokens);
  const reasoning = spanNumber(fields['gen_ai.usage.reasoning_tokens'], fields['llm.token_count.reasoning'], fields.reasoningTokens);
  const measured = spanNumber(fields['gen_ai.usage.total_tokens'], fields.totalTokens, fields.tokens);
  const total = measured || (input !== undefined || output !== undefined || reasoning !== undefined
    ? (input ?? 0) + (output ?? 0) + (reasoning ?? 0) : measured);
  return { input, output, cacheRead, cacheWrite, total };
}

export function traceUsage(spans: readonly ObservationSpan[], primary?: ObservationSpan) {
  const usage = spans.filter(span => traceSpanKind(span) === 'model').map(traceSpanUsage);
  const reported = primary && traceSpanUsage(primary);
  if (!usage.length && reported) return reported;
  const sum = (key: keyof ReturnType<typeof traceSpanUsage>) => {
    const values = usage.flatMap(row => row[key] === undefined ? [] : [row[key]]);
    return values.length ? values.reduce((total, value) => total + value, 0) : reported?.[key];
  };
  return { input: sum('input'), output: sum('output'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite'), total: sum('total') };
}

export function traceSpanPayload(span: ObservationSpan) {
  const fields = span.attributes;
  const embedded = fields.interaction;
  const interaction = embedded && typeof embedded === 'object' ? embedded as Record<string, unknown> : {};
  const langfuseAgent = isLangfuseSpan(span) && traceSpanKind(span) === 'agent';
  const harborTaskInput = !span.parentSpanId && fields['service.name'] === 'harbor' && fields['atif.schema_version']
    ? spanText(fields['input.value']) : undefined;
  return {
    input: (langfuseAgent ? fields.query : undefined) ?? fields.input ?? fields.query ?? fields['gen_ai.tool.call.arguments'] ?? interaction.input ??
      harborTaskInput ?? fields['gen_ai.input.messages'],
    output: (langfuseAgent ? fields.finalResult : undefined) ?? fields.output ?? fields.finalResult ?? fields['gen_ai.tool.call.result'] ?? interaction.output ?? fields['gen_ai.output.messages'],
    content: interaction.content ?? fields.content,
    calls: interaction.tool_calls ?? interaction.parts ?? fields.toolCalls,
    reasoning: interaction.reasoning ?? interaction.reasoning_content ?? fields.reasoning,
    prompt: fields['gen_ai.system_instructions'] ?? fields.systemPrompt ?? interaction.system,
    hooks: fields.hookContexts ?? fields.hookContext ?? interaction.hookContexts,
  };
}

export function spanPayloadText(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';
}

export function indexTraceSpans(spans: readonly ObservationSpan[], rootSpanId?: string) {
  const items = spans.map(span => ({
    span, kind: traceSpanKind(span),
    start: BigInt(span.startTimeUnixNano),
    end: span.endTimeUnixNano === undefined ? undefined : BigInt(span.endTimeUnixNano),
    tokens: traceSpanUsage(span).total,
  })).sort((a, b) => a.start === b.start ? a.span.spanId.localeCompare(b.span.spanId) : a.start < b.start ? -1 : 1);
  const byId = new Map(items.map(item => [item.span.spanId, item]));
  const first = items[0]?.start ?? 0n;
  const last = items.reduce((latest, item) => (item.end ?? item.start) > latest ? item.end ?? item.start : latest, first);
  const children = new Map<string | undefined, string[]>();
  for (const { span } of items) {
    const parentId = span.parentSpanId && byId.has(span.parentSpanId) ? span.parentSpanId : undefined;
    const siblings = children.get(parentId) ?? [];
    siblings.push(span.spanId);
    children.set(parentId, siblings);
  }
  const ordered: { id: string; depth: number; parentId?: string }[] = [];
  const stack: typeof ordered = [];
  const visited = new Set<string>();
  function walk(id: string) {
    stack.push({ id, depth: 0 });
    while (stack.length) {
      const row = stack.pop()!;
      if (visited.has(row.id)) continue;
      visited.add(row.id);
      ordered.push(row);
      const nested = children.get(row.id) ?? [];
      for (let index = nested.length - 1; index >= 0; index--) {
        stack.push({ id: nested[index], depth: row.depth + 1, parentId: row.id });
      }
    }
  }
  const primary = rootSpanId && byId.has(rootSpanId) ? rootSpanId : children.get(undefined)?.[0];
  if (primary) walk(primary);
  for (const id of children.get(undefined) ?? []) walk(id);
  for (const id of byId.keys()) if (!visited.has(id)) walk(id);
  const rowById = new Map(ordered.map(row => [row.id, row]));
  const descendants = new Map<string, { start: bigint; end: bigint }>();
  const agentTimelineRanges = new Map<string, { start: bigint; end: bigint }>();
  for (let position = ordered.length - 1; position >= 0; position--) {
    const { id, parentId } = ordered[position];
    const item = byId.get(id)!;
    const descendantsRange = descendants.get(id);
    const ownEnd = item.end ?? item.start;
    const start = descendantsRange && descendantsRange.start < item.start ? descendantsRange.start : item.start;
    const end = descendantsRange && descendantsRange.end > ownEnd ? descendantsRange.end : ownEnd;
    descendants.delete(id);
    if (item.kind === 'agent' && (start !== item.start || end !== ownEnd)) agentTimelineRanges.set(id, { start, end });
    if (parentId) {
      const siblings = descendants.get(parentId);
      descendants.set(parentId, {
        start: siblings && siblings.start < start ? siblings.start : start,
        end: siblings && siblings.end > end ? siblings.end : end,
      });
    }
  }
  return { items, byId, ordered, rowById, children, agentTimelineRanges, first, duration: last - first, rootId: primary ?? ordered[0]?.id };
}

function jiuwenWrapper(span: ObservationSpan, root: ObservationSpan) {
  const fields = span.attributes;
  if (traceSpanFailed(span) || fields['gen_ai.tool.name'] || fields['gen_ai.tool.call.id']) return false;
  if (traceTaskIteration(span) !== undefined || fields.kind === 'chain' || fields.trace_kind === 'chain' ||
    /^fastapi\./i.test(span.name) || spanText(fields['asgi.event.type'])?.startsWith('http.')) return true;
  return span.parentSpanId === root.spanId && BigInt(span.startTimeUnixNano) <= BigInt(root.startTimeUnixNano) &&
    (/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE) +(?:\/|https?:\/\/)/i.test(span.name) ||
      !!fields['http.request.method'] || !!fields['http.method']);
}

const jiuwenFrameworks = new Set(['jiuwen', 'jiuwenswarm', 'jiuwenswarm-agent', 'openjiuwen']);

function declaredFramework(fields: ObservationSpan['attributes']) {
  return spanText(fields['agent_insight.framework'], fields['agent.framework'], fields['agent.insight.framework'],
    fields.framework, fields['gen_ai.framework'])?.trim().toLowerCase();
}

export function jiuwenTraceViews(index: ReturnType<typeof indexTraceSpans>, page?: Pick<TraceDetail, 'nextSpanCursor' | 'indexing'>) {
  // A child Agent may first appear on a later page of the same revision.
  if (page?.nextSpanCursor || page?.indexing) return;
  const root = index.byId.get(index.rootId ?? '');
  if (root?.kind !== 'agent' || root.span.parentSpanId) return;
  const fields = root.span.attributes;
  const framework = declaredFramework(fields) ?? spanText(fields['service.name'])?.trim().toLowerCase();
  if (!framework || !jiuwenFrameworks.has(framework) || fields['agent_insight.source'] !== 'otlp' ||
    fields[jiuwenSubjectKind] !== 'main_agent' || fields['openjiuwen.trace.root'] !== true ||
    fields['openjiuwen.trajectory.record.kind'] !== 'turn' || fields['openjiuwen.agent.mode'] === 'team' ||
    fields['agent_insight.session_root'] || fields['agent_insight.session_turn'] || fields['agent_insight.turn_count'] ||
    fields['agent_insight.active_duration_ms'] != null ||
    spanText(fields['openjiuwen.execution.subject.session_id'], fields['gen_ai.conversation.id'])?.startsWith('process_cli_')) return;

  const spans = [root.span];
  for (const item of index.items) {
    if (item === root) continue;
    const { span, kind } = item;
    const a = span.attributes;
    const role = a[jiuwenSubjectKind];
    const childFramework = declaredFramework(a);
    if (kind === 'agent' || kind === 'task' || (role && role !== 'main_agent') || span.traceId !== root.span.traceId ||
      (childFramework && !jiuwenFrameworks.has(childFramework)) ||
      !index.rowById.get(span.spanId)?.parentId || (a[jiuwenSubjectId] && fields[jiuwenSubjectId] &&
        a[jiuwenSubjectId] !== fields[jiuwenSubjectId])) return;
    if (kind === 'span' && jiuwenWrapper(span, root.span)) continue;
    spans.push(span.parentSpanId === root.span.spanId ? span : { ...span, parentSpanId: root.span.spanId });
  }
  const business = indexTraceSpans(spans, root.span.spanId);
  // A completed turn has its own clock even when the read projection puts the HTTP envelope below it.
  if (root.end === undefined) return { business, full: index };
  business.agentTimelineRanges.delete(root.span.spanId);
  const full = { ...index, agentTimelineRanges: new Map(index.agentTimelineRanges) };
  full.agentTimelineRanges.delete(root.span.spanId);
  return { business, full, durationMs: traceDurationMs(root) };
}

export function traceTimelineRange(index: ReturnType<typeof indexTraceSpans>, row: ReturnType<typeof indexTraceSpans>['items'][number]) {
  return index.agentTimelineRanges.get(row.span.spanId) ?? row;
}

export function traceTimelinePercent(offset: bigint, duration: bigint) {
  return duration > 0n ? Number(offset) / Number(duration) * 100 : 0;
}

export function traceDurationMs({ start, end }: { start: bigint; end?: bigint }) {
  return end === undefined ? undefined : Number(end - start) / 1_000_000;
}

export function traceDisplayDurationMs(index: ReturnType<typeof indexTraceSpans>,
  row: ReturnType<typeof indexTraceSpans>['items'][number], rootLatencyMs?: number | null) {
  return row.kind === 'agent' && row.span.spanId === index.rootId && rootLatencyMs !== undefined
    ? rootLatencyMs ?? undefined
    : traceDurationMs(traceTimelineRange(index, row));
}

export function traceDescendants(data: ReturnType<typeof indexTraceSpans>, id: string) {
  const index = data.ordered.findIndex(row => row.id === id);
  if (index < 0) return [];
  const root = data.ordered[index];
  let end = index + 1;
  while (end < data.ordered.length && data.ordered[end].depth > root.depth) end++;
  return data.ordered.slice(index + 1, end).map(row => data.byId.get(row.id)!);
}

export function traceChildAgent(index: ReturnType<typeof indexTraceSpans>, spanId: string) {
  const row = index.byId.get(spanId);
  if (row?.kind !== 'agent' || spanId === index.rootId) return;
  const fields = row.span.attributes;
  const subject = spanText(fields[jiuwenSubjectId]);
  if (!subject) return row.span;
  const role = fields[jiuwenSubjectKind];
  if (role !== 'subagent' && role !== 'team_member') return;
  const declaredParent = spanText(fields['openjiuwen.execution.subject.parent_id']);
  for (let parent = index.rowById.get(spanId)?.parentId; parent; parent = index.rowById.get(parent)?.parentId) {
    const ancestor = index.byId.get(parent)?.span;
    const caller = spanText(ancestor?.attributes[jiuwenSubjectId]);
    if (caller && caller !== subject && (!declaredParent || declaredParent === caller)) return row.span;
  }
}

export function traceOwningAgent(data: ReturnType<typeof indexTraceSpans>, spanId?: string) {
  for (let id = spanId; id; id = data.rowById.get(id)?.parentId) {
    if (data.byId.get(id)?.kind === 'agent') return id;
  }
  return data.rootId;
}

export function isLangfuseSpan(span: ObservationSpan) {
  return typeof span.attributes['langfuse.observation.type'] === 'string' ||
    span.attributes['langfuse.internal.is_app_root'] === true || span.attributes['langfuse.internal.is_app_root'] === 'true';
}

const langfuseWrappers = new Set(['langgraph', 'model', 'tools', 'agent', 'prompt', 'runnablesequence',
  'call_model', 'should_continue', 'retrievalsession.as_tools']);

function hasContent(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return Boolean(value.trim());
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

export function projectLangfuseDisplayTree(index: ReturnType<typeof indexTraceSpans>, focusedSpanId?: string) {
  const hidden = new Set(index.items.filter(({ span, kind }) => {
    if (span.spanId === index.rootId || span.spanId === focusedSpanId || kind !== 'span' ||
        !isLangfuseSpan(span) || !langfuseWrappers.has(span.name.trim().toLowerCase()) || traceSpanFailed(span)) return false;
    const { input, output } = traceSpanPayload(span);
    return Boolean(index.children.get(span.spanId)?.length) || !hasContent(input) && !hasContent(output);
  }).map(({ span }) => span.spanId));
  if (!hidden.size) return index;
  const spans = index.items.flatMap(({ span }) => {
    if (hidden.has(span.spanId)) return [];
    let parent = span.parentSpanId;
    const seen = new Set<string>();
    while (parent && hidden.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      parent = index.byId.get(parent)?.span.parentSpanId;
    }
    return [parent === span.parentSpanId ? span : { ...span, parentSpanId: parent }];
  });
  return { ...indexTraceSpans(spans, index.rootId), first: index.first, duration: index.duration };
}

export function traceAgentStatistics(data: ReturnType<typeof indexTraceSpans>, spanId: string) {
  const child = traceChildAgent(data, spanId);
  const ownOnly = !!child && isLangfuseSpan(child);
  const descendants = traceDescendants(data, spanId);
  return { ownOnly, rows: ownOnly ? descendants.filter(row => traceOwningAgent(data, row.span.spanId) === spanId) : descendants };
}

export function defaultTraceBranches(index: ReturnType<typeof indexTraceSpans>) {
  const expanded = new Set<string>();
  const agentDepth = new Map<string, number>();
  for (const row of index.ordered) {
    const parentDepth = row.parentId ? agentDepth.get(row.parentId) ?? 0 : 0;
    const isAgent = index.byId.get(row.id)?.kind === 'agent';
    agentDepth.set(row.id, parentDepth + Number(isAgent));
    if (index.children.get(row.id)?.length && (isAgent || parentDepth <= 2)) expanded.add(row.id);
  }
  return expanded;
}
