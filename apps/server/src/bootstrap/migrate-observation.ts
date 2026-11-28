import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { createClickHouseHttp } from '../../../../packages/core/foundation/storage/adapters/analytical/clickhouse/http';
import { databaseConfig } from './config';

async function migrate() {
  const config = databaseConfig();
  const root = resolve(__dirname, '../../../../packages/core/foundation/storage/schema');
  const transactionalUpgrades = ['001-observation.sql', '002-evaluation-datasets.sql', '003-trace-evidence.sql', '005-experiments.sql'];
  const ddl = await Promise.all(transactionalUpgrades.map(name =>
    readFile(resolve(root, 'transactional/opengauss/upgrades', name), 'utf8')));
  const pg = new Client({ connectionString: config.databaseUrl, connectionTimeoutMillis: 3000 });
  await pg.connect();
  try {
    await pg.query('BEGIN');
    try {
      for (const migration of ddl) await pg.query(migration);
      await pg.query('COMMIT');
    } catch (error) {
      await pg.query('ROLLBACK');
      throw error;
    }
  } finally {
    await pg.end();
  }
  const admin = createClickHouseHttp(config.clickhouseUrl, 'default', config.clickhouseCredentials);
  await admin.execute('CREATE DATABASE IF NOT EXISTS ' + config.clickhouseDatabase);
  const analytical = createClickHouseHttp(config.clickhouseUrl, config.clickhouseDatabase, config.clickhouseCredentials);
  await analytical.execute(await readFile(resolve(root, 'analytical/clickhouse/upgrades/001-observation.sql'), 'utf8'));
}

migrate().catch(error => {
  console.error('Observation migration failed:', error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
});
