import { storageSchemaIncompatible } from '../../../runtime/transaction-failure';
import { assertSchemaHistory, type AppliedMigration, type SchemaMigration } from '../../../schema/schema-plan';

export type SqliteValue = null | string | number | bigint | Uint8Array;
export type SqliteRow = Record<string, SqliteValue>;

interface SqliteStatement {
  all(bindings?: Record<string, SqliteValue>): SqliteRow[];
  get(...values: SqliteValue[]): SqliteRow | undefined;
  run(...values: SqliteValue[]): { changes: number | bigint };
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  function(name: string, fn: (...args: never[]) => SqliteValue): void;
  close(): void;
}

export function openSqlite(filename: string): SqliteDatabase {
  const sqlite = process.getBuiltinModule('node:sqlite') as { DatabaseSync: new (file: string) => SqliteDatabase } | undefined;
  if (!sqlite) throw new Error('SQLite deployment requires Node.js 22.13 or later with node:sqlite enabled.');
  const db = new sqlite.DatabaseSync(filename);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=150');
    db.function('storage_time', (offset: number) => new Date(Date.now() + offset).toISOString());
    db.function('storage_epoch_ms', () => Date.now());
    db.function('split_part', (value: string, separator: string, index: number) => value.split(separator)[index - 1] ?? '');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export const migrationTable = 'agent_insight_schema_migrations';

export function sqliteSchemaHistory(db: SqliteDatabase): AppliedMigration[] {
  return db.prepare(`SELECT version,checksum FROM ${migrationTable} ORDER BY version`).all()
    .map(row => ({ version: String(row.version), checksum: String(row.checksum) }));
}

export function assertCurrentSqliteSchema(db: SqliteDatabase, plan: readonly SchemaMigration[]) {
  try {
    const history = sqliteSchemaHistory(db);
    assertSchemaHistory(history, plan);
    if (history.length !== plan.length) throw new Error('Storage schema migration is incomplete');
  } catch (error) {
    throw storageSchemaIncompatible(error);
  }
}
