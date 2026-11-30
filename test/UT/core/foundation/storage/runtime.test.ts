import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createMemoryCache } from '../../../../../packages/core/foundation/storage/adapters/cache/memory';
import { createTransactionalStore, registerTransactions } from '../../../../../packages/core/foundation/storage/operation-host';
import type { StorageOperation } from '../../../../../packages/core/foundation/storage/storage-interfaces/operations';
import type { StorageOperationRegistry } from '../../../../../packages/core/foundation/storage/storage-interfaces/operation-registry';
import type { TransactionRunner, WriteSession } from '../../../../../packages/core/foundation/storage/storage-interfaces/transaction-session';
import { createStorageRuntime } from '../../../../../packages/core/foundation/storage/runtime';
import { createObservationProjection } from '../../../../../packages/core/observation/adapters/clickhouse-projection';
import {
  hasStorageUniqueConflict, normalizeStorageTransactionFailure,
} from '../../../../../packages/core/foundation/storage/transaction-failure';

const context = { projectId: 'p', workspaceId: 'w', principalId: 'one', requestId: 'test' };

test('registered transaction handlers validate the operation and scope before opening a session', async () => {
  type Catalog = {
    'unit.read': StorageOperation<'snapshot', 'workspace', number, number>;
    'unit.save': StorageOperation<'transaction', 'workspace', number, number>;
  };
  const events: string[] = [];
  const db = {} as WriteSession;
  const runner: TransactionRunner<typeof context> = {
    async read(_ctx, run) { events.push('snapshot'); return run(db); },
    async transaction(_ctx, run) { events.push('transaction'); return run(db); },
  };
  const positiveNumber = (input: unknown) => {
    if (typeof input !== 'number' || input < 0) throw new Error('invalid test input');
    return input;
  };
  const registry: StorageOperationRegistry<Catalog> = {
    'unit.read': { kind: 'snapshot', scope: 'workspace', parseInput: positiveNumber,
      handler: { async run(ctx, session, input) { assert.equal(ctx, context); assert.equal(session, db); return input + 1; } } },
    'unit.save': { kind: 'transaction', scope: 'workspace', parseInput: positiveNumber,
      handler: { guards: [{ resource: 'unit', keyFields: ['id'], strategy: 'conditional-write' }],
        async run(_ctx, _db, input) { return input * 2; } } },
  };
  const store = createTransactionalStore<Catalog>(runner, registry);
  const errorCode = (code: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === code;
  await assert.rejects(Reflect.apply(store.read, store, ['unit.save', context, 1]), errorCode('STORAGE_OPERATION_UNREGISTERED'));
  await assert.rejects(Reflect.apply(store.transaction, store, ['toString', context, 1]), errorCode('STORAGE_OPERATION_UNREGISTERED'));
  await assert.rejects(store.read('unit.read', { ...context, workspaceId: '' }, 2), errorCode('STORAGE_SCOPE_INVALID'));
  await assert.rejects(store.transaction('unit.save', context, -1), /invalid test input/);
  assert.deepEqual(events, []);
  assert.equal(await store.read('unit.read', context, 3), 4);
  assert.equal(await store.transaction('unit.save', context, 4), 8);
  assert.deepEqual(events, ['snapshot', 'transaction']);

  const operations = registerTransactions(runner, 'workspace', 'unit');
  const increment = operations.transaction('increment', async (session, ctx, n: number) => {
    assert.equal(session, db);
    assert.equal(ctx, context);
    return n + 1;
  });
  assert.throws(() => operations.snapshot('increment', async () => 0), /already registered/);
  await assert.rejects(increment({ ...context, workspaceId: '' }, 4), errorCode('STORAGE_SCOPE_INVALID'));
  assert.equal(await increment(context, 4), 5);
  assert.deepEqual(events, ['snapshot', 'transaction', 'transaction']);
});

test('memory cache isolates workspaces, copies values, bounds entries and expires by TTL', async () => {
  let now = 0;
  const cache = createMemoryCache({ maxEntries: 2, maxBytes: 512, now: () => now });
  const value = Uint8Array.of(1, 2, 3);
  await cache.set(context, 'count', value, 1);
  value[0] = 9;
  const copy = (await cache.get(context, 'count'))!;
  assert.deepEqual(copy, Uint8Array.of(1, 2, 3));
  copy[0] = 9;
  assert.deepEqual(await cache.get({ ...context, principalId: 'two' }, 'count'), Uint8Array.of(1, 2, 3));
  assert.equal(await cache.get({ ...context, workspaceId: 'another' }, 'count'), undefined);
  assert.equal(await cache.get({ ...context, projectId: 'q' }, 'count'), undefined);
  await cache.set(context, 'second', Uint8Array.of(2), 4);
  await cache.set(context, 'third', Uint8Array.of(3), 4);
  assert.equal(await cache.get(context, 'count'), undefined);
  now = 4000;
  assert.equal(await cache.get(context, 'second'), undefined);
  assert.equal(await cache.get(context, 'third'), undefined);
  await cache.set(context, 'fourth', Uint8Array.of(4), 4);
  await cache.delete(context, 'fourth');
  assert.equal(await cache.get(context, 'fourth'), undefined);
});

test('runtime assembles the selected components and closes each exactly once', async () => {
  const closed: string[] = [];
  const create = (name: string) => (suffix: string) => ({
    store: name + ':' + suffix,
    close: async () => { closed.push(name); },
  });
  const registry = {
    transactional: { pg: create('pg'), other: create('other') },
    analytical: { ch: create('ch') },
    artifacts: { file: create('file') },
    cache: { mem: create('mem') },
  };
  const selection = {
    transactional: { adapter: 'other', config: 'a' },
    analytical: { adapter: 'ch', config: 'b' },
    artifacts: { adapter: 'file', config: 'c' },
    cache: { adapter: 'mem', config: 'd' },
  };
  const runtime = createStorageRuntime(registry, selection);
  assert.equal(runtime.transactional, 'other:a');
  assert.equal(runtime.analytical, 'ch:b');
  assert.equal(runtime.artifacts, 'file:c');
  assert.equal(runtime.cache, 'mem:d');
  await Promise.all([runtime.close(), runtime.close()]);
  assert.deepEqual([...closed].sort(), ['ch', 'file', 'mem', 'other']);
  assert.throws(() => createStorageRuntime(registry, {
    ...selection, cache: { adapter: 'missing', config: 'd' },
  }), /Unsupported cache adapter/);
});

test('driver failures distinguish confirmed rollback, uniqueness and uncertain commit', () => {
  const duplicate = Object.assign(new Error('row body must stay private'), { code: '23505', constraint: 'case_unique' });
  const conflict = normalizeStorageTransactionFailure(duplicate, 'work');
  assert.ok(conflict instanceof ApplicationError);
  assert.equal(conflict.code, 'STORAGE_WRITE_CONFLICT');
  assert.equal(conflict.outcome, 'not-committed');
  assert.equal(conflict.definition.category, 'conflict');
  assert.equal(hasStorageUniqueConflict(conflict, 'case_unique'), true);
  assert.equal(hasStorageUniqueConflict(conflict, 'another_unique'), false);
  assert.equal(hasStorageUniqueConflict(duplicate, 'case_unique'), true);
  assert.equal(conflict.message.includes('row body'), false);
  const socket = Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' });
  const lost = normalizeStorageTransactionFailure(socket, 'commit');
  assert.equal(lost.code, 'STORAGE_COMMIT_UNKNOWN');
  assert.equal(lost.outcome, 'unknown');
  assert.equal(lost.definition.retryable, false);
  const before = normalizeStorageTransactionFailure(socket, 'connect');
  assert.equal(before.code, 'STORAGE_TRANSACTION_NOT_COMMITTED');
  assert.equal(before.reason, 'unavailable');
  const serialization = normalizeStorageTransactionFailure(Object.assign(new Error('write conflict'), { code: '40001' }), 'commit');
  assert.equal(serialization.reason, 'serialization');
  assert.equal(serialization.outcome, 'not-committed');
});

test('the registered observation projection rejects wrong scope and invalid identifiers before ClickHouse', async () => {
  let statements = 0;
  const projection = createObservationProjection({ async execute() { statements += 1; return ''; } }, 'p');
  const scope = { ...context, workspaceId: 'p' };
  const input = { traceIds: ['1'.repeat(32)], receiptIds: ['a'.repeat(36)] };
  const errorCode = (code: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === code;
  await assert.rejects(projection.query('observation.read-spans', context, input), errorCode('PROJECT_FORBIDDEN'));
  await assert.rejects(projection.query('observation.read-spans', scope, { ...input, receiptIds: ['invalid'] }),
    errorCode('TRACE_PROJECTION_INPUT_INVALID'));
  await assert.rejects(Reflect.apply(projection.query, projection, ['unknown', scope, input]),
    errorCode('STORAGE_OPERATION_UNREGISTERED'));
  assert.equal(statements, 0);
  assert.deepEqual(await projection.query('observation.read-spans', scope, input), []);
  assert.equal(statements, 1);
});
