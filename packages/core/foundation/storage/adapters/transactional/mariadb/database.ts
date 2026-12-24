import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createConnection, type Connection, type PoolConfig } from 'mariadb';
import { assertSchemaHistory, transactionalUpgrade, type SchemaMigration } from '../../../schema/schema-plan';
import { claimProcedureMigration, codingDemoMigration, mariaMigrationPlan, verifyMariaBaseline } from './baseline';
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

const legacyGuard = 'agent_insight_schema_guard';
const pendingVersion = '!migration-in-progress';
const history = 'agent_insight_schema_migrations';
function supportedServer(con: Connection) {
  const version = /^(?:5\.5\.5-)?(\d+)\.(\d+)\..*MariaDB/i.exec(con.serverVersion());
  return !!version && Number(version[1]) * 100 + Number(version[2]) >= 1104;
}

export async function checkMariaSchema(con: Connection, plan: readonly SchemaMigration[], lock = false) {
  if (!supportedServer(con)) throw storageSchemaIncompatible();
  let applied;
  try {
    // Writers hold the first immutable history row until commit. The migrator drains them before DDL.
    if (lock && plan.length) await con.query('SELECT version FROM ' + history + ' WHERE version=? LOCK IN SHARE MODE', [plan[0].version]);
    applied = await con.query('SELECT version,checksum FROM ' + history + ' ORDER BY version');
  } catch (error) {
    if ((error as { errno?: number }).errno === 1146) throw storageSchemaIncompatible();
    throw error;
  }
  if (applied.length !== plan.length) throw storageSchemaIncompatible();
  try {
    assertSchemaHistory(applied, plan);
  } catch (error) {
    throw storageSchemaIncompatible(error);
  }
}

const claimTriggers = [
  ['platform_local_accounts', 'platform_local_accounts_single_admin'],
  ['evaluation_configuration_parses', 'evaluation_configuration_parses_active'],
  ['evaluation_experiment_retries', 'evaluation_experiment_retry_active'],
  ['evaluation_task_jobs', 'evaluation_task_jobs_serial_active'],
].flatMap(([tableName, prefix]) => ['INSERT', 'UPDATE', 'DELETE'].map(event => ({
  name: prefix + '_' + event.toLowerCase(), tableName, event,
}))).concat({
  name: 'evaluation_configuration_parses_parent_delete', tableName: 'evaluation_configurations', event: 'DELETE',
});

export async function checkMariaReadiness(con: Connection, plan: readonly SchemaMigration[]) {
  await checkMariaSchema(con, plan);
  if (!plan.some(step => step.version === claimProcedureMigration)) return;
  const rows = await con.query(`SELECT 1 FROM information_schema.ROUTINES
    WHERE ROUTINE_SCHEMA=BINARY DATABASE() AND ROUTINE_TYPE='PROCEDURE' AND ROUTINE_NAME='agent_insight_change_claim'`);
  if (!rows.length) throw storageSchemaIncompatible(new Error('Missing MariaDB procedure agent_insight_change_claim'));

  const triggers = await con.query<{ name: string; tableName: string; event: string }[]>(`
    SELECT TRIGGER_NAME AS name, EVENT_OBJECT_TABLE AS tableName, EVENT_MANIPULATION AS event
    FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=BINARY DATABASE() AND ACTION_TIMING='AFTER'`);
  const expectedTriggers = plan.some(step => step.version === codingDemoMigration)
    ? claimTriggers.concat(['INSERT', 'UPDATE', 'DELETE'].map(event => ({
      name: 'coding_demo_current_session_' + event.toLowerCase(), tableName: 'coding_demo_sessions', event,
    })))
    : claimTriggers;
  const missing = expectedTriggers.filter(expected => !triggers.some(actual =>
    actual.name === expected.name && actual.tableName === expected.tableName && actual.event === expected.event));
  if (missing.length) throw storageSchemaIncompatible(new Error('Missing MariaDB triggers: ' + missing.map(t => t.name).join(', ')));
}

function migrationStatements(sql: string): string[] {
  let delimiter = ';';
  const statements: string[] = [];
  let lines: string[] = [];
  for (const line of sql.split(/\r?\n/)) {
    const directive = /^DELIMITER (\S+)\s*$/.exec(line);
    if (directive && !lines.some(part => part.trim())) {
      delimiter = directive[1];
      lines = [];
      continue;
    }
    lines.push(line);
    if (line.trimEnd().endsWith(delimiter)) {
      statements.push(lines.join('\n').trim().slice(0, -delimiter.length));
      lines = [];
    }
  }
  if (lines.some(line => line.trim())) statements.push(lines.join('\n').trim());
  return statements;
}

export async function migrateMaria(dsn: string, shared: readonly SchemaMigration[], native: readonly SchemaMigration[]) {
  // Resolve the entire plan before creating the history table or setting a write fence.
  const { plan, bootstrap, baseline } = mariaMigrationPlan(shared, native);
  await applyMariaPlan(dsn, plan, { bootstrap, baseline });
}

// For standalone, already-native schemas (including pre-adoption MariaDB databases).
export function migrateMariaNative(dsn: string, native: readonly SchemaMigration[]) {
  return applyMariaPlan(dsn, native);
}

async function applyMariaPlan(dsn: string, plan: readonly SchemaMigration[], adoption?: {
  bootstrap: readonly SchemaMigration[];
  baseline: readonly SchemaMigration[];
}) {
  const { bootstrap, baseline } = adoption ?? {};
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
    const names = new Set(tables.map((t: { name: string }) => t.name));
    if (names.size && !names.has(history)) throw new Error('MariaDB target must be an empty or managed database');
    await con.query('CREATE TABLE IF NOT EXISTS ' + history +
      ' (version VARCHAR(160) PRIMARY KEY, checksum CHAR(64) NOT NULL) ENGINE=InnoDB');
    const applied = await con.query('SELECT version,checksum FROM ' + history + ' ORDER BY version');
    let legacy = names.has(legacyGuard);
    if (legacy) {
      const [row] = await con.query('SELECT pending FROM ' + legacyGuard + ' WHERE id=1');
      if (!row || row.pending !== null) throw new Error('Interrupted MariaDB migration: restore the verified backup');
    }
    if (applied.some((r: { version: string }) => r.version === pendingVersion))
      throw new Error('Interrupted MariaDB migration: restore the verified backup');
    if (!applied.length && [...names].some(name => name !== history && name !== legacyGuard))
      throw new Error('MariaDB target contains tables without migration history');
    async function upgrade(target: readonly SchemaMigration[], pending: readonly SchemaMigration[],
      renames: ReturnType<typeof transactionalUpgrade>['renames'] = []) {
      // A previously upgraded database may only need to retire its old migration guard.
      for (const migration of pending.length ? pending : legacy ? [undefined] : []) {
        const statements = migrationStatements(migration?.sql ?? '');
        await con.beginTransaction();
        if (legacy) await con.query('UPDATE ' + legacyGuard + ' SET pending=? WHERE id=1', [migration?.version ?? pendingVersion]);
        if (target.length) await con.query('SELECT version FROM ' + history + ' WHERE version=? FOR UPDATE', [target[0].version]);
        // Preconditions run under the write fence, before any DDL or committed pending marker.
        while (statements[0]?.startsWith('IF EXISTS (')) await con.query(statements.shift()!);
        await con.query('INSERT INTO ' + history + '(version,checksum) VALUES (?,?)', [pendingVersion, 'pending']);
        await con.commit();
        if (legacy) {
          await con.query('DROP TABLE ' + legacyGuard);
          legacy = false;
        }
        for (const sql of statements) await con.query(sql);
        await con.beginTransaction();
        // Publish the corrected history with the missing migration, behind the existing DDL fence.
        if (migration === pending[0]) {
          for (const { version, checksum, to } of renames) {
            const result = await con.query('UPDATE ' + history + ' SET version=? WHERE version=? AND checksum=?', [to, version, checksum]);
            if (result.affectedRows !== 1) throw new Error('MariaDB migration history changed during upgrade');
          }
        }
        if (migration) await con.query('INSERT INTO ' + history + '(version,checksum) VALUES (?,?)', [migration.version, migration.checksum]);
        await con.query('DELETE FROM ' + history + ' WHERE version=?', [pendingVersion]);
        await con.commit();
      }
    }
    if (bootstrap && baseline && (!applied.length || applied[0].version === bootstrap[0].version)) {
      assertSchemaHistory(applied, bootstrap);
      await upgrade(bootstrap, bootstrap.slice(applied.length));
      await con.beginTransaction();
      await con.query('SELECT version FROM ' + history + ' WHERE version=? FOR UPDATE', [bootstrap[0].version]);
      await verifyMariaBaseline(con);
      // The verified vendor bootstrap is a baseline, not a replay of historical PostgreSQL SQL.
      await con.query('DELETE FROM ' + history);
      await con.batch('INSERT INTO ' + history + '(version,checksum) VALUES (?,?)', baseline.map(step => [step.version, step.checksum]));
      await con.commit();
      await upgrade(plan, plan.slice(baseline.length));
    } else {
      const { pending, renames } = transactionalUpgrade(applied, plan);
      await upgrade(plan, pending, renames);
    }
  } finally {
    await con.end();
  }
}
