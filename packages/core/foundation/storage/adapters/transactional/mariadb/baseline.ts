import { createHash } from 'node:crypto';
import type { Connection } from 'mariadb';
import type { SchemaMigration } from '../../../schema/schema-plan';

// The physical bootstrap implements the shared migrations through 065. Both digests below
// come from the PostgreSQL reference at that revision. New shared migrations run normally.
const lastBaselineVersion = '065-diagnosis-execution-index.sql';
const sourceDigest = 'bad9ee3a49767142606b14973ae43a32200c7cecc5f86a56d4d4a39fb38109e1';
const catalogDigest = '6e8ce7c220b92c4feb9e434eb3c49c6bbd949933b3f0de3bee9f666f14fffd4b';
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function sharedBaseline(plan: readonly SchemaMigration[]) {
  const end = plan.findIndex(step => step.version === lastBaselineVersion);
  const prefix = plan.slice(0, end + 1);
  if (end < 0 || digest(prefix.map(step => [step.version, step.checksum])) !== sourceDigest)
    throw new Error('MariaDB bootstrap does not match the shared migration source');
  return prefix;
}

export async function verifyMariaBaseline(con: Connection) {
  const rows = await con.query(`SELECT c.TABLE_NAME AS tbl,c.COLUMN_NAME AS col,c.IS_NULLABLE AS nullable,IF(s.SUB_PART IS NULL,s.SEQ_IN_INDEX,-1) AS key_position
    FROM information_schema.COLUMNS c JOIN information_schema.TABLES t
      ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME
    LEFT JOIN information_schema.STATISTICS s ON s.TABLE_SCHEMA=c.TABLE_SCHEMA AND s.TABLE_NAME=c.TABLE_NAME
      AND s.COLUMN_NAME=c.COLUMN_NAME AND s.INDEX_NAME='PRIMARY'
    WHERE c.TABLE_SCHEMA=DATABASE() AND t.TABLE_TYPE='BASE TABLE'
    ORDER BY BINARY c.TABLE_NAME,c.ORDINAL_POSITION`);
  if (digest(rows.map((r: {tbl: string; col: string; nullable: string; key_position: number | null}) =>
    [r.tbl,r.col,r.nullable,Number(r.key_position)])) !== catalogDigest)
    throw new Error('MariaDB baseline table names, ordered columns, nullability or primary keys differ from the shared schema');
}
