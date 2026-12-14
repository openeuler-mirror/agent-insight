import { resolve } from 'node:path';
import { Client } from 'pg';
import { createConnection } from 'mariadb';
import { required } from '../apps/server/src/bootstrap/config';
import { mariaOptions } from '../packages/core/foundation/storage/adapters/transactional/mariadb/database';
import { readSchemaPlan } from '../packages/core/foundation/storage/schema/schema-plan';

type Column = { table_name: string; column_name: string; is_nullable: string };
type History = { version: string; checksum: string };
type KeyColumn = Pick<Column, 'table_name' | 'column_name'>;
type Catalog = { columns: Column[]; primaryKeys: KeyColumn[]; history: History[] };

const sharedPlan = readSchemaPlan(resolve(__dirname, '../packages/core/foundation/storage/schema/transactional/opengauss/upgrades'));
const historySql = 'SELECT version, checksum FROM agent_insight_schema_migrations ORDER BY version';

function columnSql(schema: string) {
  return `SELECT c.table_name, c.column_name, c.is_nullable
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = ${schema} AND t.table_type = 'BASE TABLE'
    ORDER BY c.table_name, c.ordinal_position`;
}

function primaryKeySql(schema: string) {
  return `SELECT k.table_name, k.column_name FROM information_schema.key_column_usage k
    JOIN information_schema.table_constraints t ON k.constraint_schema=t.constraint_schema
      AND k.table_name=t.table_name AND k.constraint_name=t.constraint_name
    WHERE t.constraint_type='PRIMARY KEY' AND k.table_schema=${schema}
    ORDER BY k.table_name,k.ordinal_position`;
}

async function postgresCatalog(dsn: string): Promise<Catalog> {
  const client = new Client({ connectionString: dsn, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const columns = (await client.query<Column>(columnSql('current_schema()'))).rows;
    const primaryKeys = (await client.query<KeyColumn>(primaryKeySql('current_schema()'))).rows;
    const history = (await client.query<History>(historySql)).rows;
    await client.query('COMMIT');
    return { columns, primaryKeys, history };
  } finally {
    await client.end();
  }
}

async function mariaCatalog(dsn: string): Promise<Catalog> {
  const client = await createConnection(mariaOptions(dsn));
  try {
    await client.query('START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT');
    const columns = await client.query<Column[]>(columnSql('DATABASE()'));
    const primaryKeys = await client.query<KeyColumn[]>(`SELECT TABLE_NAME AS table_name,
      IF(SUB_PART IS NULL,COLUMN_NAME,CONCAT(COLUMN_NAME,'(',SUB_PART,')')) AS column_name
      FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND INDEX_NAME='PRIMARY'
      ORDER BY TABLE_NAME,SEQ_IN_INDEX`);
    const history = await client.query<History[]>(historySql);
    await client.commit();
    return { columns, primaryKeys, history };
  } finally {
    await client.end();
  }
}

function groupColumns(rows: (KeyColumn & { is_nullable?: string })[]) {
  const tables = new Map<string, string[]>();
  for (const row of rows) {
    const fields = tables.get(row.table_name) ?? [];
    fields.push(row.column_name + (row.is_nullable === 'NO' ? ' NOT NULL' : ''));
    tables.set(row.table_name, fields);
  }
  return tables;
}

function compare(reference: Catalog, actual: Catalog) {
  const expected = groupColumns(reference.columns);
  const tables = groupColumns(actual.columns);
  const expectedKeys = groupColumns(reference.primaryKeys);
  const keys = groupColumns(actual.primaryKeys);
  const differences: string[] = [];
  for (const name of new Set([...expected.keys(), ...tables.keys()])) {
    const columns = tables.get(name);
    const base = expected.get(name);
    if (!base) differences.push('extra table: ' + name);
    else if (!columns) differences.push('missing table: ' + name);
    else if (columns.length !== base.length || columns.some((field, index) => field !== base[index])) {
      differences.push(`${name}: expected [${base.join(', ')}], found [${columns.join(', ')}]`);
    }
  }
  for (const [table] of expected) {
    const key = keys.get(table) ?? [];
    const base = expectedKeys.get(table) ?? [];
    if (tables.has(table) && (key.length !== base.length || key.some((name, i) => name !== base[i]))) {
      differences.push(`${table}: expected PRIMARY KEY (${base.join(', ')}), found (${key.join(', ')})`);
    }
  }
  if (actual.history.length !== sharedPlan.length || actual.history.some((row, i) =>
    row.version !== sharedPlan[i].version || row.checksum !== sharedPlan[i].checksum)) {
    differences.push('migration history differs from the shared SQL files');
  }
  return { tables: tables.size, columns: actual.columns.length, primaryKeys: keys.size, migrations: actual.history.length, differences };
}

async function main() {
  const pgUrl = required('POSTGRESQL_URL');
  const gaussUrl = required('OPENGAUSS_URL');
  const mariaUrl = required('MARIADB_URL');
  const [postgresql, opengauss, mariadb] = await Promise.all([
    postgresCatalog(pgUrl), postgresCatalog(gaussUrl), mariaCatalog(mariaUrl),
  ]);
  for (const [engine, catalog] of Object.entries({ postgresql, opengauss, mariadb })) {
    const result = compare(postgresql, catalog);
    console.log(JSON.stringify({ engine, ...result }));
    if (result.differences.length) process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'CONFIG_OR_QUERY_ERROR';
  console.error('Schema comparison failed (' + code + '). Check database URLs, read permissions and migration history.');
  process.exitCode = 2;
});
