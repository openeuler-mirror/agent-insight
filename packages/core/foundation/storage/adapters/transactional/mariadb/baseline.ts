import { createHash } from 'node:crypto';
import type { Connection } from 'mariadb';
import type { SchemaMigration } from '../../../schema/schema-plan';

// The physical bootstrap implements the shared migrations through 065. Both digests below
// come from the PostgreSQL reference at that revision. Later versions must bind their MariaDB implementation separately.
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

// The history table always records the public checksum. A reviewed portable migration can
// specify "shared" here; a MariaDB override lives under the same filename in mariadb/upgrades.
export const claimProcedureMigration = '066-conditional-uniqueness.sql';
export const codingDemoMigration = '067-coding-demo.sql';
const implementations: Readonly<Record<string, { shared: string; maria: string }>> = {
  '071-custom-evaluator-skill-imports.sql': { shared: '4cc312319cd2f60630f791cb28578e19b76d286206e1634212ac01f5cf81150e', maria: 'shared' },
  '070-dataset-version-aliases.sql': { shared: 'b2903cdab29de1f393847b862b2362d4e5e33ddb087f4280a263f62525e149a9', maria: 'shared' },
  '069-dataset-reference-points.sql': { shared: 'f833d62b3cf254702b8a1e786d8761e33bd16723b24618dc9e8047a99ce9bce3', maria: '02bbb597bfb3c0c3a9597c574fde75aee57fa2fa1b0d33f49c5f2a68272a7454' },
  '068-ordinary-case-progress.sql': {
    shared: 'fcc09777d71291f6bae2d7f5c1c725edb4329270d82cbf82d21623e4ae36bba7',
    maria: 'a91550aaa5e5edcfcc9039f056467d05db60145266721450c1247ad32adc4ea7',
  },
  [claimProcedureMigration]: {
    shared: '4975cecd51642f6ff04a57c464c66a46abcfb17caeb304f1cccb67601a491888',
    maria: '4425e5b94fc15a886debfb0a96c3ec3e5cb84033a2d5bf4019f259b0cba3d7da',
  },
  '073-account-session-deadlines.sql': {
    shared: '9398680eb9173a5765e70dfd46eb25061bc0adebb9e09707abde260d791a7d2a',
    maria: 'b0221e2ecf2205ef56d13579ce5890f901270a13d7a9a063d4efe8a93cb9d236',
  },
  '072-execution-tags.sql': {
    shared: '904fa9815296e1fa0d9d52aa2a4552779995f3a9815677d8fe5e57cd3c5439a8',
    maria: '999937adc4ade09d7a0655303f198283f6a23834921ccdd8e22da4537f0bc650',
  },
  '074-device-result-saved.sql': { shared: 'e3e860186ee570f88ca5b45ba0ca919e279f7770fc24d30374d9a7ae06ae7368', maria: 'shared' },
  '075-experiment-trace-links.sql': { shared: '08d3de614843203a6df2354903f54ef298c85d7993e97470a64f881a6eef6ab2', maria: 'ef8acef88af5ccd1ead8f433c51516649ec39994c261e2754f35034cd90935d9' },
  '076-trace-skill-reviews.sql': {
    shared: 'fb38228bf70faac0bdf593d9710cb4c4d5537752962066517ed8206b616ddd0f',
    maria: '960d907a73cd3dba9f70189538690a50548ec80cc827d801ee871cca61477a95',
  },
  '077-retire-workbench-repairs.sql': {
    shared: 'ff399db7f7735730865a84a1280cff7507bc7898c59690f981f3130cb48697b2',
    maria: '17b5158a863810399cc7a5fb4f0edebecdb7e19838ee6ab0baf2c020892039df',
  },
  [codingDemoMigration]: {
    shared: '25250c6cb7e3c88eed30d965ed59f004b1abb32c752fa00af6fcc3cb2d06054f',
    maria: 'e22247d0e95de735f4eeeb6f1259e20e224355f4ff49ddd3a4613b1963dc4041',
  },
};

export function mariaMigrationPlan(shared: readonly SchemaMigration[], native: readonly SchemaMigration[]) {
  const baseline = sharedBaseline(shared);
  const bootstrapEnd = native.findIndex(step => step.version === '006-coordination.sql');
  if (bootstrapEnd < 0) throw new Error('Missing MariaDB physical bootstrap through 006');
  const bootstrap = native.slice(0, bootstrapEnd + 1);
  const overrides = new Map(native.slice(bootstrapEnd + 1).map(step => [step.version, step]));
  const upgrades = shared.slice(baseline.length).map(step => {
    const binding = implementations[step.version];
    if (!binding || binding.shared !== step.checksum) {
      throw new Error('Missing matching MariaDB migration binding for ' + step.version);
    }
    if (binding.maria === 'shared') return step;
    const physical = overrides.get(step.version);
    if (!physical || physical.checksum !== binding.maria) {
      throw new Error('Missing or changed MariaDB migration SQL for ' + step.version);
    }
    return { ...step, sql: physical.sql };
  });
  return { baseline, bootstrap, plan: [...baseline, ...upgrades] };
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
