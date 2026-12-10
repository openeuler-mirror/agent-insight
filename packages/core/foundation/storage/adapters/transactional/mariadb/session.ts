import { createHash } from 'node:crypto';
import { createPool, type PoolConnection } from 'mariadb';
import type { RequestContext } from '../../../../common/context/call-context';
import { ApplicationError } from '../../../../common/errors/runtime';
import { readSqlBinding } from '../../../runtime/statements';
import { normalizeStorageTransactionFailure } from '../../../runtime/transaction-failure';
import type { Statement, TransactionRunner, WriteSession } from '../../../interfaces/transactional/session';
import type { SchemaMigration } from '../../../schema/schema-plan';
import { workNotification, isWorkQueue, type WorkQueue, type WorkListener } from '../../../runtime/work-notifications';
import { mariaOptions, checkMariaReadiness, checkMariaSchema } from './database';
import { mariaStatement, mariaBound } from './dialect';
import { returningUpdate } from './returning';

type Row = Record<string, unknown>;
type Kind = 'read' | 'lock' | 'write';
function driverError(error: unknown, table?: string) {
  const e = error as { errno?: number; fatal?: boolean; code?: string; sqlMessage?: string };
  if (e.errno === 1062)
    return Object.assign(new Error('Duplicate key'), {
      code: '23505',
      constraint: e.sqlMessage?.includes("'PRIMARY'") ? table + '_pkey' : undefined,
    });
  if (e.errno === 1205 || e.errno === 1213)
    return Object.assign(new Error('Transaction lock conflict'), { code: e.errno === 1205 ? '55P03' : '40P01' });
  if (
    e.fatal ||
    ['ER_SOCKET_UNEXPECTED_CLOSE', 'ER_CONNECTION_ALREADY_CLOSED', 'ER_CMD_CONNECTION_CLOSED'].includes(e.code ?? '')
  )
    return Object.assign(new Error('Connection lost'), { code: '08006' });
  return error;
}

export function createMariaRunner<C extends RequestContext>(dsn: string, schema: readonly SchemaMigration[]) {
  const options = mariaOptions(dsn);
  const pool = createPool(options);
  const keys = new Map<string, string[]>();
  const listeners = new Set<WorkListener>();
  async function indexColumns(con: PoolConnection, table: string, index: string) {
    const cacheKey = table + ':' + index;
    let columns = keys.get(cacheKey);
    if (!columns) {
      const rows: { col: string }[] = await con.query(
        'SELECT COLUMN_NAME AS col FROM information_schema.STATISTICS WHERE table_schema=DATABASE() AND table_name=? AND index_name=? ORDER BY SEQ_IN_INDEX',
        [table, index],
      );
      columns = rows.map((row) => row.col);
      keys.set(cacheKey, columns);
    }
    return columns;
  }

  async function run<T>(context: C, writing: boolean, work: (s: WriteSession) => Promise<T>) {
    let con: PoolConnection | undefined;
    let phase: 'connect' | 'begin' | 'work' | 'commit' = 'connect';
    let failure: unknown;
    let active = true;
    const events = new Set<WorkQueue>();
    const heldLocks = new Set<string>();
    const deferred: (() => Promise<unknown>)[] = [];
    async function query(sql: string, values: unknown[], extra: unknown[] = []) {
      const bound = mariaBound(sql, values);
      return con!.execute(bound.text, [...bound.params, ...extra]);
    }
    async function exec<P, R>(statement: Statement<Kind, P, R>, input: P, kind: Kind, suffix = '') {
      if (!active || statement.kind !== kind || (!writing && kind !== 'read'))
        throw new Error('Invalid storage session');
      context.signal?.throwIfAborted();
      const binding = readSqlBinding(statement);
      if (!binding) throw new Error('Unknown storage statement');
      const values = binding.params(input);
      for (const position of binding.maria?.utcParams ?? []) {
        const value = values[position - 1];
        if (typeof value === 'string') {
          // The DATETIME wire representation carries no offset. Preserve fractional seconds for UTC input.
          values[position - 1] = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value)
            ? value.slice(0, -1).replace('T', ' ')
            : new Date(value);
        }
      }
      const sql = mariaStatement(binding.maria?.sql ?? binding.sql);
      const table = /(?:^|\) )UPDATE (\w+)(?: \w+)? SET/i.exec(sql)?.[1] ?? /\bINTO (\w+)/i.exec(sql)?.[1];
      try {
        if (Object.is(statement, workNotification)) {
          events.add(input as WorkQueue);
          return { rows: [] as R[], affectedRows: 0 };
        }
        if (binding.maria?.deferredReceiptKey) {
          const ids = binding.maria.deferredReceiptKey.map(position => values[position - 1]);
          const name = createHash('sha256').update(JSON.stringify([options.database, statement.name, ...ids])).digest('hex');
          const duplicate = () => Object.assign(new Error('Duplicate operation key'), { code: '23505' });
          if (heldLocks.has(name)) throw duplicate();
          const [row] = await con!.execute('SELECT GET_LOCK(?, 10) AS acquired', [name]);
          if (row.acquired !== 1) throw Object.assign(new Error('Reservation timed out'), { errno: 1205 });
          heldLocks.add(name);
          if ((await query(sql, values)).length) throw duplicate();
          deferred.push(() => query(mariaStatement(binding.sql), values));
          return { rows: [] as R[], affectedRows: 1 };
        }
        const updateRows = async (sql: string, table: string) => {
          const pk = await indexColumns(con!, table, 'PRIMARY');
          const plan = returningUpdate(sql, pk);
          const picked: Row[] = await query(plan.select, values);
          const rows: R[] = [];
          for (const row of picked) {
            const key = pk.map((k) => row[k]);
            await query(plan.update, values, key);
            rows.push(...(await query(plan.read, values, key)));
          }
          return { rows, affectedRows: picked.length };
        };
        if (kind === 'write' && /^(UPDATE|WITH) /i.test(sql) && / RETURNING /i.test(sql) && table)
          return await updateRows(sql, table);
        const ignoreConflict = / ON CONFLICT(?:\s*\(([^)]*)\))? DO NOTHING/i;
        const ignore = ignoreConflict.exec(sql);
        let result;
        try {
          result = await query(sql.replace(ignoreConflict, '') + suffix, values);
        } catch (error) {
          if (binding.maria?.onDuplicate && (error as { errno?: number }).errno === 1062 && table) {
            const update = mariaStatement(binding.maria.onDuplicate);
            if (/ RETURNING /i.test(update)) return await updateRows(update, table);
            const result = await query(update, values);
            return { rows: [] as R[], affectedRows: Number(result.affectedRows) };
          }
          if (!ignore || (error as { errno?: number }).errno !== 1062) throw error;
          if (ignore[1]) {
            const index = /for key '([^']+)'$/i
              .exec((error as { sqlMessage?: string }).sqlMessage ?? '')?.[1]
              ?.split('.')
              .at(-1);
            if (!table || !index) throw error;
            const columns = await indexColumns(con!, table, index);
            const target = ignore[1].split(',').map((column) => column.trim());
            if (columns.length !== target.length || !columns.every((column) => target.includes(column))) throw error;
          }
          return { rows: [] as R[], affectedRows: 0 };
        }
        return Array.isArray(result)
          ? { rows: result as R[], affectedRows: result.length }
          : { rows: [] as R[], affectedRows: Number(result.affectedRows) };
      } catch (error) {
        failure = normalizeStorageTransactionFailure(driverError(error, table), 'work', context.signal?.aborted);
        throw failure;
      }
    }
    const session: WriteSession = {
      query: async (s, p) => (await exec(s, p, 'read')).rows,
      lockRows: async (s, p, mode) =>
        (await exec(s, p, 'lock', mode === 'shared' ? ' LOCK IN SHARE MODE' : ' FOR UPDATE')).rows,
      execute: (s, p) => exec(s, p, 'write'),
      async executeMany(s, inputs) {
        const results = [];
        let affectedRows = 0;
        for (const p of inputs) {
          const r = await exec(s, p, 'write');
          results.push(...r.rows);
          affectedRows += r.affectedRows;
        }
        return { rows: results, affectedRows };
      },
    };
    try {
      context.signal?.throwIfAborted();
      con = await pool.getConnection();
      phase = 'begin';
      await con.query('SET TRANSACTION ISOLATION LEVEL ' + (writing ? 'READ COMMITTED' : 'REPEATABLE READ'));
      await con.query(writing ? 'START TRANSACTION' : 'START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT');
      await checkMariaSchema(con, schema, writing);
      phase = 'work';
      const result = await work(session);
      if (failure) throw failure;
      active = false;
      try {
        for (const runDeferred of deferred) await runDeferred();
        for (const queue of [...events].sort())
          await con.execute(
            `INSERT INTO platform_setting_documents (project_id,owner_id,setting_key,payload_json)
              VALUES (':storage','work-notifications',?,'1')
              ON DUPLICATE KEY UPDATE payload_json=CAST(payload_json AS UNSIGNED)+1`,
            [queue],
          );
      } catch (error) {
        throw normalizeStorageTransactionFailure(driverError(error), 'work', context.signal?.aborted);
      }
      context.signal?.throwIfAborted();
      phase = 'commit';
      await con.commit();
      for (const name of events)
        for (const listener of listeners)
          queueMicrotask(() => {
            if (!listeners.has(listener)) return;
            try {
              listener.wake(name);
            } catch (e) {
              listener.onError(e);
            }
          });
      return result;
    } catch (error) {
      if (con)
        try {
          await con.rollback();
        } catch {
          con.destroy();
          con = undefined;
        }
      if (error instanceof ApplicationError || (phase === 'work' && !context.signal?.aborted)) throw error;
      const normalized = normalizeStorageTransactionFailure(
        driverError(error),
        phase === 'commit' && !writing ? 'work' : phase,
        context.signal?.aborted,
      );
      if (normalized.outcome === 'unknown') {
        con?.destroy();
        con = undefined;
      }
      throw normalized;
    } finally {
      active = false;
      if (con && heldLocks.size) {
        try {
          for (const name of heldLocks) await con.execute('SELECT RELEASE_LOCK(?)', [name]);
        } catch {
          con.destroy();
          con = undefined;
        }
      }
      await con?.release();
    }
  }
  const runner: TransactionRunner<C> & { close(): Promise<void> } = {
    close: () => pool.end(),
    read: (c, w) => run(c, false, w),
    transaction: (c, w) => run(c, true, w),
  };
  return {
    store: {
      runner,
      async check() {
        const con = await pool.getConnection();
        try {
          await checkMariaReadiness(con, schema);
        } finally {
          await con.release();
        }
      },
      listenForWork(listener: WorkListener) {
        listeners.add(listener);
        const versions = new Map<string, string>();
        let closed = false;
        let polling: Promise<void> | undefined;
        async function poll() {
          try {
            const rows: { queue_name: string; revision: string }[] = await pool.query(
              `SELECT setting_key AS queue_name,payload_json AS revision FROM platform_setting_documents
                WHERE project_id=':storage' AND owner_id='work-notifications'`,
            );
            for (const row of rows)
              if (!closed && isWorkQueue(row.queue_name) && versions.get(row.queue_name) !== row.revision) {
                versions.set(row.queue_name, row.revision);
                listener.wake(row.queue_name);
              }
          } catch (e) {
            if (!closed) listener.onError(e);
          }
        }
        listener.subscribed();
        const timer = setInterval(() => {
          polling ??= poll().finally(() => {
            polling = undefined;
          });
        }, 500);
        timer.unref();
        return {
          async close() {
            closed = true;
            clearInterval(timer);
            listeners.delete(listener);
            await polling;
          },
        };
      },
    },
    close: () => pool.end(),
  };
}
