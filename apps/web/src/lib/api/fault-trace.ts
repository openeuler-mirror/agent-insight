import { createExecutionEvidence } from './execution-evidence';
import type { ObservationSpan } from './observation';
import { spanPayloadText, traceSpanKind, traceSpanName, traceSpanPayload, traceSpanUsage } from '../observation/trace-detail';
import { traceEventDetail } from '../observation/trace-event-detail';

export type FaultNodeKind = 'llm' | 'tool' | 'skill' | 'agent' | 'task' | 'flow' | 'system' | 'span' | 'message';

export interface FaultTraceNode {
  id: string;
  name: string;
  kind: FaultNodeKind;
  parentId?: string;
  failed: boolean;
  status?: string;
  durationMs?: number;
  startTimeUnixNano?: bigint;
  attributes: Record<string, unknown>;
  input?: string;
  output?: string;
  reason?: string;
  usage?: ReturnType<typeof traceSpanUsage>;
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function timing(value: unknown) {
  return typeof value === 'string' && /^\d{1,24}$/.test(value) ? BigInt(value) : undefined;
}

function kindOf(span: ObservationSpan, recorded: string | undefined): FaultNodeKind {
  if (recorded === 'flow' || recorded === 'system') return recorded;
  const kind = traceSpanKind(span);
  if (kind === 'ras') return 'span';
  return kind === 'model' ? 'llm' : kind;
}

export function buildFaultTrace(rows: readonly Record<string, unknown>[]) {
  const timed = rows.flatMap(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return [];
    const id = text(row.id);
    if (!id) return [];
    const attributes = row.attributes && typeof row.attributes === 'object' && !Array.isArray(row.attributes)
      ? row.attributes as Record<string, unknown> : {};
    const start = timing(row.startTimeUnixNano);
    const end = timing(row.endTimeUnixNano);
    const recorded = text(row.kind);
    const fields = { kind: recorded, 'gen_ai.operation.name': recorded, ...attributes };
    const span: ObservationSpan = {
      spanId: id, traceId: text(row.traceId) ?? '', name: text(row.name) ?? id, parentSpanId: text(row.parentSpanId),
      startTimeUnixNano: String(start ?? 0n), ...(end !== undefined && { endTimeUnixNano: String(end) }), attributes: fields,
    };
    const kind = kindOf(span, recorded);
    const payload = traceSpanPayload(span);
    const event = traceEventDetail(span);
    const node: FaultTraceNode = {
      id, name: traceSpanName(span) ?? span.name, kind, parentId: span.parentSpanId, attributes,
      failed: Boolean(event.failure || text(attributes['error.type'])),
      status: event.status?.toLowerCase(),
      startTimeUnixNano: start,
      durationMs: start !== undefined && end !== undefined && end >= start ? Number(end - start) / 1e6 : undefined,
      input: text(spanPayloadText(payload.input ?? event.input)),
      output: text(spanPayloadText(payload.output ?? event.output)),
      reason: event.reason ?? text(attributes['error.type']),
      usage: traceSpanUsage(span),
    };
    return [{ node, start }];
  });
  timed.sort((left, right) => {
    const leftStart = left.start ?? 0n;
    const rightStart = right.start ?? 0n;
    return leftStart === rightStart ? left.node.id.localeCompare(right.node.id) : leftStart < rightStart ? -1 : 1;
  });
  const byId = new Map(timed.map(({ node }) => [node.id, node]));
  const nodes = [...byId.values()];
  const roots: FaultTraceNode[] = [];
  const children = new Map<string, FaultTraceNode[]>();
  for (const node of nodes) {
    const parent = node.parentId && byId.get(node.parentId);
    if (!parent || parent.id === node.id) roots.push(node);
    else {
      const siblings = children.get(parent.id) ?? [];
      siblings.push(node);
      children.set(parent.id, siblings);
    }
  }
  const stepById = new Map<string, number>();
  function visit(root: FaultTraceNode) {
    const pending = [root];
    while (pending.length) {
      const node = pending.pop()!;
      if (stepById.has(node.id)) continue;
      stepById.set(node.id, stepById.size + 1);
      const branch = children.get(node.id) ?? [];
      for (let index = branch.length - 1; index >= 0; index--) pending.push(branch[index]);
    }
  }
  roots.forEach(visit);
  for (const node of nodes) {
    if (!stepById.has(node.id)) {
      roots.push(node);
      visit(node);
    }
  }
  return { nodes, roots, children, byId, stepById };
}

export function createFaultTraceClient(transport: typeof fetch = fetch) {
  const api = createExecutionEvidence(transport);
  return {
    async read(projectId: string, executionId: string, signal?: AbortSignal) {
      const result = await api.session(projectId, executionId, signal);
      return buildFaultTrace(Array.isArray(result.traceNodes) ? result.traceNodes : []);
    },
  };
}
