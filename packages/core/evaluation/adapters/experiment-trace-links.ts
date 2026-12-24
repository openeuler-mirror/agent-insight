import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import { dueTraceLinks, pendingTraceLink, retryTraceLink, sameAnswer } from '../application/experiment-trace-links';
import type { CaseResult, OrdinaryCaseExecution } from '../interfaces/experiment-service';
import type { ExperimentTraceLinkRecords, PendingTraceLink, TraceLinkClaim } from '../interfaces/internal/experiment-trace-links';

export interface TraceSchedule {
  trace_links_json: string | null;
  trace_link_due_ms: number | string | null;
}
interface LinkRow extends TraceSchedule {
  owner_id: string;
  experiment_id: string;
  results_json: string | null;
  case_progress_json: string | null;
}
interface Scope { projectId: string; workspaceId: string }
type Target = Scope & Pick<TraceLinkClaim, 'experimentId' | 'ownerId'>;
const eligible = "project_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND state IN ('running','completed','failed')";
const target = eligible + ' AND owner_id=$3 AND experiment_id=$4';
const key = (q: Target) => [q.projectId, q.workspaceId, q.ownerId, q.experimentId];
const next = statement<'lock', Scope & { now: number }, LinkRow>('lock', 'evaluation.next-trace-link',
  `SELECT owner_id, experiment_id, trace_links_json, trace_link_due_ms, results_json FROM evaluation_experiments
   WHERE ${eligible} AND trace_link_due_ms<=$3 ORDER BY trace_link_due_ms, experiment_id LIMIT 1`,
  q => [q.projectId, q.workspaceId, q.now]);
const current = statement<'lock', Target, LinkRow>('lock', 'evaluation.lock-trace-links',
  `SELECT owner_id, experiment_id, trace_links_json, trace_link_due_ms, results_json, case_progress_json
   FROM evaluation_experiments WHERE ${target}`, key);
const update = statement<'write', Target & TraceSchedule & { results?: string; progress?: string }, never>('write', 'evaluation.update-trace-links',
  `UPDATE evaluation_experiments SET trace_links_json=$5,trace_link_due_ms=$6,
   results_json=COALESCE($7,results_json),case_progress_json=COALESCE($8,case_progress_json) WHERE ${target}`,
  q => [...key(q), q.trace_links_json, q.trace_link_due_ms, q.results ?? null, q.progress ?? null]);

export function traceSchedule(links: PendingTraceLink[]): TraceSchedule {
  return { trace_links_json: links.length ? JSON.stringify(links) : null,
    trace_link_due_ms: links.length ? Math.min(...links.map(x => x.due)) : null };
}

export function readTraceLinks(row: TraceSchedule & { results_json: string | null }, now: number): PendingTraceLink[] {
  if (row.trace_links_json) return JSON.parse(row.trace_links_json);
  // Only migration 074 writes the zero sentinel. Discover historical answers once.
  if (row.trace_link_due_ms == null || Number(row.trace_link_due_ms) !== 0) return [];
  const grouped = new Map<string, CaseResult[]>();
  for (const result of JSON.parse(row.results_json ?? '[]') as CaseResult[]) {
    const group = grouped.get(result.caseId) ?? [];
    group.push(result);
    grouped.set(result.caseId, group);
  }
  return [...grouped.values()].flatMap(group => pendingTraceLink(group, now) ?? []);
}

export function createExperimentTraceLinkRecords(runner: TransactionRunner<WorkspaceContext>): ExperimentTraceLinkRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.experiment-trace-links');
  const claim = storage.transaction('claim', async (db, context, now: number) => {
    const [row] = await db.lockRows(next, { ...context, now }, 'exclusive');
    if (!row) return;
    const pending = readTraceLinks(row, now);
    const token = randomUUID();
    const links = dueTraceLinks(pending, now);
    // The next scan can recover abandoned claims. No observation calls under the row lock.
    for (const link of links) {
      link.token = token;
      link.due = now + 15_000;
    }
    const identity = { ownerId: row.owner_id, experimentId: row.experiment_id };
    await db.execute(update, { ...context, ...identity, ...traceSchedule(pending) });
    return { ...identity, token, links };
  });
  const finish = storage.transaction('finish', async (db, context, work: TraceLinkClaim,
    resolved: ReadonlyMap<string, string>, now: number) => {
    const identity = { ...context, ownerId: work.ownerId, experimentId: work.experimentId };
    const [row] = await db.lockRows(current, identity, 'exclusive');
    if (!row) return;
    const pending = readTraceLinks(row, now);
    if (!pending.some(link => link.token === work.token)) return;
    const results = JSON.parse(row.results_json ?? '[]') as CaseResult[];
    const progress = JSON.parse(row.case_progress_json ?? '{}') as Record<string, OrdinaryCaseExecution>;
    const linked = new Map<string, string>();
    const remaining = pending.filter(link => {
      if (link.token !== work.token) return true;
      const traceId = resolved.get(link.caseId);
      if (!traceId) {
        const next = retryTraceLink(link, now);
        if (!next) return false;
        Object.assign(link, next);
        return true;
      }
      const matches = results.filter(result => result.caseId === link.caseId);
      if (!matches.some(result => sameAnswer(result.sourceTrial, link.source)) ||
          matches.some(result => result.traceId && result.traceId !== traceId ||
            result.sourceTrial && !sameAnswer(result.sourceTrial, link.source))) return false;
      linked.set(link.caseId, traceId);
      const entry = progress[link.caseId];
      if (sameAnswer(entry?.sourceTrial, link.source)) {
        progress[link.caseId] = { ...entry, traceId, traceUnavailable: false };
      }
      return false;
    });
    await db.execute(update, { ...identity, ...traceSchedule(remaining), ...(linked.size > 0 && {
      results: JSON.stringify(results.map(row => linked.has(row.caseId) ? { ...row, traceId: linked.get(row.caseId) } : row)),
      progress: JSON.stringify(progress),
    }) });
  });
  return { claim, finish };
}
