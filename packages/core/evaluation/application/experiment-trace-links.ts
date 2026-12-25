import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { ExperimentTraceLinkRecords, PendingTraceLink, ResolveSourceTrace } from '../interfaces/internal/experiment-trace-links';

const linkWindowMs = 120_000;

export function sameAnswer(a: ArtifactRef | undefined, b: ArtifactRef): boolean {
  return a?.projectId === b.projectId && a.id === b.id && a.revision === b.revision;
}

// Each checkpoint contains a single answer, possibly shared by several evaluators.
export function pendingTraceLink(results: readonly { caseId: string; sourceTrial?: ArtifactRef; traceId?: string }[], now: number): PendingTraceLink | undefined {
  const source = results.find(row => row.sourceTrial)?.sourceTrial;
  if (!source || results.some(row => row.traceId)) return;
  return { caseId: results[0].caseId, source, deadline: now + linkWindowMs, due: now };
}

export function dueTraceLinks(pending: readonly PendingTraceLink[], now: number) {
  return pending.filter(link => link.due <= now).sort((a, b) => a.due - b.due).slice(0, 4);
}

export function retryTraceLink(link: PendingTraceLink, now: number): PendingTraceLink | undefined {
  if (now >= link.deadline) return;
  return { ...link, token: undefined, due: Math.min(now + 3000, link.deadline) };
}

export async function resolveTraceLinks(owner: WorkspaceContext, links: readonly PendingTraceLink[],
  resolve: ResolveSourceTrace, onError: (error: unknown, context: WorkspaceContext) => void, now = Date.now) {
  const found = new Map<string, string>();
  await Promise.all(links.map(async link => {
    if (now() > link.deadline) return;
    try {
      const traceId = await resolve(owner, link.source);
      if (traceId) found.set(link.caseId, traceId);
    } catch (error) {
      if (!owner.signal?.aborted) onError(error, owner);
    }
  }));
  return found;
}

export function createExperimentTraceLinkWorker(records: ExperimentTraceLinkRecords,
  resolve: ResolveSourceTrace, onError: (error: unknown, context: WorkspaceContext) => void, now = Date.now) {
  return async function workOnce(context: WorkspaceContext) {
    const claim = await records.claim(context, now());
    if (!claim) return false;
    const owner = { ...context, principalId: claim.ownerId };
    const found = await resolveTraceLinks(owner, claim.links, resolve, onError, now);
    if (!context.signal?.aborted) await records.finish(context, claim, found, now());
    return true;
  };
}
