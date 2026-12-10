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
const { migrateMaria, migrateMariaNative, mariaOptions } = require('../../../../packages/core/foundation/storage/adapters/transactional/mariadb/database.ts');
const { createMariaRunner } = require('../../../../packages/core/foundation/storage/adapters/transactional/mariadb/session.ts');
const { defineStatement } = require('../../../../packages/core/foundation/storage/runtime/statements.ts');
const { notifyWork } = require('../../../../packages/core/foundation/storage/runtime/work-notifications.ts');

function isolatedDatabase(t) {
  const project = 'maria-storage-' + randomUUID().slice(0, 12);
  const compose = (args, input) => execFileSync('docker', ['compose', '-p', project, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'mariadb', ...args], { input, encoding: 'utf8', env: { ...process.env, OBS_TEST_TRANSACTION_PORT: '' }, timeout: 80_000 });
  t.after(() => compose(['down', '-v', '--timeout', '3']));
  compose(['up', '-d', '--wait', 'mariadb']);
  const address = compose(['port', 'mariadb', '3306']).trim();
  const client = ['exec', '-T', '-e', 'MYSQL_PWD=AcceptanceOnly9-', 'mariadb'];
  return {
    url: 'mariadb://obs_test:AcceptanceOnly9-@' + address + '/observation?sslmode=disable',
    dump: (...options) => compose([...client, 'mariadb-dump', ...options, '-u', 'obs_test', 'observation']),
    restore: sql => compose([...client, 'mariadb', '-u', 'obs_test', 'observation'], sql),
  };
}

test('MariaDB preserves snapshots, bulk rollback, committed wakeups and the migration fence', { timeout: 100_000 }, async t => {
  const { url } = isolatedDatabase(t);
  const migration = { version: '001-test.sql', checksum: 'initial', sql:
    'CREATE TABLE sample (id VARCHAR(16) PRIMARY KEY, note VARCHAR(16) UNIQUE) ENGINE=InnoDB;\n' +
    'CREATE TABLE platform_setting_documents (project_id VARCHAR(128),owner_id VARCHAR(256),setting_key VARCHAR(80),payload_json LONGTEXT NOT NULL, PRIMARY KEY(project_id,owner_id,setting_key)) ENGINE=InnoDB;' };
  const plan = [migration];
  await Promise.all([migrateMariaNative(url, plan), migrateMariaNative(url, plan)]);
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
    await assert.rejects(migrateMariaNative(url, [{ ...migration, checksum: 'changed' }]), /history/);
    const broken = [...plan, { version: '002-broken.sql', checksum: 'broken',
      sql: 'CREATE TABLE partial_migration (id INT);\nALTER TABLE missing_table ADD COLUMN extra INT;' }];
    await assert.rejects(migrateMariaNative(url, broken));
    await assert.rejects(b.store.check(), { reason: 'schema-incompatible' });
    await assert.rejects(a.store.runner.transaction(context, session => session.execute(insert, 'unsafe')), { reason: 'schema-incompatible' });
    await assert.rejects(migrateMariaNative(url, broken), /Interrupted/);
  } finally {
    await subscription.close();
    await Promise.all([a.close(), b.close()]);
  }
});


test('MariaDB adopts the shared schema and preserves existing diagnosis jobs and Unicode RAS keys', { timeout: 100_000 }, async t => {
  const { createTraceDiagnosisRecords } = require('../../../../packages/core/diagnosis/adapters/trace-diagnosis-run-records.ts');
  const { url } = isolatedDatabase(t);
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/mariadb/upgrades');
  const original = plan.slice(0, 1);
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'user', requestId: 'upgrade-test' };
  await migrateMariaNative(url, original);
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
  await migrateMariaNative(url, plan.slice(0, 3));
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
    const sql = "CREATE UNIQUE INDEX schema_probe ON diagnosis_native_jobs(job_id) WHERE status='done';";
    const checksum = createHash('sha256').update(sql).digest('hex');
    const nextPlan = [...shared, { version: '999-test.sql', checksum, sql }];
    await assert.rejects(migrateMaria(url, nextPlan, plan), /Missing matching MariaDB migration binding.*999/);
    const version = '066-conditional-uniqueness.sql';
    await assert.rejects(migrateMaria(url, shared, plan.filter(step => step.version !== version)),
      /Missing or changed MariaDB migration SQL.*066/);
    await assert.rejects(migrateMaria(url, shared, plan.map(step => step.version === version ? { ...step, checksum: 'modified' } : step)),
      /Missing or changed MariaDB migration SQL.*066/);
    const history = await old.query('SELECT version,checksum FROM agent_insight_schema_migrations ORDER BY version');
    assert.deepEqual(Array.from(history, row => [row.version, row.checksum]), shared.map(row => [row.version, row.checksum]));
    await upgraded.store.check();
    await upgraded.store.runner.transaction(context, db => db.execute(insert, 'after-preflight'));
  } finally {
    await upgraded.close();
  }
});

test('MariaDB readiness detects incomplete logical restores and a full restore enforces conditional uniqueness', { timeout: 120_000 }, async t => {
  const { createPostgresAccountSessions } = require('../../../../packages/core/project-auth/adapters/credentials/postgres-account-sessions.ts');
  const source = isolatedDatabase(t);
  const shared = readSchemaPlan('packages/core/foundation/storage/schema/transactional/opengauss/upgrades');
  await migrateMaria(source.url, shared, readSchemaPlan('packages/core/foundation/storage/schema/transactional/mariadb/upgrades'));

  for (const { options, retainedObject, missingObject } of [
    {
      options: [],
      retainedObject: `SELECT 1 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()
        AND TRIGGER_NAME='platform_local_accounts_single_admin_insert'`,
      missingObject: /agent_insight_change_claim/,
    },
    {
      options: ['--routines', '--skip-triggers'],
      retainedObject: `SELECT 1 FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=DATABASE()
        AND ROUTINE_TYPE='PROCEDURE' AND ROUTINE_NAME='agent_insight_change_claim'`,
      missingObject: /evaluation_configuration_parses_active_insert/,
    },
  ]) {
    const incomplete = isolatedDatabase(t);
    incomplete.restore(source.dump(...options));
    const db = await createConnection(mariaOptions(incomplete.url));
    const partial = createMariaRunner(incomplete.url, shared);
    try {
      assert.equal((await db.query(retainedObject)).length, 1);
      await assert.rejects(partial.store.check(), error => {
        assert.equal(error.reason, 'schema-incompatible');
        assert.match(error.cause.message, missingObject);
        return true;
      });
    } finally {
      await Promise.all([db.end(), partial.close()]);
    }
  }

  const complete = isolatedDatabase(t);
  complete.restore(source.dump('--single-transaction', '--routines', '--triggers'));
  const restored = createMariaRunner(complete.url, shared);
  try {
    await restored.store.check();
    const settings = { projectId: 'restore-test', administrator: 'restore-admin', password: randomUUID() };
    const accounts = createPostgresAccountSessions(restored.store.runner, settings);
    const { state, session } = await accounts.login(settings.administrator, settings.password);
    assert.equal(state, 'authenticated');
    const { accounts: [admin] } = await accounts.listAccounts(session);
    assert.equal(admin.username, settings.administrator);
    assert.equal(admin.isAdmin, true);
  } finally {
    await restored.close();
  }

  const db = await createConnection(mariaOptions(complete.url));
  try {
    await db.query("INSERT INTO evaluation_configuration_owners(project_id,workspace_id,owner_id) VALUES ('p','w','o')");
    await db.query(`INSERT INTO evaluation_configurations(project_id,workspace_id,owner_id,configuration_id,position,config_json)
      VALUES ('p','w','o','config',1,'{}')`);
    const enqueue = key => db.query(`INSERT INTO evaluation_configuration_parses
      (project_id,workspace_id,owner_id,configuration_id,operation_key,request_id,status)
      VALUES ('p','w','o','config',?,?,'pending')`, [key, key]);
    await enqueue('first');
    await assert.rejects(enqueue('second'), { errno: 1062, sqlMessage: /evaluation_configuration_parses_active/ });
    const active = await db.query(`SELECT operation_key FROM evaluation_configuration_parses
      WHERE project_id='p' AND workspace_id='w' AND owner_id='o' AND configuration_id='config' AND status IN ('pending','running')`);
    assert.deepEqual(Array.from(active, row => row.operation_key), ['first']);
  } finally {
    await db.end();
  }
});

test('MariaDB enforces all four conditional keys across connections with an older read snapshot', { timeout: 100_000 }, async t => {
  const { url } = isolatedDatabase(t);
  const shared = readSchemaPlan('packages/core/foundation/storage/schema/transactional/opengauss/upgrades');
  const native = readSchemaPlan('packages/core/foundation/storage/schema/transactional/mariadb/upgrades');
  const baseline = shared.filter(step => step.version < '066');
  await migrateMaria(url, baseline, native);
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
    // A missing later implementation must also prevent a valid, earlier pending step from running.
    const unbound = { version: '999-test.sql', checksum: 'unbound', sql: 'SELECT 1;' };
    await assert.rejects(migrateMaria(url, [...shared, unbound], native), /Missing matching MariaDB migration binding.*999/);
    assert.deepEqual(Array.from(await a.query('SELECT version FROM agent_insight_schema_migrations ORDER BY version'), r => r.version),
      baseline.map(r => r.version));
    // Upgrade populated 065 history and verify that existing active rows own their claims.
    for (const c of cases) await a.query(c.insert, ['old', 'old', c.active]);
    await migrateMaria(url, shared, native);
    await migrateMaria(url, shared, native);
    for (const c of cases) {
      await assert.rejects(a.query(c.insert, ['blocked','blocked',c.active]), { errno: 1062 });
      await a.query(c.insert.replace('INSERT INTO', 'INSERT IGNORE INTO'), ['ignored','ignored',c.active])
        .catch(error => assert.equal(error.errno, 1062));
      assert.equal((await a.query('SELECT ' + c.id + ' FROM ' + c.table + ' WHERE ' + c.id + '=?', ['ignored'])).length, 0);
      await a.query('DELETE FROM ' + c.table + ' WHERE ' + c.id + '=?', ['old']);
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
      await b.query(change, [c.inactive,'two']);
      // B owns the completed row. A must finish its new insert without acquiring B's row.
      await b.beginTransaction();
      const scope = c.table === 'platform_local_accounts' ? 'project_id=?' : 'project_id=? AND workspace_id=? AND owner_id=?';
      const key = c.table === 'platform_local_accounts' ? ['p','three'] : ['p','w','o','three'];
      await b.query('SELECT ' + c.id + ' FROM ' + c.table + ' WHERE ' + scope + ' AND ' + c.id + '=? FOR UPDATE', key);
      await a.query('SET SESSION innodb_lock_wait_timeout=3');
      await a.beginTransaction();
      await a.query(c.insert, ['four','four',c.active]);
      const conflict = assert.rejects(b.query('UPDATE ' + c.table + ' SET ' + c.field + '=? WHERE ' + scope + ' AND ' + c.id + '=?',
        [c.active,...key]), { errno: 1062 });
      await a.commit();
      await conflict;
      await b.rollback();
      await a.beginTransaction();
      await a.query(change, [c.inactive,'four']);
      await a.rollback();
      await assert.rejects(b.query(change, [c.active,'three']), { errno: 1062 });
    }
    // Moving an active serial task releases its old scope; moving back into an occupied scope rolls back.
    await a.query("UPDATE evaluation_task_jobs SET serial_key='next' WHERE job_id='four'");
    await a.query(cases[3].insert, ['other','other','queued']);
    await assert.rejects(a.query("UPDATE evaluation_task_jobs SET serial_key='serial' WHERE job_id='four'"), { errno: 1062 });
    assert.equal((await a.query("SELECT serial_key FROM evaluation_task_jobs WHERE job_id='four'"))[0].serial_key, 'next');
    await a.query("DELETE FROM evaluation_configurations WHERE configuration_id='config'");
    await a.query("INSERT INTO evaluation_configurations(project_id,workspace_id,owner_id,configuration_id,position,config_json) VALUES ('p','w','o','config',1,'{}')");
    await a.query(cases[1].insert, ['recreated','recreated','pending']);
  } finally {
    await Promise.all([a.end(), b.end()]);
  }
});

test('MariaDB archives a settled model call and persists device presence and Coding Demo sessions after upgrading', { timeout: 100_000 }, async t => {
  const { createPostgresTaskModelRecords } = require('../../../../packages/core/foundation/task-model/adapters/task-model-postgresql.ts');
  const { createNativeTaskModelProxy } = require('../../../../packages/core/foundation/task-model/application/native-task-model.ts');
  const { createStoredDeviceLifecycle } = require('../../../../packages/core/foundation/device-management/adapters/device-lifecycle-storage.ts');
  const { url } = isolatedDatabase(t);
  const shared = readSchemaPlan('packages/core/foundation/storage/schema/transactional/opengauss/upgrades');
  const native = readSchemaPlan('packages/core/foundation/storage/schema/transactional/mariadb/upgrades');
  const prior = shared.filter(step => step.version !== '067-coding-demo.sql');
  await migrateMaria(url, prior, native);
  const older = await createConnection(mariaOptions(url));
  try {
    await older.query(`INSERT INTO platform_registered_devices
      (project_id,client_id,owner_id,credential_hash,name,platforms_json,last_seen_at)
      VALUES ('p','legacy-device','owner','legacy-hash','legacy device','[]','2026-02-01 23:59:59.123')`);
  } finally {
    await older.end();
  }
  await migrateMaria(url, shared, native);
  await migrateMaria(url, shared, native);
  const runtime = createMariaRunner(url, shared);
  t.after(() => runtime.close());
  const context = { projectId: 'p', workspaceId: 'w', principalId: 'owner', requestId: 'regression' };
  const records = createPostgresTaskModelRecords(runtime.store.runner);
  const captures = [];
  const proxy = createNativeTaskModelProxy({ records, authorizeTask: async () => ({ ownerId: 'owner' }),
    models: {
      readSettings: async () => ({ activeConfigId: 'model1', configs: [{ id: 'model1', model: 'example' }] }),
      async forwardRequest(_ctx, _config, _path, _request, onComplete) {
        await assert.rejects(proxy.complete(context, 'task1'), error => error.definition?.code === 'TASK_MODEL_CALL_IN_PROGRESS');
        await onComplete({ text: 'done', inputTokens: 2, outputTokens: 1, totalTokens: 3 });
        return { kind: 'json', body: { text: 'done' }, totalTokens: 3 };
      },
    },
    archive: async (_ctx, content) => {
      captures.push(JSON.parse(Buffer.from(content).toString()));
      return { state: 'accepted', receiptId: 'receipt' };
    },
  });
  await proxy.start(context, 'task1', { query: 'hello' });
  await proxy.forward(context, 'task1', 'v1/chat/completions', {
    payload: { messages: [{ role: 'user', content: 'hello' }] }, inputTokens: 2, stream: false, includeUsage: true,
  });
  const result = await proxy.complete(context, 'task1');
  assert.equal(result.upload_result.archived, true);
  assert.equal(result.upload_result.modelCalls, 1);
  assert.equal(result.summary.tokens, 3);
  assert.deepEqual(await proxy.complete(context, 'task1'), result);
  assert.equal(captures.length, 1);
  assert.deepEqual(captures[0].resourceSpans[0].scopeSpans[0].spans.map(span => span.name), ['Task model capture', 'model.request']);

  let time = Date.parse('2026-02-01T23:59:59.123Z');
  const devices = createStoredDeviceLifecycle(runtime.store.runner, () => time);
  const [legacy] = await devices.listRegistered(context);
  assert.equal(legacy.id, 'legacy-device');
  assert.deepEqual(legacy.commands, []);
  const { installToken } = await devices.issueInstallToken(context, 'linux');
  const { clientId } = await devices.registerDevice(context.projectId, installToken, { name: 'test device' }, {});
  time += 1000;
  await devices.updatePresence(context.projectId, clientId, false);
  const offline = (await devices.listRegistered(context)).find(device => device.id === clientId);
  assert.equal(offline.status, 'offline');
  assert.equal(offline.lastSeenAt, '2026-02-01T23:59:59.123Z');
  await devices.updatePresence(context.projectId, clientId, true);
  const online = (await devices.listRegistered(context)).find(device => device.id === clientId);
  assert.equal(online.status, 'online');
  assert.equal(online.lastSeenAt, '2026-02-02T00:00:00.123Z');

  const capability = { type: 'coding-demo.run', version: '1' };
  const demoTime = '2026-02-02T00:00:01.123Z';
  time = Date.parse(demoTime);
  await devices.reportCommandCapabilities(context, clientId, [capability]);
  const peer = createMariaRunner(url, shared);
  t.after(() => peer.close());
  const peerDevices = createStoredDeviceLifecycle(peer.store.runner, () => time);
  const ready = (await peerDevices.listRegistered(context)).find(device => device.id === clientId);
  assert.deepEqual(ready.commands, [capability]);
  assert.equal(ready.lastSeenAt, demoTime);

  const { createCodingDemoRecords } = require('../../../../packages/core/coding-demo/adapters/session-records.ts');
  const demos = createCodingDemoRecords(runtime.store.runner);
  const peerDemos = createCodingDemoRecords(peer.store.runner);
  const demo = { id: 'demo-a', status: 'active', clientId };
  const [first, same] = await Promise.all([
    demos.create(context, demo), peerDemos.create(context, { ...demo, id: 'demo-b' }),
  ]);
  assert.equal(same.id, first.id);
  assert.equal((await peerDemos.current(context)).id, first.id);
  const other = { ...context, principalId: 'another-owner' };
  assert.equal(await peerDemos.get(other, first.id), undefined);
  assert.equal((await peerDemos.create(other, demo)).id, demo.id);
  await demos.change(context, first.id, saved => ({ ...saved, status: 'reset' }));
  assert.equal(await peerDemos.current(context), undefined);
  const next = { ...demo, id: 'demo-next' };
  assert.deepEqual(await peerDemos.create(context, next), next);
  assert.equal((await demos.get(context, first.id)).status, 'reset');
});
