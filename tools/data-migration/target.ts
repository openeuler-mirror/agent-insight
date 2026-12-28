import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { Client } from 'pg';
import { createConnection } from 'mariadb';
import { type artifactConfig, databaseConfig } from '../../apps/server/src/bootstrap/config';
import { mariaOptions } from '../../packages/core/foundation/storage/adapters/transactional/mariadb/database';
import { createClickHouseHttp } from '../../packages/core/foundation/storage/adapters/analytical/clickhouse/http';

function endpoint(dsn: string, defaultPort: string) {
  const url = new URL(dsn);
  return { host: url.hostname, port: url.port || defaultPort };
}

async function transactionTarget(config: ReturnType<typeof databaseConfig>, mounts: string[]) {
  const db = config.transactional;
  if ('filename' in db && db.filename) {
    const filename = await realpath(resolve(db.filename));
    if (!mounts.some(p => filename === p || filename.startsWith(p + sep)))
      throw Error('SQLite database must be on a mount shared with the selected API');
    const sqlite = process.getBuiltinModule('node:sqlite') as { DatabaseSync: new (
      path: string, options: { readOnly: boolean }) => { prepare(s: string): { all(): unknown }; close(): void } } | undefined;
    if (!sqlite) throw Error('SQLite requires Node.js 22.13 or later');
    const conn = new sqlite.DatabaseSync(filename, { readOnly: true });
    try {
      conn.prepare('SELECT 1 FROM platform_local_accounts LIMIT 0').all();
      const info = await stat(filename, { bigint: true });
      return { adapter: 'sqlite', filename, device: String(info.dev), inode: String(info.ino) };
    } finally { conn.close(); }
  }
  if (!db.connectionString) throw Error('Missing transaction database URL');
  if (db.adapter === 'mariadb') {
    const conn = await createConnection(mariaOptions(db.connectionString));
    try {
      const [row] = await conn.query('SELECT DATABASE() db, @@hostname server, @@port serverPort, CAST(@@server_id AS CHAR) serverId');
      return { adapter: db.adapter, ...endpoint(db.connectionString, '3306'), database: row.db,
        server: row.server, serverPort: Number(row.serverPort), serverId: row.serverId };
    } finally { await conn.end(); }
  }
  const client = new Client({ connectionString: db.connectionString, connectionTimeoutMillis: 5000, query_timeout: 8000 });
  await client.connect();
  try {
    const { rows: [r] } = await client.query(`SELECT current_database() db, current_schema() AS schema_name,
      host(inet_server_addr()) address, inet_server_port() port, oid::text dbid,
      'platform_local_accounts'::regclass::oid::text accounts FROM pg_database WHERE datname=current_database()`);
    let clusterId: string | undefined;
    if (db.adapter === 'postgresql') {
      const { rows: [access] } = await client.query(`SELECT has_function_privilege(
        current_user, to_regprocedure('pg_catalog.pg_control_system()'), 'execute') AS allowed`);
      if (access.allowed) {
        const { rows: [cluster] } = await client.query('SELECT system_identifier::text id FROM pg_catalog.pg_control_system()');
        clusterId = cluster.id;
      }
    }
    return { adapter: db.adapter, ...endpoint(db.connectionString, '5432'), database: r.db, schema: r.schema_name,
      address: r.address, serverPort: r.port, databaseOid: r.dbid, accountsOid: r.accounts, clusterId };
  } finally { await client.end(); }
}

export async function inspectMigrationTarget(s3?: ReturnType<typeof artifactConfig>['artifactS3']) {
  const deployment = JSON.parse(process.env.WITTY_DEPLOYMENT!);
  const config = databaseConfig();
  const transactional = await transactionTarget(config, deployment.sharedMounts);
  const ch = createClickHouseHttp(config.clickhouseUrl, config.clickhouseDatabase, config.clickhouseCredentials);
  const row = JSON.parse(await ch.execute(`SELECT currentDatabase() AS db, hostName() AS server,
    toString(uuid) AS tableId FROM system.tables WHERE database=currentDatabase() AND name='observation_spans' FORMAT JSONEachRow`));
  const url = new URL(config.clickhouseUrl);
  const clickhouse = { ...endpoint(config.clickhouseUrl, url.protocol === 'https:' ? '443' : '80'),
    database: row.db, server: row.server, spansTableId: row.tableId };
  const artifacts = s3 && { bucket: s3.bucket, host: s3.endPoint, port: s3.port ?? (s3.useSSL ? 443 : 80), useSSL: s3.useSSL };
  const identity = { deployment, transactional, clickhouse, artifacts };
  const confirmation = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,32);
  return { ...identity, confirmation };
}
