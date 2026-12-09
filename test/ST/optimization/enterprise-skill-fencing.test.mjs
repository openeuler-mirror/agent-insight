import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { Client } from 'pg';
import 'tsx';

const root = new URL('../../../', import.meta.url);
const schema = new URL('packages/core/foundation/storage/schema/transactional/opengauss/upgrades/', root);
const require = createRequire(import.meta.url);

function signal() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('an expired enterprise download cannot activate a Skill after a second instance claims the lease', { timeout: 90_000 }, async t => {
  const stack = 'enterprise-fencing-st-' + randomUUID().slice(0, 12);
  const compose = (...args) => execFileSync('docker', ['compose', '-p', stack, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'postgresql', ...args], {
    cwd: root, env: { ...process.env, OBS_TEST_TRANSACTION_PORT: '' }, encoding: 'utf8', timeout: 70_000,
  });
  const runners = [];
  t.after(async () => {
    try { await Promise.all(runners.map(runner => runner.close())); }
    finally { compose('down', '-v', '--timeout', '3'); }
  });
  compose('up', '-d', '--wait', '--wait-timeout', '60', 'postgresql');
  const connectionString = 'postgresql://omm@' + compose('port', 'postgresql', '5432').trim() + '/postgres';
  const admin = new Client({ connectionString });
  await admin.connect();
  try {
    for (const migration of ['008-platform-settings.sql', '011-skill-catalog.sql']) {
      await admin.query(await readFile(new URL(migration, schema), 'utf8'));
    }
  } finally { await admin.end(); }

  const { createPostgresWireRunner } = require('../../../packages/core/foundation/storage/adapters/transactional/postgresql/session.ts');
  const { createSettingDocument } = require('../../../packages/core/foundation/settings/adapters/setting-transactions.ts');
  const { createSkillCatalogRecords } = require('../../../packages/core/optimization/adapters/skill-catalog-records.ts');
  const application = require('../../../packages/core/optimization/application/enterprise-skill-sync.ts');
  const projectId = 'enterprise-project';
  const context = { projectId, workspaceId: projectId, principalId: 'enterprise-user', requestId: 'enterprise-test' };
  const name = 'enterprise-sample';
  const metadata = '---\nname: ' + name + '\ndescription: Fixture for lease takeover\n---\n\n';
  function startInstall(version) {
    const runner = createPostgresWireRunner(connectionString);
    runners.push(runner);
    const journal = createSettingDocument(runner, 'enterprise-skill-sync', 'principal', () => ({}));
    const catalog = createSkillCatalogRecords(runner, projectId);
    const download = signal();
    const started = signal();
    const sync = application.createEnterpriseSkillSync({
      journal,
      source: {
        list: async () => [{ id: '42', name, version }],
        async download() {
          started.resolve();
          await download.promise;
          return { 'SKILL.md': metadata + 'Source version ' + version + '.' };
        },
      },
      store: (scope, assetName, files, key, lease) =>
        catalog.storeEnterpriseSkill(scope, assetName, files, key, db => journal.verifyInTransaction(db, scope,
          value => application.requireEnterpriseSyncLease(value, lease))),
      reportError: () => ({ code: 'TEST_FAILURE', message: 'Unexpected provider error', error_id: 'test', request_id: 'enterprise-test', retryable: false }),
    });
    return { catalog, journal, download, started, run: sync.syncEnterprise(context) };
  }
  const old = startInstall('v1');
  let current;
  try {
    await old.started.promise;
    await old.journal.update(context, row => ({ ...row, until: 0 }));
    current = startInstall('v2');
    await current.started.promise;

    const currentLease = (await current.journal.read(context)).lease;
    old.download.resolve();
    await assert.rejects(old.run, error => error.definition?.code === 'OPTIMIZATION_ENTERPRISE_SYNC_IN_PROGRESS');
    assert.equal((await current.journal.read(context)).lease, currentLease);
    await assert.rejects(current.catalog.getSkill(context, name), error => error.definition?.category === 'not-found');

    current.download.resolve();
    const result = await current.run;
    assert.equal(result.successCount, 1);
    assert.equal(result.failedCount, 0);
    const asset = await old.catalog.getSkill(context, name);
    assert.equal(asset.activeVersion, 1);
    assert.match((await old.catalog.getVersion(context, name, 1, true)).content, /Source version v2/);
  } finally {
    old.download.resolve();
    current?.download.resolve();
    await Promise.allSettled([old.run, current?.run]);
  }
});
