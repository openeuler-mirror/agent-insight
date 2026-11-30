import type { Statement } from './storage-interfaces/transaction-session';

type Kind = 'read' | 'lock' | 'write';
interface SqlBinding {
  sql: string;
  params(input: unknown): unknown[];
}

const bindings = new WeakMap<object, SqlBinding>();

export function defineStatement<K extends Kind, Input, Row>(
  kind: K, name: string, sql: string, params: (input: Input) => unknown[],
): Statement<K, Input, Row> {
  const statement = Object.freeze({ kind, name });
  bindings.set(statement, { sql, params: value => params(value as Input) });
  return statement as Statement<K, Input, Row>;
}

export function readSqlBinding(statement: Statement<Kind, unknown, unknown>): SqlBinding | undefined {
  return bindings.get(statement);
}
