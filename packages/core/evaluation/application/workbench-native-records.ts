import { pendingTraceLink, retryTraceLink, sameAnswer } from './experiment-trace-links';
import type { PendingTraceLink } from '../interfaces/internal/experiment-trace-links';
import type { NativeWorkbenchExperiment } from '../interfaces/internal/workbench-native-records';

export function nextWorkbenchWork(experiment: NativeWorkbenchExperiment, now = Date.now()) {
  if (!experiment.runId || experiment.cancelled || experiment.deleted) return null;
  if (experiment.cases.some(item => item.state === 'pending')) return new Date(now).toISOString();
  const due = Math.min(...experiment.cases.map(item => item.traceLink?.due ?? Infinity),
    experiment.watch ? Date.parse(experiment.watch.dueAt) : Infinity);
  return Number.isFinite(due) ? new Date(due).toISOString() : null;
}

// No worker can claim these links until the batch releases the experiment lease.
export function finishWorkbenchBatch(current: NativeWorkbenchExperiment, claimed: NativeWorkbenchExperiment, now: number) {
  const scheduled = new Set(claimed.cases.filter(row => row.traceLink).map(row => row.id));
  return { ...current, runningCaseIds: undefined, cases: current.cases.map(row => {
    if (!row.traceLink || scheduled.has(row.id)) return row;
    const traceLink = pendingTraceLink([{ caseId: row.id, sourceTrial: row.sourceTrial, traceId: row.runtimeTraceId }], now);
    return { ...row, traceLink };
  }) };
}

export function applyWorkbenchLinks(current: NativeWorkbenchExperiment, due: readonly PendingTraceLink[],
  found: ReadonlyMap<string, string>, now: number): NativeWorkbenchExperiment {
  if (current.cancelled || current.deleted) return current;
  return { ...current, cases: current.cases.map(item => {
    const link = due.find(entry => entry.caseId === item.id);
    if (!link || !item.traceLink || item.runtimeTraceId || !sameAnswer(item.sourceTrial, link.source)) return item;
    const traceId = found.get(item.id);
    if (!traceId) return { ...item, traceLink: retryTraceLink(link, now) };
    return { ...item, traceLink: undefined, runtimeTraceId: traceId,
      progress: item.progress && { ...item.progress, traceId, traceUnavailable: false, updatedAt: new Date(now).toISOString() } };
  }) };
}
