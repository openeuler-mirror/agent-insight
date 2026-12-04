import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { TrajectoryResult } from '../interfaces/trajectory-evaluation-service';

type Query = { projectId: string; workspaceId: string; ownerId: string; traceIds: readonly string[] };
const byTrace = statement<'read', Query, { trace_id: string; result_json: string }>('read', 'evaluation.quality-trajectory-results',
  `SELECT DISTINCT ON (trace_id) trace_id, result_json FROM evaluation_trajectory_jobs
    WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND trace_id=ANY($4::varchar[]) AND status='done'
    ORDER BY trace_id, updated_at DESC, result_id DESC`,
  q => [q.projectId, q.workspaceId, q.ownerId, q.traceIds]);

export function createQualityTrajectoryReader(runner: TransactionRunner<WorkspaceContext>) {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.quality-trajectory');
  const readByTraceOperation = storage.snapshot('read-by-trace',
    async (session, context, traceIds: readonly string[]) =>
      new Map((await session.query(byTrace, { projectId: context.projectId, workspaceId: context.workspaceId,
        ownerId: context.principalId, traceIds })).map(row => [row.trace_id, JSON.parse(row.result_json) as TrajectoryResult])));

  return async (context: WorkspaceContext, traceIds: readonly string[]) => readByTraceOperation(context, traceIds);
}
