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

// Only the migration runner can reconcile pre-release migration numbering.
// Runtime schema checks must still reject a database missing the session migration.
export function transactionalUpgrade(applied: readonly AppliedMigration[], plan: readonly SchemaMigration[]) {
  const index = plan.findIndex(step => step.version === '073-account-session-deadlines.sql');
  const oldReview = '073-trace-skill-reviews.sql';
  const review = plan[index + 3];
  if (index >= 0 && applied[index]?.version === oldReview && review?.version === '076-trace-skill-reviews.sql') {
    assertSchemaHistory(applied, [...plan.slice(0, index), { ...review, version: oldReview }]);
    return { renames: [{ ...applied[index], to: review.version }], pending: [...plan.slice(index, index + 3), ...plan.slice(index + 4)] };
  }
  const oldVersions = ['073-device-result-saved.sql', '074-experiment-trace-links.sql'];
  if (index >= 0 && applied[index]?.version === oldVersions[0] &&
      plan[index + 1]?.version === '074-device-result-saved.sql' &&
      plan[index + 2]?.version === '075-experiment-trace-links.sql') {
    const previous = plan.slice(index + 1, index + 3).map((step, i) => ({ ...step, version: oldVersions[i] }));
    assertSchemaHistory(applied, [...plan.slice(0, index), ...previous]);
    const renames = applied.slice(index).map((entry, i) => ({ ...entry, to: plan[index + 1 + i].version }));
    return { renames, pending: [plan[index], ...plan.slice(applied.length + 1)] };
  }
  assertSchemaHistory(applied, plan);
  return { renames: [], pending: plan.slice(applied.length) };
}
