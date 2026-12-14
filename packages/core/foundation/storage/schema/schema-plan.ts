import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface SchemaMigration {
  readonly version: string;
  readonly checksum: string;
  readonly sql: string;
}

export type AppliedMigration = Omit<SchemaMigration, 'sql'>;

export function readSchemaPlan(directory: string): readonly SchemaMigration[] {
  const files = readdirSync(directory).filter(file => file.endsWith('.sql')).sort();
  const versions = files.map(file => /^\d{3}-[a-z0-9-]+\.sql$/.test(file) ? file.slice(0, 3) : undefined);
  if (!files.length || versions.includes(undefined) || new Set(versions).size !== files.length) {
    throw new Error('Invalid storage migration file names');
  }
  return files.map(version => {
    const sql = readFileSync(join(directory, version), 'utf8');
    return { version, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  });
}

export function assertSchemaHistory(applied: readonly AppliedMigration[], required: readonly SchemaMigration[]): void {
  if (applied.length > required.length || applied.some((entry, index) =>
    entry.version !== required[index].version || entry.checksum !== required[index].checksum)) {
    throw new Error('Storage schema migration history does not match the supported prefix');
  }
}
