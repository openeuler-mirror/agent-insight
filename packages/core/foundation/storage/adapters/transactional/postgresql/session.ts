import { Pool } from 'pg';
import type { PoolClient, QueryResultRow } from 'pg';
import type { RequestContext } from '../../../../common/context/call-context';
import { ApplicationError } from '../../../../common/errors/runtime';
import type { ReadSession, Statement, TransactionRunner, WriteSession } from '../../../interfaces/transactional/session';

import type { SchemaMigration } from '../../../schema/schema-plan';
import { workNotification, type WorkQueue } from '../../../runtime/work-notifications';
import { readSqlBinding } from '../../../runtime/statements';
import { normalizeStorageTransactionFailure, storageTransactionRolledBack } from '../../../runtime/transaction-failure';
import { beginPostgresTransaction } from './schema-guard';

export { defineStatement } from '../../../runtime/statements';

type Kind = 'read' | 'lock' | 'write';

function createSession(client: PoolClient, rewrite: (sql: string) => string, signal?: AbortSignal, events?: Set<WorkQueue>) {
  let active = true;
  async function exec<P, R>(statement: Statement<Kind, P, R>, input: P, kind: Kind, suffix = '') {
    const binding = readSqlBinding(statement);
    if (!active || !binding || kind !== statement.kind) throw new Error('Invalid storage statement or inactive session');
    if (signal?.aborted) throw normalizeStorageTransactionFailure(signal.reason, 'work', true);
    const params = binding.params(input);
    try {
      const result = await client.query<QueryResultRow>(rewrite(binding.sql) + suffix, params);
      if (events && Object.is(statement, workNotification)) events.add(input as WorkQueue);
      return { rows: result.rows as R[], affectedRows: result.rowCount ?? 0 };
    } catch (error) {
      throw normalizeStorageTransactionFailure(error, 'work', signal?.aborted);
    }
  }
  const session: WriteSession & { invalidate(): void } = {
    invalidate() { active = false; },
    async query(statement, input) {
      return (await exec(statement, input, 'read')).rows;
    },
    async lockRows(statement, input, mode) {
      return (await exec(statement, input, 'lock', mode === 'exclusive' ? ' FOR UPDATE' : ' FOR SHARE')).rows;
    },
    execute(statement, input) {
      return exec(statement, input, 'write');
    },
    async executeMany(statement, inputs) {
      const rows = [];
      let affectedRows = 0;
      for (const input of inputs) {
        const result = await exec(statement, input, 'write');
        rows.push(...result.rows);
        affectedRows += result.affectedRows;
      }
      return { rows, affectedRows };
    },
  };
  return session;
}

export function createPostgresWireRunner<C extends RequestContext>(
  connectionString: string, schema?: readonly SchemaMigration[], rewrite: (sql: string) => string = sql => sql,
  publishLocal?: (queue: WorkQueue) => void,
): TransactionRunner<C> & { close(): Promise<void> } {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 2500, max: 12 });
  pool.on('error', () => {
    // pg has already removed the idle connection. An active call reports its own failure.
  });
  async function run<T>(context: C, readOnly: boolean, work: (session: WriteSession) => Promise<T>): Promise<T> {
    let client: PoolClient;
    try {
      context.signal?.throwIfAborted();
      client = await pool.connect();
    } catch (error) {
      throw normalizeStorageTransactionFailure(error, 'connect', context.signal?.aborted);
    }
    const events = !readOnly && publishLocal ? new Set<WorkQueue>() : undefined;
    const session = createSession(client, rewrite, context.signal, events);
    let phase: 'begin' | 'work' | 'commit' = 'begin';
    let broken = false;
    const markBroken = () => { broken = true; };
    // The pool handles socket errors only while a client is idle.
    client.on('error', markBroken);
    try {
      await beginPostgresTransaction(client, readOnly, schema);
      phase = 'work';
      const value = await work(session);
      if (context.signal?.aborted) throw normalizeStorageTransactionFailure(context.signal.reason, 'work', true);
      phase = 'commit';
      const result = await client.query('COMMIT');
      if (result.command !== 'COMMIT') throw storageTransactionRolledBack();
      if (events && publishLocal) for (const queue of events) publishLocal(queue);
      return value;
    } catch (error) {
      if (!broken) {
        try {
          await client.query('ROLLBACK');
        } catch {
          broken = true;
        }
      }
      if (phase === 'work' || error instanceof ApplicationError) throw error;
      const failure = normalizeStorageTransactionFailure(error, readOnly && phase === 'commit' ? 'work' : phase, context.signal?.aborted);
      if (failure.outcome === 'unknown') broken = true;
      throw failure;
    } finally {
      session.invalidate();
      client.release(broken);
      client.removeListener('error', markBroken);
    }
  }
  return {
    read<T>(context: C, work: (session: ReadSession) => Promise<T>) { return run(context, true, work); },
    transaction: (context, work) => run(context, false, work),
    close: () => pool.end(),
  };
}
