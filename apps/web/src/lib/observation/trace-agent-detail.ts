import { indexTraceSpans, spanNumber, spanText, traceSpanName, traceSpanPayload } from './trace-detail';

type SpanIndex = ReturnType<typeof indexTraceSpans>;
type SpanRow = SpanIndex['items'][number];

export interface TraceAgentContext {
  text: string;
  length?: number;
  sha256?: string;
  modelID?: string;
  hookName?: string;
  hookEvent?: string;
}

export interface ObservedSkill {
  name: string;
  version?: string;
}

function unpack(value: unknown): unknown {
  if (typeof value !== 'string' || value.length > 2_000_000 || !/^[{[]/.test(value.trimStart())) return value;
  try { return JSON.parse(value); } catch { return value; }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function contextText(value: unknown): string | undefined {
  if (typeof value === 'string') return spanText(value);
  if (Array.isArray(value)) return spanText(value.map(contextText).filter(Boolean).join('\n'));
  if (!value || typeof value !== 'object') return;
  const fields = record(value);
  return spanText(fields.text, fields.additionalContext, fields.input, fields.output) ?? contextText(fields.parts ?? fields.content);
}

function contextEntries(value: unknown, mergeParts = false): TraceAgentContext[] {
  const parsed = unpack(value);
  const entries = Array.isArray(parsed) && !mergeParts ? parsed : [parsed];
  return entries.flatMap(entry => {
    const text = contextText(entry);
    if (!text) return [];
    const fields = record(entry);
    return [{
      text,
      length: spanNumber(fields.length, fields.system_prompt_length, fields.hook_context_length),
      sha256: spanText(fields.sha256, fields.system_prompt_sha256),
      modelID: spanText(fields.modelID, fields.modelId, fields.system_prompt_modelID),
      hookName: spanText(fields.hookName, fields.hook_name),
      hookEvent: spanText(fields.hookEvent, fields.hook_event),
    }];
  });
}

export function traceAgentContextKind(row: SpanRow) {
  const fields = row.span.attributes;
  const kinds = [fields['gen_ai.operation.name'], fields.kind, row.span.name];
  if (fields.role === 'system' || kinds.includes('system.prompt') || kinds.includes('system_prompt')) return 'prompt';
  if (fields.role === 'hook_context' || kinds.includes('hook.context') || kinds.includes('hook_context')) return 'hook';
}

function contextFor(rows: SpanRow[]) {
  const prompts = new Map<string, TraceAgentContext>();
  const hooks = new Map<string, TraceAgentContext>();
  const skills = new Map<string, ObservedSkill>();
  const add = (store: Map<string, TraceAgentContext>, entries: TraceAgentContext[]) => {
    for (const entry of entries) {
      const key = JSON.stringify([entry.text, entry.hookName, entry.hookEvent]);
      const saved = store.get(key);
      store.set(key, {
        ...entry, length: saved?.length ?? entry.length, sha256: saved?.sha256 ?? entry.sha256,
        modelID: saved?.modelID ?? entry.modelID,
      });
    }
  };
  for (const row of rows) {
    const { span, kind } = row;
    const fields = span.attributes;
    const payload = traceSpanPayload(span);
    const context = traceAgentContextKind(row);
    add(prompts, contextEntries(fields.systemPrompts));
    add(prompts, contextEntries(payload.prompt, true));
    add(hooks, contextEntries(payload.hooks));
    if (context) {
      const metadata = record(unpack(fields.interaction));
      const value = { ...fields, ...metadata, content: payload.content ?? payload.output ?? payload.input };
      add(context === 'prompt' ? prompts : hooks, contextEntries(value));
    }
    const messages = unpack(fields['gen_ai.input.messages']);
    if (Array.isArray(messages)) {
      for (const message of messages) {
        if (record(message).role === 'system') add(prompts, contextEntries(message));
      }
    }
    if (kind === 'skill') {
      const name = traceSpanName(span);
      const version = fields['skill.version'] ?? fields.skillVersion ?? fields.version;
      if (name) {
        const label = typeof version === 'number' ? String(version) : spanText(version);
        skills.set(JSON.stringify([name, label]), { name, version: label });
      }
    }
  }
  return { prompts: [...prompts.values()], hooks: [...hooks.values()], skills: [...skills.values()] };
}

export function traceAgentProfile(index: SpanIndex, agentId: string) {
  let parentId = index.rowById.get(agentId)?.parentId;
  let parent: SpanRow | undefined;
  let depth = 0;
  while (parentId) {
    const row = index.byId.get(parentId);
    if (row?.kind === 'agent') {
      parent ??= row;
      depth++;
    }
    parentId = index.rowById.get(parentId)?.parentId;
  }

  const root = index.byId.get(agentId);
  const events: SpanRow[] = [];
  const children: SpanRow[] = [];
  const childrenByEvent = new Map<string, SpanRow[]>();
  const stack = [...(index.children.get(agentId) ?? [])];
  const visited = new Set([agentId]);
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const row = index.byId.get(id)!;
    if (row.kind === 'agent') {
      children.push(row);
      const eventId = index.rowById.get(id)?.parentId;
      if (eventId && eventId !== agentId) {
        const group = childrenByEvent.get(eventId) ?? [];
        group.push(row);
        childrenByEvent.set(eventId, group);
      }
    } else {
      events.push(row);
      stack.push(...(index.children.get(id) ?? []));
    }
  }
  const chronological = (a: SpanRow, b: SpanRow) => a.start === b.start
    ? a.span.spanId.localeCompare(b.span.spanId) : a.start < b.start ? -1 : 1;
  events.sort(chronological);
  children.sort(chronological);
  const details = contextFor(root ? [root, ...events] : events);
  return { parent, depth, children, childrenByEvent, events: events.filter(row => !traceAgentContextKind(row)), ...details };
}

export interface TraceAgentTimelineNode {
  row: SpanRow;
  children: TraceAgentTimelineNode[];
}

export function traceAgentTimelineTree(rows: readonly SpanRow[], index: SpanIndex) {
  const nodes = new Map(rows.map(row => [row.span.spanId, { row, children: [] } as TraceAgentTimelineNode]));
  const roots: TraceAgentTimelineNode[] = [];
  for (const node of nodes.values()) {
    const parent = nodes.get(index.rowById.get(node.row.span.spanId)?.parentId ?? '');
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}
