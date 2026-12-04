import type { QueryResult } from 'pg';
import type { AppliedMigration, SchemaMigration } from '../../../schema/schema-plan';
import { assertSchemaHistory } from '../../../schema/schema-plan';
import { storageSchemaIncompatible } from '../../../runtime/transaction-failure';

interface SchemaConnection {
  query(sql: string, parameters?: unknown[]): Promise<QueryResult>;
}

export const schemaMigrationLock = '527883216032051713';
export const migrationTable = 'agent_insight_schema_migrations';

export async function readSchemaHistory(connection: SchemaConnection): Promise<AppliedMigration[]> {
  const result = await connection.query(`SELECT version, checksum FROM ${migrationTable} ORDER BY version`);
  return result.rows.map(({ version, checksum }) => ({ version: String(version), checksum: String(checksum) }));
}

export async function requireSchema(connection: SchemaConnection, plan: readonly SchemaMigration[]): Promise<void> {
  let applied: AppliedMigration[];
  try {
    applied = await readSchemaHistory(connection);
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

export async function lockSchemaForWrite(connection: SchemaConnection) {
  await connection.query('SELECT pg_advisory_xact_lock_shared($1::bigint)', [schemaMigrationLock]);
}
