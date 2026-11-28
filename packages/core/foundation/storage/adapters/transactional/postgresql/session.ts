import { Pool } from 'pg';
import type { PoolClient, QueryResultRow } from 'pg';
import type { RequestContext } from '../../../../common/context/call-context';
import type { ReadSession, Statement, TransactionRunner, WriteSession } from '../../../storage-interfaces/transaction-session';

type Kind = 'read' | 'lock' | 'write';
interface Binding {
  sql: string;
  params(input: unknown): unknown[];
}
const bindings = new WeakMap<object, Binding>();

export function defineStatement<K extends Kind, Input, Row>(kind: K, name: string, sql: string, params: (input: Input) => unknown[]): Statement<K, Input, Row> {
  const statement = Object.freeze({ kind, name });
  bindings.set(statement, { sql, params: value => params(value as Input) });
  return statement as Statement<K, Input, Row>;
}

function createSession(client: PoolClient) {
  let active = true;
  async function exec<P, R>(statement: Statement<Kind, P, R>, input: P, kind: Kind, suffix = '') {
    const binding = bindings.get(statement);
    if (!active || !binding || kind !== statement.kind) throw new Error('Invalid storage statement or inactive session');
    const result = await client.query<QueryResultRow>(binding.sql + suffix, binding.params(input));
    return { rows: result.rows as R[], affectedRows: result.rowCount ?? 0 };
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

export function createPostgresWireRunner<C extends RequestContext>(connectionString: string): TransactionRunner<C> & { close(): Promise<void> } {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 2500, max: 12 });
  pool.on('error', () => {
    // pg has already removed the idle connection. An active call reports its own failure.
  });
  async function run<T>(readonly: boolean, work: (session: WriteSession) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    const session = createSession(client);
    let broken = false;
    const markBroken = () => { broken = true; };
    // The pool handles socket errors only while a client is idle.
    client.on('error', markBroken);
    try {
      await client.query(readonly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      const value = await work(session);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      if (!broken) {
        try {
          await client.query('ROLLBACK');
        } catch {
          broken = true;
        }
      }
      throw error;
    } finally {
      session.invalidate();
      client.release(broken);
      client.removeListener('error', markBroken);
    }
  }
  return {
    read<T>(_context: C, work: (session: ReadSession) => Promise<T>) { return run(true, work); },
    transaction: (_context, work) => run(false, work),
    close: () => pool.end(),
  };
}
