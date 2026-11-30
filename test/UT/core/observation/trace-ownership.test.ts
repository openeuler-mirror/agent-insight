import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createObservationTransactions } from '../../../../packages/core/observation/adapters/transactions';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { TransactionRunner } from '../../../../packages/core/foundation/storage/storage-interfaces/transaction-session';

const caller = (principalId: string): WorkspaceContext => ({ projectId: 'p', workspaceId: 'p', principalId, requestId: 'r' });

test('all receipt and Trace reads apply the same trusted principal filter', async () => {
  const params: Array<[string, string | null | undefined]> = [];
  const runner = {
    async read(_context, run) {
      return run({ query(statement, query) {
        params.push([statement.name, query.principalId]);
        return [];
      } });
    },
  } as TransactionRunner<WorkspaceContext>;
  const store = createObservationTransactions(runner, 'p', context => context.principalId === 'admin' ? undefined : context.principalId);
  const member = caller('member');
  const admin = caller('admin');
  for (const context of [member, admin]) {
    await store.read('observation.receipt', context, { id: 'receipt' });
    await store.read('observation.trace-batches', context, { traceId: 'trace' });
    await store.read('observation.list', context, { after: '', limit: 20 });
  }
  await store.read('observation.list', admin, { after: '', limit: 20, principalId: 'admin' });
  assert.deepEqual(params, [
    ['observation.receipt', 'member'],
    ['observation.trace-batches', 'member'],
    ['observation.list', 'member'],
    ['observation.receipt', undefined],
    ['observation.trace-batches', undefined],
    ['observation.list', undefined],
    ['observation.list', 'admin'],
  ]);
});

test('snapshot replay validates receipt ownership for both saved and legacy evidence', async () => {
  const traceId = 'a'.repeat(32);
  const evidence = { traceId, revision: 'revision', artifact: { id: 'artifact' } };
  let stored: unknown = evidence;
  let legacyOwned = false;
  const resolver = (context: WorkspaceContext) => context.principalId === 'admin' ? undefined : context.principalId;
  const runner = {
    async read(_context, run) {
      return run({ async query(statement, query) {
        if (statement.name === 'observation.verify-legacy-snapshot-owner') {
          assert.equal(query.principalId, 'member');
          return [{ owned: legacyOwned }];
        }
        return [{ evidence: JSON.stringify(stored) }];
      } });
    },
    async transaction(_context, run) {
      return run({ async execute(_statement, input) {
        stored = input.evidence;
        return { rows: [], affectedRows: 1 };
      } });
    },
  } as TransactionRunner<WorkspaceContext>;
  const store = createObservationTransactions(runner, 'p', resolver);
  const member = caller('member');
  assert.equal(await store.read('observation.snapshot-get', member, { key: 'key' }), undefined);
  assert.equal(await store.read('observation.snapshot-by-artifact', member, { traceId, artifactId: 'artifact' }), undefined);
  assert.deepEqual(await store.read('observation.snapshot-by-artifact', caller('admin'), { traceId, artifactId: 'artifact' }), evidence);
  legacyOwned = true;
  assert.deepEqual(await store.read('observation.snapshot-get', member, { key: 'key' }), evidence);
  assert.deepEqual(await store.transaction('observation.snapshot-save', member, { key: 'key', evidence }), evidence);
  assert.deepEqual(stored, { ...evidence, receiptOwner: 'member' });
  legacyOwned = false;
  assert.deepEqual(await store.read('observation.snapshot-by-artifact', member, { traceId, artifactId: 'artifact' }), evidence);
});
