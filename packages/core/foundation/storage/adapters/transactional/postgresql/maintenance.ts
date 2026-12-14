import { Client } from 'pg';
import type { SchemaMigration } from '../../../schema/schema-plan';
import { assertSchemaHistory } from '../../../schema/schema-plan';
import { migrationTable, readSchemaHistory, schemaMigrationLock } from './schema-guard';

export async function migratePostgres(
  connectionString: string, plan: readonly SchemaMigration[], migrateAnalytical: () => Promise<void>,
  migrationSql: (sql: string) => string = sql => sql,
): Promise<void> {
  const connection = new Client({ connectionString, connectionTimeoutMillis: 3000 });
  try {
    await connection.connect();
    await connection.query('SELECT pg_advisory_lock($1::bigint)', [schemaMigrationLock]);
    await connection.query('BEGIN');
    try {
      await connection.query(`CREATE TABLE IF NOT EXISTS ${migrationTable} (
        version varchar(160) PRIMARY KEY, checksum varchar(64) NOT NULL
      )`);
      const history = await readSchemaHistory(connection);
      assertSchemaHistory(history, plan);
      for (const migration of plan.slice(history.length)) {
        await connection.query(migrationSql(migration.sql));
        await connection.query(`INSERT INTO ${migrationTable} (version, checksum) VALUES ($1,$2)`,
          [migration.version, migration.checksum]);
      }
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    await migrateAnalytical();
  } finally {
    await connection.end();
  }
}
