import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { DatasetBackflowJournal, DatasetBackflowOperation, DatasetBackflowPlan } from '../interfaces/internal/trace-backflow';

type Key = { projectId: string; workspaceId: string; ownerId: string; key: string };
const keyOf = (ctx: WorkspaceContext, key: string) => ({ projectId: ctx.projectId, workspaceId: ctx.workspaceId, ownerId: ctx.principalId, key });
const values = (a: Key) => [a.projectId, a.workspaceId, a.ownerId, a.key];
const selectPlan = statement<'read', Key, { request_digest: string; plan_json: string }>('read', 'evaluation.read-trace-backflow-plan',
  'SELECT request_digest, plan_json FROM evaluation_trace_backflow_operations ' +
    'WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND operation_key=$4', values);
const insertPlan = statement<'write', Key & DatasetBackflowOperation, never>('write', 'evaluation.save-trace-backflow-plan',
  'INSERT INTO evaluation_trace_backflow_operations (project_id, workspace_id, owner_id, operation_key, request_digest, plan_json)' +
    ' VALUES ($1,$2,$3,$4,$5,$6)', a => [...values(a), a.digest, JSON.stringify(a.plan)]);

export function createTraceBackflowPostgresql(runner: TransactionRunner<WorkspaceContext>): DatasetBackflowJournal {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.trace-backflow');
  const readPlanOperation = storage.snapshot('read-plan', async (session, context, key: string) => {
    const [row] = await session.query(selectPlan, keyOf(context, key));
    return row && { digest: row.request_digest, plan: JSON.parse(row.plan_json) as DatasetBackflowPlan };
  });
  const reservePlanOperation = storage.transaction('reserve-plan',
    async (session, context, key: string, operation: DatasetBackflowOperation) => {
      await session.execute(insertPlan, { ...keyOf(context, key), ...operation });
    });

  async function read(context: WorkspaceContext, key: string) {
    return readPlanOperation(context, key);
  }
  return {
    read,
    async reserve(context, key, operation) {
      try {
        await reservePlanOperation(context, key, operation);
        return operation;
      } catch (error) {
        if (!hasStorageUniqueConflict(error)) throw error;
        const saved = await read(context, key);
        if (!saved) throw error;
        return saved;
      }
    },
  };
}
