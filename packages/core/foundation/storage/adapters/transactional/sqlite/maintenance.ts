import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { transactionalUpgrade, type SchemaMigration } from '../../../schema/schema-plan';
import { migrationTable, openSqlite, sqliteSchemaHistory } from './database';

export async function migrateSqlite(filename: string, plan: readonly SchemaMigration[]): Promise<void> {
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  closeSync(openSync(filename, 'a', 0o600));
  const db = openSqlite(filename);
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    try {
      const historyTable = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?").get(migrationTable);
      if (!historyTable && db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()) {
        throw new Error('SQLite file contains an unmanaged schema. Use a new platform database or import legacy data separately.');
      }
      db.exec(`CREATE TABLE IF NOT EXISTS ${migrationTable} (version TEXT PRIMARY KEY, checksum TEXT NOT NULL)`);
      const history = sqliteSchemaHistory(db);
      const { renames, pending } = transactionalUpgrade(history, plan);
      for (const { version, checksum, to } of renames) {
        const result = db.prepare(`UPDATE ${migrationTable} SET version=? WHERE version=? AND checksum=?`).run(to, version, checksum);
        if (result.changes !== 1) throw new Error('SQLite migration history changed during upgrade');
      }
      const insert = db.prepare(`INSERT INTO ${migrationTable} (version, checksum) VALUES (?, ?)`);
      for (const migration of pending) {
        db.exec(migration.sql);
        insert.run(migration.version, migration.checksum);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}
