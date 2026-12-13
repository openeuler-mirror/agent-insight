import type { AnalyticalQueryClient } from '../../../interfaces/analytical/store';
import type { AppliedMigration, SchemaMigration } from '../../../schema/schema-plan';
import { assertSchemaHistory } from '../../../schema/schema-plan';
import { createClickHouseHttp } from './http';

interface Options {
  readonly origin: string;
  readonly database: string;
  readonly credentials?: { user: string; password: string };
  readonly schema: readonly SchemaMigration[];
}

const migrationTable = 'agent_insight_schema_migrations';

async function readHistory(client: AnalyticalQueryClient): Promise<AppliedMigration[]> {
  const data = await client.execute(`SELECT DISTINCT version, checksum FROM ${migrationTable} ORDER BY version FORMAT JSONEachRow`);
  return data.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as AppliedMigration);
}

export async function requireClickHouseSchema(client: AnalyticalQueryClient, plan: readonly SchemaMigration[]) {
  const applied = await readHistory(client);
  assertSchemaHistory(applied, plan);
  if (applied.length !== plan.length) throw new Error('Analytical schema migration is incomplete');
}

export async function migrateClickHouse({ origin, database, credentials, schema }: Options) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(database)) throw new Error('Invalid analytical database name');
  await createClickHouseHttp(origin, 'default', credentials).execute('CREATE DATABASE IF NOT EXISTS ' + database);
  const client = createClickHouseHttp(origin, database, credentials);
  await client.execute(`CREATE TABLE IF NOT EXISTS ${migrationTable} (version String, checksum String)
    ENGINE MergeTree ORDER BY version`);
  const history = await readHistory(client);
  assertSchemaHistory(history, schema);
  for (const { version, checksum, sql } of schema.slice(history.length)) {
    await client.execute(sql);
    await client.execute(`INSERT INTO ${migrationTable} FORMAT JSONEachRow`, {}, [{ version, checksum }]);
  }
  await requireClickHouseSchema(client, schema);
}
