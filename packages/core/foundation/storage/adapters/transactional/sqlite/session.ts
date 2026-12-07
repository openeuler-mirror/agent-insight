import { setTimeout as delay } from 'node:timers/promises';
import type { RequestContext } from '../../../../common/context/call-context';
import { ApplicationError } from '../../../../common/errors/runtime';
import type { Statement, TransactionRunner, WriteSession } from '../../../interfaces/transactional/session';
import { readSqlBinding } from '../../../runtime/statements';
import { normalizeStorageTransactionFailure } from '../../../runtime/transaction-failure';
import { workNotification, type WorkQueue } from '../../../runtime/work-notifications';
import type { SchemaMigration } from '../../../schema/schema-plan';
import { assertCurrentSqliteSchema, openSqlite, type SqliteDatabase, type SqliteRow, type SqliteValue } from './database';
import { sqliteStatement } from './dialect';

type Kind = 'read' | 'lock' | 'write';
const lockWaitMs = 1_150;
const booleanFields = new Set(['benchmark', 'disabled', 'disconnected', 'enabled', 'is_admin', 'needs_password_setup', 'owned', 'password_setup', 'watch_mode']);
const uniqueConstraints: Readonly<Record<string, string>> = {
  observation_telemetry_batches: 'observation_telemetry_batches_pkey',
  observation_framework_sessions: 'observation_framework_sessions_pkey',
  observation_trace_tag_targets: 'observation_trace_tag_targets_pkey',
};

function sqliteCode(error: unknown) {
  return error instanceof Error && 'errcode' in error ? Number(error.errcode) : undefined;
}

function normalize(error: unknown, phase: 'begin' | 'work' | 'commit', cancelled = false) {
  const code = sqliteCode(error);
  if (code === 1555 || code === 2067) {
    const table = error instanceof Error ? /UNIQUE constraint failed: (\w+)\./.exec(error.message)?.[1] : undefined;
    return normalizeStorageTransactionFailure(Object.assign(new Error('SQLite unique constraint', { cause: error }),
      { code: '23505', constraint: table ? uniqueConstraints[table] : undefined }), phase, cancelled);
  }
  if (code !== undefined && ((code & 255) === 5 || (code & 255) === 6)) {
    return normalizeStorageTransactionFailure(Object.assign(new Error('SQLite write lock timeout', { cause: error }),
      { code: '55P03' }), phase, cancelled);
  }
  return normalizeStorageTransactionFailure(error, phase, cancelled);
}

function bind(value: unknown): SqliteValue {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (typeof value === 'boolean') return Number(value);
  return JSON.stringify(value);
}

const timestamps = new Set(['created_at', 'password_updated_at', 'sealed_at', 'ended_at']);

function rowResult(row: SqliteRow, operation: string) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => {
    if (booleanFields.has(key) && typeof value === 'number') return [key, Boolean(value)];
    if (key === 'sequence_id' && value !== null) return [key, String(value)];
    if (typeof value !== 'string') return [key, value];
    if (operation.startsWith('fault.') && key === 'payload_json') return [key, JSON.parse(value)];
    if ((operation.startsWith('access.') || operation.startsWith('task-model.')) && timestamps.has(key)) return [key, new Date(value)];
    return [key, value];
  }));
}

export function createSqliteRunner<C extends RequestContext>(filename: string, schema?: readonly SchemaMigration[],
  publish: (queue: WorkQueue) => void = () => {}) : TransactionRunner<C> & { check(): Promise<void>; close(): Promise<void> } {
  const db = openSqlite(filename);
  try {
    if (schema) assertCurrentSqliteSchema(db, schema);
    db.exec('PRAGMA busy_timeout=0');
  } catch (error) {
    db.close();
    throw error;
  }
  const compiled = new WeakMap<object, { query: ReturnType<SqliteDatabase['prepare']>; parameters: string[] }>();
  let tail: Promise<unknown> = Promise.resolve();
  let closing = false;

  // Async transaction callbacks must finish before the same connection serves another request.
  function serial<T>(work: () => Promise<T>) {
    const running = tail.then(work);
    tail = running.catch(() => {});
    return running;
  }

  function run<T>(context: C, writing: boolean, handler: (session: WriteSession) => Promise<T>) {
    if (closing) throw new Error('SQLite storage is closed');
    return serial(async () => {
      const events = new Set<WorkQueue>();
      let active = true;
      let inTransaction = false;
      let phase: 'begin' | 'work' | 'commit' = 'begin';
      let statementFailure: ApplicationError | undefined;
      function execute<P, R>(statement: Statement<Kind, P, R>, input: P, kind: Kind) {
        const binding = readSqlBinding(statement);
        if (!active || !binding || statement.kind !== kind || (kind !== 'read' && !writing)) {
          throw new Error('Invalid storage statement or inactive session');
        }
        context.signal?.throwIfAborted();
        if (Object.is(statement, workNotification)) {
          events.add(input as WorkQueue);
          return { rows: [] as R[], affectedRows: 0 };
        }
        try {
          let prepared = compiled.get(statement);
          if (!prepared) {
            const sql = sqliteStatement(statement.name, binding.sql);
            prepared = { query: db.prepare(sql), parameters: [...new Set(sql.match(/\$\d+\b/g))] };
            compiled.set(statement, prepared);
          }
          const inputValues = binding.params(input);
          const parameters = Object.fromEntries(prepared.parameters.map(key => [key, bind(inputValues[Number(key.slice(1)) - 1])]));
          const rows = prepared.query.all(parameters).map(row => rowResult(row, statement.name) as R);
          const affectedRows = kind === 'write' ? Number(db.prepare('SELECT changes() AS changes').get()?.changes ?? 0) : rows.length;
          return { rows, affectedRows };
        } catch (error) {
          const failure = normalize(error, 'work', context.signal?.aborted);
          statementFailure ??= failure;
          throw failure;
        }
      }
      const session: WriteSession = {
        async query(statement, input) { return execute(statement, input, 'read').rows; },
        async lockRows(statement, input) { return execute(statement, input, 'lock').rows; },
        async execute(statement, input) { return execute(statement, input, 'write'); },
        async executeMany(statement, inputs) {
          const rows = [];
          let affectedRows = 0;
          for (const input of inputs) {
            const result = execute(statement, input, 'write');
            rows.push(...result.rows);
            affectedRows += result.affectedRows;
          }
          return { rows, affectedRows };
        },
      };
      try {
        context.signal?.throwIfAborted();
        const lockDeadline = performance.now() + lockWaitMs;
        let retryMs = 20;
        for (;;) {
          try {
            db.exec(writing ? 'BEGIN IMMEDIATE' : 'BEGIN');
            break;
          } catch (error) {
            const remaining = lockDeadline - performance.now();
            if (((sqliteCode(error) ?? 0) & 255) !== 5 || remaining <= 0) throw error;
            await delay(Math.min(retryMs, remaining), undefined, { signal: context.signal });
            retryMs = Math.min(retryMs * 2, 150);
          }
        }
        inTransaction = true;
        phase = 'work';
        const value = await handler(session);
        if (statementFailure) throw statementFailure;
        context.signal?.throwIfAborted();
        phase = 'commit';
        db.exec('COMMIT');
        inTransaction = false;
        for (const queue of events) publish(queue);
        return value;
      } catch (error) {
        if (inTransaction) {
          try { db.exec('ROLLBACK'); } catch { /* The engine may already have rolled back. */ }
        }
        if (error instanceof ApplicationError || (phase === 'work' && !context.signal?.aborted)) throw error;
        throw normalize(error, phase, context.signal?.aborted);
      } finally {
        active = false;
      }
    });
  }

  return {
    read: (context, handler) => run(context, false, handler),
    transaction: (context, handler) => run(context, true, handler),
    check: () => serial(async () => { db.prepare('PRAGMA schema_version').get(); }),
    async close() {
      if (closing) return;
      closing = true;
      await tail;
      db.close();
    },
  };
}
