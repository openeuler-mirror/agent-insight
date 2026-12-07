import type { QueryResult } from 'pg';
import type { AppliedMigration, SchemaMigration } from '../../../schema/schema-plan';
import { assertSchemaHistory } from '../../../schema/schema-plan';
import { storageSchemaIncompatible } from '../../../runtime/transaction-failure';

interface SchemaConnection {
  query(sql: string): Promise<QueryResult | QueryResult[]>;
}

export const schemaMigrationLock = '527883216032051713';
export const migrationTable = 'agent_insight_schema_migrations';
const historySql = `SELECT version, checksum FROM ${migrationTable} ORDER BY version`;

export async function readSchemaHistory(connection: SchemaConnection, transactionSql = ''): Promise<AppliedMigration[]> {
  const response = await connection.query(transactionSql + historySql);
  const result = Array.isArray(response) ? response.at(-1)! : response;
  return result.rows.map(({ version, checksum }) => ({ version: String(version), checksum: String(checksum) }));
}

export async function requireSchema(connection: SchemaConnection, plan: readonly SchemaMigration[], transactionSql = ''): Promise<void> {
  let applied: AppliedMigration[];
  try {
    applied = await readSchemaHistory(connection, transactionSql);
  } catch (error) {
    const state = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    if (state !== '42P01' && state !== '42703') throw error;
    throw storageSchemaIncompatible(error);
  }
  try {
    assertSchemaHistory(applied, plan);
    if (applied.length !== plan.length) throw new Error('Storage schema migration is incomplete');
  } catch (error) {
    throw storageSchemaIncompatible(error);
  }
}

export async function beginPostgresTransaction(connection: SchemaConnection, readOnly: boolean, plan?: readonly SchemaMigration[]) {
  const begin = readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN';
  if (!plan) {
    await connection.query(begin);
    return;
  }
  // Separate statements keep the history read after lock acquisition in the same protocol message.
  const lock = readOnly ? '' : `SELECT pg_advisory_xact_lock_shared(${schemaMigrationLock}::bigint); `;
  await requireSchema(connection, plan, `${begin}; ${lock}`);
}
