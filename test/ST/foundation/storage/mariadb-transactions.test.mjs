import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
require('tsx/cjs');
const { createConnection } = require('mariadb');
const { readSchemaPlan } = require('../../../../packages/core/foundation/storage/schema/schema-plan.ts');
const { migrateMaria, mariaOptions } = require('../../../../packages/core/foundation/storage/adapters/transactional/mariadb/database.ts');
const { createMariaRunner } = require('../../../../packages/core/foundation/storage/adapters/transactional/mariadb/session.ts');
const { defineStatement } = require('../../../../packages/core/foundation/storage/runtime/statements.ts');
const { notifyWork } = require('../../../../packages/core/foundation/storage/runtime/work-notifications.ts');

function isolatedDatabase(t) {
  const project = 'maria-storage-' + randomUUID().slice(0, 12);
  const compose = (...args) => execFileSync('docker', ['compose', '-p', project, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'mariadb', ...args], { encoding: 'utf8', env: { ...process.env, OBS_TEST_TRANSACTION_PORT: '' }, timeout: 80_000 }).trim();
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', 'mariadb');
  return 'mariadb://obs_test:AcceptanceOnly9-@' + compose('port', 'mariadb', '3306') + '/observation?sslmode=disable';
}

test('MariaDB preserves snapshots, bulk rollback, committed wakeups and the migration fence', { timeout: 100_000 }, async t => {
  const url = isolatedDatabase(t);
  const migration = { version: '001-test.sql', checksum: 'initial', sql:
    'CREATE TABLE sample (id VARCHAR(16) PRIMARY KEY, note VARCHAR(16) UNIQUE) ENGINE=InnoDB;\n' +
    'CREATE TABLE platform_setting_documents (project_id VARCHAR(128),owner_id VARCHAR(256),setting_key VARCHAR(80),payload_json LONGTEXT NOT NULL, PRIMARY KEY(project_id,owner_id,setting_key)) ENGINE=InnoDB;' };
  const plan = [migration];
  await Promise.all([migrateMaria(url, plan), migrateMaria(url, plan)]);
  const a = createMariaRunner(url, plan);
  const b = createMariaRunner(url, plan);
  const events = [];
  const subscription = b.store.listenForWork({ wake: event => events.push(event), subscribed() {}, onError: assert.fail });
  try {
    const context = { projectId: 'default', principalId: 'test', requestId: 'test' };
    const insert = defineStatement('write', 'test.maria-insert', 'INSERT INTO sample(id) VALUES ($1)', value => [value]);
    const read = defineStatement('read', 'test.maria-read', 'SELECT id FROM sample ORDER BY id', () => []);
    await a.store.runner.read(context, async snapshot => {
      assert.deepEqual(await snapshot.query(read), []);
      await a.store.runner.transaction(context, async session => {
        await session.execute(insert, 'saved');
        await notifyWork(session, 'trace-index');
      });
      assert.deepEqual(await snapshot.query(read), []);
    });
    for (let i = 0; !events.length && i < 40; i++) await delay(50);
    assert.ok(events.includes('trace-index'));
    await assert.rejects(a.store.runner.transaction(context, async session => {
      await notifyWork(session, 'device-execution');
      await assert.rejects(session.executeMany(insert, ['partial', 'saved']), { code: 'STORAGE_WRITE_CONFLICT' });
    }), { code: 'STORAGE_WRITE_CONFLICT' });
    assert.deepEqual(await b.store.runner.read(context, session => session.query(read)), [{ id: 'saved' }]);
    assert.deepEqual(await b.store.runner.read(context, session => session.query(
      defineStatement('read', 'test.maria-events', "SELECT setting_key AS queue_name FROM platform_setting_documents WHERE project_id=':storage' AND owner_id='work-notifications'", () => []))), [{ queue_name: 'trace-index' }]);
    const reserve = defineStatement('write', 'test.maria-reserve',
      'INSERT INTO sample(id,note) VALUES ($1,$2) ON CONFLICT (note) DO NOTHING', value => value);
    await b.store.runner.transaction(context, async session => {
      assert.equal((await session.execute(reserve, ['new', 'unique'])).affectedRows, 1);
      assert.equal((await session.execute(reserve, ['other', 'unique'])).affectedRows, 0);
    });
    await assert.rejects(b.store.runner.transaction(context, session => session.execute(reserve, ['new', 'different'])),
      { code: 'STORAGE_WRITE_CONFLICT' });
    await assert.rejects(migrateMaria(url, [{ ...migration, checksum: 'changed' }]), /history/);
    const broken = [...plan, { version: '002-broken.sql', checksum: 'broken',
      sql: 'CREATE TABLE partial_migration (id INT);\nALTER TABLE missing_table ADD COLUMN extra INT;' }];
    await assert.rejects(migrateMaria(url, broken));
    await assert.rejects(b.store.check(), { reason: 'schema-incompatible' });
    await assert.rejects(a.store.runner.transaction(context, session => session.execute(insert, 'unsafe')), { reason: 'schema-incompatible' });
    await assert.rejects(migrateMaria(url, broken), /Interrupted/);
  } finally {
    await subscription.close();
    await Promise.all([a.close(), b.close()]);
  }
});


test('MariaDB adopts the shared schema and preserves existing diagnosis jobs and Unicode RAS keys', { timeout: 100_000 }, async t => {
  const { createTraceDiagnosisRecords } = require('../../../../packages/core/diagnosis/adapters/trace-diagnosis-run-records.ts');
  const url = isolatedDatabase(t);
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/mariadb/upgrades');
  const original = plan.slice(0, 1);
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'user', requestId: 'upgrade-test' };
  await migrateMaria(url, original);
  const prior = createMariaRunner(url, original);
  const insert = defineStatement('write', 'test.legacy-diagnosis-job', `INSERT INTO diagnosis_native_jobs
    (project_id,workspace_id,owner_id,kind,job_id,subject_id,fingerprint,status,input_json,request_id,created_at)
    VALUES ('p','w','user','diagnosis',$1,'subject','digest','done',$2,'test','2026-01-02 03:04:05.123456')`, id => [
    id, JSON.stringify({ binding: { descriptor: { ref: { key: 'analyzer' } } }, diagnosis: { evidence: [{ traceId: id }] } }),
  ]);
  try {
    await prior.store.runner.transaction(context, db => db.executeMany(insert, ['a', 'b']));
  } finally {
    await prior.close();
  }
  await migrateMaria(url, plan.slice(0, 3));
  const old = await createConnection(mariaOptions(url));
  t.after(() => old.end());
  const task = '任'.repeat(509) + '🟢A';
  const otherTask = task.slice(0, -1) + 'B';
  const delivery = '报'.repeat(511) + ' ';
  // Simulate the migration fence used by previously released MariaDB binaries.
  await old.query('CREATE TABLE agent_insight_schema_guard (id INT PRIMARY KEY,pending VARCHAR(160)) ENGINE=InnoDB');
  await old.query('INSERT INTO agent_insight_schema_guard VALUES (1,NULL)');
  const before = { taskId: task, deliveryId: delivery, type: 'anomaly' };
  await old.query(`INSERT INTO observation_ras_events
    (project_id,workspace_id,principal_id,task_id,delivery_id,event_at,fingerprint,event_json)
    VALUES ('p','w','user',?,?,NOW(6),'old',?)`, [task,delivery,JSON.stringify({ ...before, id: 'legacy', ts: '2026-01-01T00:00:00Z', payloadJson: 'null' })]);
  const shared = readSchemaPlan('packages/core/foundation/storage/schema/transactional/opengauss/upgrades');
  await old.query("INSERT INTO diagnosis_native_heads(project_id,workspace_id,owner_id,kind,subject_id) VALUES ('旧项目','w','o','diagnosis','s')");
  await assert.rejects(migrateMaria(url, shared, plan), /Incompatible identifier in diagnosis_native_heads/);
  assert.equal((await old.query('SELECT pending FROM agent_insight_schema_guard WHERE id=1'))[0].pending, null);
  assert.equal((await old.query("SELECT project_id FROM diagnosis_native_heads WHERE subject_id='s'"))[0].project_id, '旧项目');
  await old.query("DELETE FROM diagnosis_native_heads WHERE project_id='旧项目'");
  await migrateMaria(url, shared, plan);
  await migrateMaria(url, shared, plan);
  const upgraded = createMariaRunner(url, shared);
  try {
    const { createRasEventRecords } = require('../../../../packages/core/observation/adapters/ras-event-records.ts');
    const ras = createRasEventRecords(upgraded.store.runner, async (_ctx, ids) =>
      new Map(ids.map(id => [id, { executionId: id, traceStatus: 'success' }])), () => undefined);
    assert.equal((await ras.listEvents(context, { taskIds: [task], limit: 5 })).events[0].deliveryId, delivery);
    const inputs = [delivery, delivery.slice(0,-1)+'X'].map(id => ({ ...before, taskId: otherTask, deliveryId: id }));
    assert.equal((await ras.recordEvents(context, inputs)).written, 2);
    assert.equal((await ras.recordEvents(context, inputs)).written, 0);
    assert.deepEqual(new Set((await ras.listRecentTraces(context, 5)).map(row => row.taskId)), new Set([task,otherTask]));
    assert.equal((await ras.deleteTasks(context, [otherTask])).deleted.ras, 2);
    const records = createTraceDiagnosisRecords(upgraded.store.runner);
    const batch = await records.executionIndexBatch(context, 10);
    assert.deepEqual(batch.entries.map(row => [row.id,row.present]), [['a',true],['b',true]]);
    await records.acknowledgeExecutionIndex(context, batch.from, batch.to);
    const query = { analyzerKeys: ['analyzer'], limit: 1 };
    const [first] = await records.listDiagnosisRuns(context, query);
    assert.equal(first.id, 'b');
    assert.deepEqual((await records.listDiagnosisRuns(context, { ...query, executionId: 'a' })).map(row => row.id), ['a']);
    assert.deepEqual(await records.listDiagnosisRuns(context, { ...query, executionId: 'a ' }), []);
    assert.deepEqual(await records.listDiagnosisRuns(context, { ...query, analyzerKeys: ['ANALYZER'] }), []);
    assert.equal(first.cursorAt, '2026-01-02T03:04:05.123456Z');
    const next = await records.listDiagnosisRuns(context, { ...query, before: { at: first.cursorAt, id: first.id } });
    assert.deepEqual(next.map(row => row.id), ['a']);
    await records.deleteDiagnosisRuns(context, [{ id: first.id, kind: 'diagnosis' }]);
    const changes = await records.executionIndexBatch(context, 10);
    assert.deepEqual(changes.entries.map(row => [row.id,row.present]), [['b',false]]);
    const sql = 'CREATE TABLE schema_probe (id INTEGER PRIMARY KEY);';
    const checksum = createHash('sha256').update(sql).digest('hex');
    const nextPlan = [...shared, { version: '066-test.sql', checksum, sql }];
    await migrateMaria(url, nextPlan, plan);
    await assert.rejects(upgraded.store.check(), { reason: 'schema-incompatible' });
    assert.equal((await old.query("SELECT checksum FROM agent_insight_schema_migrations WHERE version='066-test.sql'"))[0].checksum, checksum);
  } finally {
    await upgraded.close();
  }
});

test('MariaDB enforces all four conditional keys across connections with an older read snapshot', { timeout: 100_000 }, async t => {
  const url = isolatedDatabase(t);
  const shared = readSchemaPlan('packages/core/foundation/storage/schema/transactional/opengauss/upgrades');
  await migrateMaria(url, shared, readSchemaPlan('packages/core/foundation/storage/schema/transactional/mariadb/upgrades'));
  const a = await createConnection(mariaOptions(url));
  const b = await createConnection(mariaOptions(url));
  try {
    await a.query("INSERT INTO evaluation_configuration_owners VALUES ('p','w','o')");
    await a.query("INSERT INTO evaluation_configurations(project_id,workspace_id,owner_id,configuration_id,position,config_json) VALUES ('p','w','o','config',1,'{}')");
    await a.query(`INSERT INTO evaluation_experiments
      (project_id,workspace_id,owner_id,experiment_id,name,plan_json,view_plan_json,create_key,request_digest,created_at,total_cases)
      VALUES ('p','w','o','exp','trial','{}','{}','create','digest',NOW(6),0)`);
    const cases = [
      { table: 'platform_local_accounts', id: 'username', field: 'is_admin', active: 1, inactive: 0,
        insert: `INSERT INTO platform_local_accounts(project_id,username,principal_id,password_salt,password_hash,is_admin,needs_password_setup,created_at)
          VALUES ('p',?,?,'s','h',?,0,NOW(6))` },
      { table: 'evaluation_configuration_parses', id: 'operation_key', field: 'status', active: 'pending', inactive: 'completed',
        insert: `INSERT INTO evaluation_configuration_parses(project_id,workspace_id,owner_id,configuration_id,operation_key,request_id,status)
          VALUES ('p','w','o','config',?,?,?)` },
      { table: 'evaluation_experiment_retries', id: 'operation_key', field: 'state', active: 'queued', inactive: 'completed',
        insert: `INSERT INTO evaluation_experiment_retries(project_id,workspace_id,owner_id,experiment_id,operation_key,retry_id,state,target_kind,target_id,case_id,evaluators_json)
          VALUES ('p','w','o','exp',?,?,?,'case','target','case','[]')` },
      { table: 'evaluation_task_jobs', id: 'job_id', field: 'state', active: 'queued', inactive: 'cancelled',
        insert: `INSERT INTO evaluation_task_jobs(project_id,workspace_id,owner_id,job_id,operation_key,state,job_kind,serial_key,scope_key,request_digest,input_json,view_json)
          VALUES ('p','w','o',?,?,?,'job','serial','scope','digest','{}','{}')` },
    ];
    for (const c of cases) {
      await b.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await b.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
      await a.beginTransaction();
      await a.query(c.insert, ['one','one',c.active]);
      const second = assert.rejects(b.query(c.insert, ['two','two',c.active]), { errno: 1062 });
      await a.commit();
      await second;
      await b.rollback();
      await b.query(c.insert, ['two','two',c.inactive]);
      await b.query(c.insert, ['three','three',c.inactive]);
      const change = 'UPDATE ' + c.table + ' SET ' + c.field + '=? WHERE ' + c.id + '=?';
      await assert.rejects(b.query(change, [c.active,'two']), { errno: 1062 });
      await a.query(change, [c.inactive,'one']);
      await b.query(change, [c.active,'two']);
    }
  } finally {
    await Promise.all([a.end(), b.end()]);
  }
});
