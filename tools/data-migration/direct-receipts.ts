import { AsyncLocalStorage } from 'node:async_hooks';
import type { WorkspaceContext } from '../../packages/core/foundation/common/context/call-context';
import type { TransactionalStore } from '../../packages/core/foundation/storage';
import type { OperationArgs, OperationResult } from '../../packages/core/foundation/storage/interfaces/operations';
import type { TransactionRunner } from '../../packages/core/foundation/storage/interfaces/transactional/session';
import { defineStatement } from '../../packages/core/foundation/storage/runtime/statements';
import type { BatchRow, ObservationOperations } from '../../packages/core/observation/interfaces/internal/storage-operations';

type Receipt = { project: string; principal: string; id: string };
type Lease = ObservationOperations['observation.claim']['input'];
const claim = defineStatement<'write', Receipt & Lease, never>(
  'write', 'witty.claim-receipt', `UPDATE observation_batches SET lease_token=$4, attempts=attempts+1,
    lease_until=clock_timestamp()+($5::integer*interval '1 millisecond')
    WHERE project_id=$1 AND principal_id=$2 AND receipt_id=$3 AND receipt_key LIKE 'witty:%'
      AND state='accepted' AND retry_after<=clock_timestamp() AND (lease_until IS NULL OR lease_until<=clock_timestamp())`,
  input => [input.project,input.principal,input.id,input.token,input.leaseMs],
);
const read = defineStatement<'read', Receipt, BatchRow>('read','witty.read-receipt',
  'SELECT * FROM observation_batches WHERE project_id=$1 AND principal_id=$2 AND receipt_id=$3',
  input => [input.project,input.principal,input.id]);

export function directReceipts(runner: TransactionRunner<WorkspaceContext>, base: TransactionalStore<ObservationOperations>) {
  const receipt = new AsyncLocalStorage<string>();
  const store: TransactionalStore<ObservationOperations> = {
    read: (...args) => base.read(...args),
    async transaction<A extends OperationArgs<ObservationOperations, 'transaction'>>(...args: A) {
      const [operation, context, lease] = args;
      if (operation !== 'observation.claim') return base.transaction(...args);
      const id = receipt.getStore();
      if (!id) throw Error('Missing migration receipt for indexer');
      const key = { project: context.projectId, principal: context.principalId, id };
      const claimed = await runner.transaction(context, async session => {
        if (!(await session.execute(claim, { ...key, ...lease })).affectedRows) return;
        return (await session.query(read, key))[0];
      });
      return claimed as OperationResult<ObservationOperations, A>;
    },
  };
  return { store, index: (id: string, work: () => Promise<boolean>) => receipt.run(id, work) };
}
