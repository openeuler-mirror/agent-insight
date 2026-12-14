import { createHash } from 'node:crypto';
import { defineStatement as sql } from '../../foundation/storage/runtime/statements';
import type { ReadSession } from '../../foundation/storage/interfaces/transactional/session';
import { traceRevision } from '../application/trace-revision';
import type { TraceSummaryMask } from '../interfaces/internal/trace-summary-projection';

export const traceSummaryProjectionPrefix = '2:';

export function traceSummaryRevision(rawRevision: string) {
  return createHash('sha256').update(traceSummaryProjectionPrefix + rawRevision).digest('hex');
}

type Scope = { projectId: string; traceIds: readonly string[]; pendingReceipt?: string };
type Receipt = { trace_id: string; receipt_id: string; principal_id: string };

const published = sql<'read', Scope, Receipt>('read', 'observation.summary-input-receipts', `
  SELECT t.trace_id,t.receipt_id,b.principal_id FROM observation_trace_batches t
  JOIN observation_batches b ON (b.project_id,b.receipt_id)=(t.project_id,t.receipt_id)
  WHERE t.project_id=$1 AND t.trace_id=ANY($2::varchar[])
    AND (b.state='indexed' OR b.receipt_id=$3)
  ORDER BY t.trace_id,b.sequence_id`, input => [input.projectId, input.traceIds, input.pendingReceipt ?? null]);
const deleted = sql<'read', Scope, TraceSummaryMask>('read', 'observation.summary-input-deletions', `
  SELECT trace_id,span_id FROM observation_trace_deletions
  WHERE project_id=$1 AND trace_id=ANY($2::varchar[]) ORDER BY trace_id,span_id`,
  input => [input.projectId, input.traceIds]);

export async function readSummaryInputs(session: ReadSession, scope: Scope) {
  const receipts = await session.query(published, scope);
  const masks = await session.query(deleted, scope);
  const signature = createHash('sha256').update(JSON.stringify([receipts, masks])).digest('hex');
  return { receipts, masks, signature };
}

export function summaryVersions(receipts: readonly { trace_id: string; receipt_id: string }[], masks: readonly TraceSummaryMask[]) {
  const byTrace = new Map<string, string[]>();
  for (const { trace_id, receipt_id } of receipts) {
    const ids = byTrace.get(trace_id);
    if (ids) ids.push(receipt_id);
    else byTrace.set(trace_id, [receipt_id]);
  }
  const byDeletion = new Map<string, string[]>();
  for (const { trace_id, span_id } of masks) {
    const ids = byDeletion.get(trace_id);
    if (ids) ids.push(span_id);
    else byDeletion.set(trace_id, [span_id]);
  }
  return [...byTrace].map(([trace_id, ids]) => ({
    trace_id, summary_revision: traceSummaryRevision(traceRevision(ids, byDeletion.get(trace_id) ?? [])),
  }));
}

export function groupedSummaryViews(receipts: readonly Receipt[]) {
  const byTrace = new Map<string, Map<string, Receipt[]>>();
  for (const receipt of receipts) {
    const owners = byTrace.get(receipt.trace_id) ?? new Map<string, Receipt[]>();
    byTrace.set(receipt.trace_id, owners);
    const scoped = owners.get(receipt.principal_id);
    if (scoped) scoped.push(receipt);
    else owners.set(receipt.principal_id, [receipt]);
  }
  const views: Receipt[][] = [ [...receipts] ];
  for (const owners of byTrace.values()) {
    if (owners.size === 1) continue;
    [...owners.values()].forEach((rows, position) => (views[position + 1] ??= []).push(...rows));
  }
  return views;
}
