import type { Statement } from '../interfaces/transactional/session';

type Kind = 'read' | 'lock' | 'write';
interface MariaStatement {
  sql?: string;
  /** One-based parameters bound to UTC DATETIME columns. Text fields retain their original spelling. */
  utcParams?: readonly number[];
  /** Reserve this key for the transaction and insert its receipt immediately before commit. */
  deferredReceiptKey?: readonly number[];
  onDuplicate?: string;
}
interface SqlBinding {
  maria?: MariaStatement;
  sql: string;
  params(input: unknown): unknown[];
}

const bindings = new WeakMap<object, SqlBinding>();

export function defineStatement<K extends Kind, Input, Row>(
  kind: K, name: string, sql: string, params: (input: Input) => unknown[], maria?: MariaStatement,
): Statement<K, Input, Row> {
  const statement = Object.freeze({ kind, name });
  bindings.set(statement, { sql, maria, params: value => params(value as Input) });
  return statement as Statement<K, Input, Row>;
}

export function readSqlBinding(statement: Statement<Kind, unknown, unknown>): SqlBinding | undefined {
  return bindings.get(statement);
}
