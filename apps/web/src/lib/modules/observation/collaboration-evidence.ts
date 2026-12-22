import type { ExecutionSession } from '../../api/modules/observation/execution-evidence';

export type CollaborationEvidenceLocation =
  | { kind: 'execution'; rootSpanId?: string }
  | { kind: 'span'; spanId: string }
  | { kind: 'interaction'; index: number };

export function collaborationEvidenceBody(session: ExecutionSession, location: CollaborationEvidenceLocation) {
  if (location.kind === 'span') {
    return session.interactions.find(item => item.id === location.spanId)
      ?? session.traceNodes.find(item => item.id === location.spanId);
  }
  if (location.kind === 'interaction') {
    return Number.isSafeInteger(location.index) && location.index >= 0 ? session.interactions[location.index] : undefined;
  }
  if (!location.rootSpanId) return session.interactions;

  const children = new Map<string, string[]>();
  for (const node of session.traceNodes) {
    if (typeof node.id !== 'string' || typeof node.parentSpanId !== 'string') continue;
    const group = children.get(node.parentSpanId) ?? [];
    group.push(node.id);
    children.set(node.parentSpanId, group);
  }
  const scoped = new Set([location.rootSpanId]);
  const queue = [location.rootSpanId];
  for (const id of queue) {
    for (const child of children.get(id) ?? []) {
      if (scoped.has(child)) continue;
      scoped.add(child);
      queue.push(child);
    }
  }
  return session.interactions.filter(item => typeof item.id === 'string' && scoped.has(item.id));
}
