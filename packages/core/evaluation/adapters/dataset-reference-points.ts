import { createHash } from 'node:crypto';
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement } from '../../foundation/storage/runtime/statements';
import type { DatasetReferencePointCache } from '../interfaces/evaluation-service';

const select = defineStatement<'read', string, { points_json: string }>('read', 'evaluation.get-dataset-points',
  'SELECT points_json FROM evaluation_dataset_reference_points WHERE cache_key=$1', key => [key]);
const insert = defineStatement<'write', { key: string; points: readonly string[] }, never>('write', 'evaluation.record-dataset-points',
  'INSERT INTO evaluation_dataset_reference_points (cache_key,points_json) VALUES ($1,$2) ON CONFLICT (cache_key) DO NOTHING',
  row => [row.key, JSON.stringify(row.points)]);

export function createDatasetReferencePointCache(runner: TransactionRunner<WorkspaceContext>,
  workspace: (context: CallContext) => WorkspaceContext): DatasetReferencePointCache {
  const store = registerTransactions(runner, 'workspace', 'evaluation.dataset-reference-points');
  const read = store.snapshot('read', async (session, _context, key: string) => {
    const [row] = await session.query(select, key);
    return row ? JSON.parse(row.points_json) as string[] : undefined;
  });
  const record = store.transaction('record', async (session, _context, key: string, points: readonly string[]) => {
    await session.execute(insert, { key, points });
    const [row] = await session.query(select, key);
    return JSON.parse(row.points_json) as string[];
  });
  function key(ctx: WorkspaceContext, datasetId: string, caseId: string, answer: string) {
    return createHash('sha256').update(JSON.stringify([ctx.projectId, ctx.workspaceId, ctx.principalId, datasetId, caseId, answer.trim()])).digest('hex');
  }
  return {
    read(context, datasetId, caseId, answer) {
      const ctx = workspace(context);
      return read(ctx, key(ctx, datasetId, caseId, answer));
    },
    record(context, datasetId, caseId, answer, points) {
      const ctx = workspace(context);
      return record(ctx, key(ctx, datasetId, caseId, answer), points);
    },
  };
}
