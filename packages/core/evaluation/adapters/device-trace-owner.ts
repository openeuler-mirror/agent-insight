import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { experimentError } from '../validation/experiment-input';

const owner = defineStatement<'read', { projectId: string; workspaceId: string; runId: string }, { owner_id: string }>(
  'read', 'evaluation.device-trace-owner', `
  SELECT owner_id FROM evaluation_experiments WHERE project_id=$1 AND workspace_id=$2 AND job_id=$3
  UNION SELECT owner_id FROM evaluation_experiment_retries WHERE project_id=$1 AND workspace_id=$2 AND retry_id=$3
  UNION SELECT owner_id FROM evaluation_task_jobs WHERE project_id=$1 AND workspace_id=$2 AND job_id=$3
  UNION SELECT owner_id FROM evaluation_workbench_experiments WHERE project_id=$1 AND workspace_id=$2 AND experiment_id=$3
  UNION SELECT owner_id FROM evaluation_recorded_batch_runs WHERE project_id=$1 AND workspace_id=$2 AND run_id=$3
  `, input => [input.projectId, input.workspaceId, input.runId],
);

// Ordinary experiments use the job ID, Workbench device runs use the experiment ID.
// A worker losing its lease or a device reconnecting does not cancel a run.
const cancelledRun = defineStatement<'read', { projectId: string; workspaceId: string; runId: string }, { stopped: number }>(
  'read', 'evaluation.device-run-cancelled', `
  SELECT 1 AS stopped FROM evaluation_experiments
    WHERE project_id=$1 AND workspace_id=$2 AND job_id=$3 AND state='cancelled'
  UNION ALL SELECT 1 AS stopped FROM evaluation_workbench_experiments
    WHERE project_id=$1 AND workspace_id=$2 AND experiment_id=$3 AND body_json::jsonb->>'cancelled'='true'
  LIMIT 1`, input => [input.projectId, input.workspaceId, input.runId],
);

export function createDeviceRunCancellationLookup(records: TransactionRunner<WorkspaceContext>) {
  const storage = registerTransactions(records, 'workspace', 'evaluation.device-run-cancellation');
  return storage.snapshot('is-cancelled', async (session, context, runId: string) =>
    (await session.query(cancelledRun, { ...context, runId })).length > 0);
}

export function createDeviceTraceOwnerLookup(records: TransactionRunner<WorkspaceContext>) {
  const storage = registerTransactions(records, 'workspace', 'evaluation.device-trace-owner');
  const findOwnersOperation = storage.snapshot('find-owners',
    (session, context, runId: string) =>
      session.query(owner, { ...context, runId }));

  return async (context: WorkspaceContext, runId: string) => {
    const owners = await findOwnersOperation(context, runId);
    if (owners.length > 1) throw experimentError('DEVICE_TRACE_OWNER_AMBIGUOUS', 'conflict', '无法确认设备 Trace 的实验归属。');
    return owners[0]?.owner_id;
  };
}
