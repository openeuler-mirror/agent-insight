import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createConnection, type Connection, type PoolConfig } from 'mariadb';
import { assertSchemaHistory, type SchemaMigration } from '../../../schema/schema-plan';
import { storageSchemaIncompatible } from '../../../runtime/transaction-failure';

export function mariaOptions(dsn: string): PoolConfig {
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    throw new Error('Invalid MARIADB_URL');
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  const params = url.searchParams;
  const mode = params.get('sslmode') ?? 'verify-full';
  const ca = params.get('sslrootcert');
  const timeout = Number(params.get('connect_timeout') ?? 10);
  if (
    url.protocol !== 'mariadb:' ||
    !url.username ||
    !url.password ||
    !url.hostname ||
    url.hash ||
    !/^[\w][\w$-]{0,63}$/.test(database) ||
    /^(mysql|sys|information_schema|performance_schema|test)$/i.test(database) ||
    !['verify-full', 'disable'].includes(mode) ||
    (ca && mode === 'disable') ||
    !Number.isInteger(timeout) ||
    timeout < 1 ||
    timeout > 60 ||
    url.port === '0' ||
    [...params.keys()].some(
      (k) => !['sslmode', 'sslrootcert', 'connect_timeout'].includes(k) || params.getAll(k).length !== 1,
    )
  ) {
    throw new Error('Invalid MARIADB_URL');
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    ssl: mode === 'disable' ? false : { rejectUnauthorized: true, ...(ca ? { ca: readFileSync(ca) } : {}) },
    charset: 'utf8mb4',
    timezone: '+00:00',
    connectionLimit: 12,
    acquireTimeout: 5000,
    connectTimeout: timeout * 1000,
    foundRows: true,
    multipleStatements: false,
    autoJsonMap: true,
    dateStrings: true,
    // Isolate the platform's native SQL and assignment semantics from server compatibility modes.
    initSql: [
      `SET SESSION sql_mode=CONCAT_WS(',', NULLIF(TRIM(BOTH ',' FROM
      REPLACE(REPLACE(REPLACE(CONCAT(',',@@SESSION.sql_mode,','),',ORACLE,',','),',SIMULTANEOUS_ASSIGNMENT,',','),',EMPTY_STRING_IS_NULL,',',')), ''), 'STRICT_ALL_TABLES')`,
      'SET SESSION max_sort_length=GREATEST(@@SESSION.max_sort_length,4096)',
    ],
    typeCast(field, next) {
      const value = next();
      if (value == null) return null;
      if (field.type === 'DATETIME' || field.type === 'TIMESTAMP')
        return new Date(String(value).replace(' ', 'T') + 'Z');
      if (field.type === 'BIGINT') return String(value);
      if (field.type === 'TINY' && field.columnLength === 1) {
        return Boolean(value);
      }
      return value;
    },
  };
}

const guard = 'agent_insight_schema_guard';
const history = 'agent_insight_schema_migrations';
function supportedServer(con: Connection) {
  const version = /^(?:5\.5\.5-)?(\d+)\.(\d+)\..*MariaDB/i.exec(con.serverVersion());
  return !!version && Number(version[1]) * 100 + Number(version[2]) >= 1104;
}

export async function checkMariaSchema(con: Connection, plan: readonly SchemaMigration[], lock = false) {
  if (!supportedServer(con)) throw storageSchemaIncompatible();
  let applied;
  let guardRow;
  try {
    [guardRow] = await con.query('SELECT pending FROM ' + guard + ' WHERE id=1' + (lock ? ' LOCK IN SHARE MODE' : ''));
    applied = await con.query('SELECT version,checksum FROM ' + history + ' ORDER BY version');
  } catch (error) {
    if ((error as { errno?: number }).errno === 1146) throw storageSchemaIncompatible();
    throw error;
  }
  if (!guardRow || guardRow.pending !== null || applied.length !== plan.length) throw storageSchemaIncompatible();
  try {
    assertSchemaHistory(applied, plan);
  } catch (error) {
    throw storageSchemaIncompatible(error);
  }
}

export async function migrateMaria(dsn: string, plan: readonly SchemaMigration[]) {
  const options = mariaOptions(dsn);
  const con = await createConnection(options);
  const key = 'agent-insight:' + createHash('sha256').update(String(options.database)).digest('hex').slice(0, 40);
  try {
    if (!supportedServer(con)) throw new Error('MariaDB 11.4 or newer is required');
    const [server] = await con.query(
      'SELECT GET_LOCK(?,20) AS acquired, @@global.log_bin AND @@session.sql_log_bin AS logging, @@session.binlog_format AS format',
      [key],
    );
    if (!server.acquired) throw new Error('MariaDB migration lock timed out');
    if (server.logging && server.format === 'STATEMENT')
      throw new Error('MariaDB READ COMMITTED transactions require ROW or MIXED binary logging');
    const tables = await con.query(
      'SELECT TABLE_NAME AS name FROM information_schema.tables WHERE table_schema=DATABASE()',
    );
    if (tables.length && !tables.some((t: { name: string }) => t.name === guard))
      throw new Error('MariaDB target must be an empty or managed database');
    await con.query(
      'CREATE TABLE IF NOT EXISTS ' + guard + ' (id INT PRIMARY KEY, pending VARCHAR(160)) ENGINE=InnoDB',
    );
    await con.query('INSERT INTO ' + guard + '(id) VALUES(1) ON DUPLICATE KEY UPDATE id=1');
    await con.query(
      'CREATE TABLE IF NOT EXISTS ' +
        history +
        ' (version VARCHAR(160) PRIMARY KEY, checksum CHAR(64) NOT NULL) ENGINE=InnoDB',
    );
    const applied = await con.query('SELECT version,checksum FROM ' + history + ' ORDER BY version');
    assertSchemaHistory(applied, plan);
    const [row] = await con.query('SELECT pending FROM ' + guard + ' WHERE id=1');
    if (row.pending !== null) throw new Error('Interrupted MariaDB migration: restore the verified backup');
    for (const migration of plan.slice(applied.length)) {
      // This committed update drains writers holding a shared guard before implicit DDL commits.
      await con.query('UPDATE ' + guard + ' SET pending=? WHERE id=1', [migration.version]);
      for (const sql of migration.sql
        .trim()
        .split(/;\s*(?:\r?\n|$)/)
        .filter((s) => s.trim()))
        await con.query(sql);
      await con.beginTransaction();
      await con.query('INSERT INTO ' + history + '(version,checksum) VALUES(?,?)', [
        migration.version,
        migration.checksum,
      ]);
      if (migration === plan.at(-1)) await con.query('UPDATE ' + guard + ' SET pending=NULL WHERE id=1');
      await con.commit();
    }
  } finally {
    await con.end();
  }
}
