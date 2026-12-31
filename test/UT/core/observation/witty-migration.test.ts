import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { openSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/database';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { collaborationHistory } from '../../../../tools/data-migration/collaboration-history';
import { debugHistory } from '../../../../tools/data-migration/debug-history';
import { workspaceHistory } from '../../../../tools/data-migration/workspace-history';
import { saveCompletedBenchmark } from '../../../../tools/data-migration/benchmark-history';
import type { NativeBenchmarkExperiment, NativeBenchmarkRecords } from '../../../../packages/core/evaluation/interfaces/internal/benchmark-native-records';
import { createSkillGeneratorRecords } from '../../../../packages/core/optimization/adapters/skill-generator-records';
import { scoreHistory } from '../../../../tools/data-migration/score-history';
import { prepareWittyDataset } from '../../../../tools/data-migration/reliability-history';
import { createBuiltinFaultModes } from '../../../../packages/core/evaluation/adapters/fault-modes/builtin-catalog';
import type { DatasetDocument } from '../../../../packages/core/evaluation/interfaces/dataset-service';
import { createFilesystemArtifactStore } from '../../../../packages/core/foundation/storage/adapters/artifacts/filesystem';

test('direct import discovers the project administrator and keeps system datasets readable after a login rename', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'witty-owner-'));
  const path = join(directory, 'target.sqlite3');
  await migrateSqlite(path, readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  const db = openSqlite(path);
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
  const write = db.prepare(`INSERT INTO platform_local_accounts
    (project_id,username,principal_id,password_salt,password_hash,is_admin,needs_password_setup,disabled)
    VALUES (?,?,?,X'01',X'02',?,FALSE,?)`);
  write.run('other','decoy','other-id',1,0);
  const accounts = { kind: 'accounts', source: 'snapshot', online: true, users: [{ username: 'reader' }, { username: 'curator' }] };
  function worker(...records: object[]) {
    return spawnSync(process.execPath, ['--import','tsx','tools/data-migration/import-records.ts'], {
      env: { PATH: process.env.PATH, WITTY_DIRECT: '1', WITTY_EXPECT_TARGET: 'test', SQLITE_PATH: path,
        CLICKHOUSE_URL: 'http://127.0.0.1:1', PLATFORM_ARTIFACT_DIRECTORY: join(directory,'artifacts') },
      input: [...records, { kind: 'end' }].map(r => JSON.stringify(r)).join('\n') + '\n', encoding: 'utf8',
    });
  }
  const dataset = { kind: 'dataset', owner: '__agent_insight_system__', legacyId: 'questions',
    targetId: 'f53debab-20ea-454c-b30a-892748f0dc74', projection: 'owner-visible-benchmark-questions',
    createdAt: '2025-06-18T12:20:00.000Z', document: { name: 'Questions', description: '', targetAgent: '',
      targetSkill: '', tags: [], datasetKind: 'ideal_output', fields: [], cases: [
        { id: 'one', input: 'Example', expectedOutput: 'Answer', evaluationFocus: '', trajectory: '', tags: [], values: {} },
      ] } };
  const personal = { ...dataset, owner: 'reader', legacyId: 'personal', targetId: 'bc180492-fc04-4c42-ab60-20c9c10d95bf' };
  const empty = worker(accounts,dataset,personal);
  assert.equal(empty.status, 2, empty.stderr + empty.stdout);
  const events = empty.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.ok(events.some(r => r.account === 'reader' && r.state === 'identity-only'));
  assert.ok(events.some(r => r.dataset === 'questions' && r.reason === 'system-dataset-no-eligible-owner'));
  assert.equal(db.prepare("SELECT count(*) AS n FROM platform_local_accounts WHERE project_id='default'").get()?.n, 0);
  write.run('default','curator','stable-admin-id',1,1);
  write.run('default','existing','private-stable-id',0,1);
  const otherDataset = { ...personal, owner: 'existing', legacyId: 'other', targetId: '699dd31c-da3b-4100-8d46-08dd8ba3e5b8' };
  const sameName = worker({ ...accounts, users: [{ username: 'existing' }] }, otherDataset);
  assert.equal(sameName.status, 2, sameName.stderr + sameName.stdout);
  assert.ok(sameName.stdout.includes('"principal":"private-stable-id"'));
  assert.equal(db.prepare("SELECT disabled FROM platform_local_accounts WHERE username='existing'").get()?.disabled,1);
  assert.equal(db.prepare('SELECT owner_id FROM evaluation_datasets WHERE dataset_id=?').get(otherDataset.targetId)?.owner_id,'private-stable-id');
  const disabled = worker(accounts,dataset);
  assert.equal(disabled.status, 2, disabled.stderr + disabled.stdout);
  assert.ok(disabled.stdout.includes('system-dataset-no-eligible-owner'));
  db.prepare("UPDATE platform_local_accounts SET disabled=FALSE WHERE username='curator'").run();
  const mismatch = worker({ ...accounts, systemDatasetOwner: 'reader' },dataset,personal);
  assert.equal(mismatch.status, 2, mismatch.stderr + mismatch.stdout);
  assert.ok(mismatch.stdout.includes('system-dataset-no-eligible-owner'));
  const imported = worker(accounts,dataset,personal);
  assert.equal(imported.status, 2, imported.stderr + imported.stdout);
  const receipts = imported.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.ok(receipts.some(row => row.account === 'curator' && row.state === 'reused' && row.principal === 'stable-admin-id'));
  const record = receipts.find(row => row.dataset === 'questions');
  assert.equal(record.targetOwner, 'curator');
  assert.equal(record.targetOwnerPrincipalId, 'stable-admin-id');
  assert.deepEqual(db.prepare('SELECT owner_id FROM evaluation_datasets ORDER BY owner_id').all().map(r => r.owner_id),
    ['account:reader','private-stable-id','stable-admin-id']);
  db.prepare("UPDATE platform_local_accounts SET username='renamed' WHERE principal_id='stable-admin-id'").run();
  const checked = worker({ kind: 'verify-header', source: 'snapshot', detailed: true },
    { kind: 'verify', owner: 'curator', record });
  assert.equal(checked.status, 0, checked.stderr + checked.stdout);
  assert.equal(JSON.parse(checked.stdout.trim().split('\n').pop()!).verifiedQuestionSets, 1);

  write.run('default','newlogin','account:oldlogin',0,0);
  const ambiguous = { ...personal, owner: 'oldlogin', targetId: 'ce001223-7d17-4f08-92f6-20e876720ea7' };
  for (const selection of [
    { users: [{ username: 'oldlogin' }], sourceUsernames: ['oldlogin', 'newlogin', 'unused'] },
    { users: [{ username: 'oldlogin' }, { username: 'newlogin' }] },
    { users: [{ username: 'oldlogin' }], sourceUsernames: ['oldlogin', 'OLDLOGIN'] },
  ]) {
    const run = worker({ ...accounts, ...selection }, ambiguous);
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stdout, /ambiguous-or-invalid-account-name/);
    assert.equal(db.prepare('SELECT owner_id FROM evaluation_datasets WHERE dataset_id=?').get(ambiguous.targetId), undefined);
  }
  assert.equal(db.prepare("SELECT 1 FROM platform_local_accounts WHERE username='unused'").get(), undefined);
  const verify = () => worker({ kind: 'verify-header', source: 'snapshot', detailed: true },
    ...receipts.filter(r => r.account).map(record => ({ kind: 'verify', owner: record.account, record })),
    { kind: 'verify', owner: 'curator', record },
    { kind: 'verify', owner: 'reader', ownerPrincipalId: 'account:reader', record: receipts.find(r => r.dataset === 'personal') });
  const renamed = verify();
  assert.equal(renamed.status, 0, renamed.stderr + renamed.stdout);
  assert.match(renamed.stdout, /"verified":4/);
  db.prepare("DELETE FROM platform_local_accounts WHERE principal_id='stable-admin-id'").run();
  db.prepare("UPDATE platform_local_accounts SET principal_id='another-reader' WHERE username='reader'").run();
  const missing = verify();
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /ACCOUNT_MISSING/);
  assert.match(missing.stdout, /ACCOUNT_IDENTITY_MISMATCH/);
  assert.match(missing.stdout, /"verifyFailed":4/);
});

test('reliability history keeps case IDs and reports only unknown modes without creating an empty dataset', async () => {
  const ctx = { projectId: 'default', workspaceId: 'default', principalId: 'account:owner', requestId: 'test' };
  const registry = createBuiltinFaultModes();
  const options = { listFaultModes: async () => (await registry.list(ctx)).items };
  const sample = (id: string, mode: string) => ({ id, input: id, expectedOutput: '', evaluationFocus: '',
    trajectory: '', tags: [], values: { fault_injection_type: mode } });
  const head: DatasetDocument = { name: 'reliability', description: '', tags: [], targetAgent: '', targetSkill: '',
    datasetKind: 'reliability', fields: [], cases: [] };
  const good = sample('a', 'analysis-paralysis');
  const missing = sample('b', 'unregistered');
  const prepare = (...cases: DatasetDocument['cases']) => prepareWittyDataset(ctx, 'id', { ...head, cases }, options);
  const complete = await prepare(good);
  const partial = await prepare(missing, good);
  assert.deepEqual(partial.skippedCases, [{ ordinal: 1, caseId: 'b', faultMode: 'unregistered', reason: 'DATASET_FAULT_MODE_UNKNOWN' }]);
  assert.deepEqual(partial.write?.document.cases.map(c => c.id), ['a']);
  assert.equal(partial.write?.digest, complete.write?.digest);
  assert.deepEqual((await prepare(missing, good)).skippedCases, partial.skippedCases);
  assert.equal((await prepare(missing)).write, undefined);
  await assert.rejects(prepare(missing, { ...good, id: missing.id }));
  await assert.rejects(prepare(missing, { ...good, input: '' }));
});

test('legacy transfer joins sessions by owner and task and rejects cross-owner parents', () => {
  const check = spawnSync('python3', ['-B', '-c', `
import sqlite3, sys
sys.path.insert(0, 'tools/data-migration')
from migrate_witty import execution_forest, bundle

db = sqlite3.connect(':memory:')
db.row_factory = sqlite3.Row
db.executescript("""
CREATE TABLE Execution(id TEXT, user TEXT, taskId TEXT, parentExecutionId TEXT, timestamp INTEGER);
CREATE TABLE Session(id TEXT, user TEXT, taskId TEXT, interactions TEXT, langfuseTraceNodes TEXT);
INSERT INTO Execution VALUES ('root','a','task',NULL,1000),('child','a','child-task','root',1500);
INSERT INTO Session VALUES ('other','b','task','[]',NULL),('own','a','task','[{"role":"user"}]',NULL);
""")
groups, owners = execution_forest(db)
assert groups == [['root', 'child']] and owners['root'] == 'a'
tree = bundle(db, groups[0])
assert tree['executions'][0]['session']['id'] == 'own'
assert tree['executions'][1]['session'] is None
assert tree['executions'][0]['execution']['timestamp'].startswith('1970-01-01T00:00:01')
db.execute("UPDATE Execution SET user='b' WHERE id='child'")
try:
    execution_forest(db)
except ValueError as exc:
    assert 'cross-account' in str(exc)
else:
    raise AssertionError('Cross-owner parent was accepted')
invalid = {}
groups, owners = execution_forest(db, invalid)
assert not groups and set(invalid) == {'root', 'child'}
`], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr || check.error?.message);
});

test('online samples bound each type and owner, and offline coverage accounts for every source row', () => {
  const check = spawnSync('python3', ['-B', '-c', `
import json, pathlib, sqlite3, sys, tempfile
from unittest.mock import patch
sys.path.insert(0, 'tools/data-migration')
import online_witty as m

db = sqlite3.connect(':memory:')
db.row_factory = sqlite3.Row
db.executescript("""
CREATE TABLE User(username TEXT, disabledAt INTEGER);
INSERT INTO User VALUES ('one',NULL),('two',NULL),('three',NULL),('unused',NULL);
CREATE TABLE Execution(id TEXT, user TEXT, taskId TEXT, parentExecutionId TEXT, timestamp INTEGER);
INSERT INTO Execution VALUES ('a','one','task',NULL,7),('b','unused','next',NULL,8);
CREATE TABLE Session(id TEXT, user TEXT, taskId TEXT, interactions TEXT, langfuseTraceNodes TEXT);
INSERT INTO Session VALUES ('s','one','task','[]',NULL),('orphan','unused','none','[]',NULL);
CREATE TABLE Other(secret TEXT);
INSERT INTO Other VALUES ('must-not-leak');
""")
groups, owners = m.execution_forest(db)
harbor = [dict(kind='deferred',reason='omitted'),dict(kind='harbor',owner='two'),dict(kind='harbor',owner='unused')]
datasets = [dict(owner='unused',document=dict(cases=[1]*6)),dict(owner='three',document=dict(cases=[1]))]
with patch.object(m,'harbor_records',return_value=iter(harbor)), patch.object(m,'dataset_records',return_value=iter(datasets)):
    batch = list(m.select_records(db,groups,owners,1))
assert len(batch)==4 and {u['username'] for u in batch[0]['users']}=={'one','two','three'}
assert batch[0]['sourceUsernames']==['one','three','two','unused']
assert batch[-1]['bundle']['rootExecutionId']=='a'
db.executescript("""
CREATE TABLE Collaboration(id TEXT, user TEXT, collaborationId TEXT, sourceType TEXT);
CREATE TABLE CollaborationEvent(id TEXT,user TEXT,collaborationId TEXT,eventId TEXT,receivedAt INTEGER,
    bodyJson TEXT,collaborationDbId TEXT,sourceType TEXT);
CREATE TABLE CollaborationSessionBinding(id TEXT,user TEXT,collaborationId TEXT,sessionId TEXT,createdAt INTEGER,
    traceSessionId TEXT,eventClock TEXT);
INSERT INTO Collaboration VALUES ('c','one','team','reported');
INSERT INTO CollaborationEvent VALUES ('e','one','team','entry',2000,'{"eventId":"entry","collaborationId":"team"}','c','reported');
INSERT INTO CollaborationSessionBinding VALUES ('b','one','team','session',1000,'trace',NULL);
INSERT INTO CollaborationSessionBinding VALUES ('wrong','other','team','session',1000,'trace',NULL);
""")
collab=list(m.collaboration_records(db,m.iso_millis))
assert [r['kind'] for r in collab]==['collaborationBinding','deferred','collaborationEvent']
assert collab[0]['parentId']=='c' and collab[1]['reason']=='missing-owned-collaboration'
with tempfile.TemporaryDirectory() as tmp:
    path=pathlib.Path(tmp)
    with (path/'apply.jsonl').open('w') as f:
        for x in ({'source_sha256':'d'},{'account':'one','state':'created'},{'root':'a','state':'indexed'}):
            print(json.dumps(x),file=f)
    source=path/'apply.jsonl'
    with source.open('a') as f:
        print(json.dumps(dict(account='two', state='failed', error='storage-write-error')),file=f)
        print(json.dumps(dict(account='three', state='deferred', reason='identity-conflict')),file=f)
        print(json.dumps(dict(indexed=1,datasets=0,harbor=0,failed=1)),file=f)
    verify=path/'verified.jsonl'
    with verify.open('w') as f:
        print(json.dumps(dict(account='one',state='verified')),file=f)
        print(json.dumps(dict(root='a',state='verified')),file=f)
        print(json.dumps(dict(verified=2,verifyFailed=0)),file=f)
    stats=m.coverage(db,groups,path,{'User':4,'Execution':2,'Session':2,'Other':1},'d',verify)
    assert stats['counts']==dict(succeeded=3,failed=1,skipped=5,pending=0)
    assert stats['scan_complete'] and stats['source_rows']==9
    categories={g['category']:g for g in stats['skip_breakdown']}
    assert sum(g['rows'] for g in categories.values())==5
    assert any(r['tables']=={'Other':1} for g in categories.values() for r in g['reasons'])
    assert any(r['code']=='identity-conflict' for g in categories.values() for r in g['reasons'])
    text=(path/'skipped-reasons.txt').read_text()
    assert 'Other 1' in text and 'identity-conflict' in text and 'must-not-leak' not in text
    import subprocess
    def explain(summary_path):
        return subprocess.run([sys.executable,'-B','tools/data-migration/skip_report.py',str(summary_path)],
                              capture_output=True,text=True)
    cli=explain(path/'summary.json')
    assert cli.returncode==0 and cli.stdout==text
    raw=(path/'coverage.jsonl').read_text()
    assert 'must-not-leak' not in raw and len(raw.splitlines())==10
    with (path/'failed-verify.jsonl').open('w') as f:
        print(json.dumps(dict(root='a',state='verify-failed', error='unavailable')),file=f)
    stats=m.coverage(db,groups,path,{'User':4,'Execution':2,'Session':2,'Other':1},'d',path/'failed-verify.jsonl',prefix='retry-')
    assert stats['counts']==dict(succeeded=0, failed=3, skipped=5,pending=1)
    assert not stats['scan_complete']
    assert explain(path/'retry-summary.json').stdout==(path/'retry-skipped-reasons.txt').read_text()
    changed=stats.copy()
    changed['counts']=dict(stats['counts'],skipped=0)
    (path/'retry-summary.json').write_text(json.dumps(changed))
    assert explain(path/'retry-summary.json').returncode!=0
    def check_worker(command,env,output,header,records):
        first, account, second = records
        assert first == dict(kind='verify-header',source='d',detailed=True)
        assert account==dict(kind='verify',owner='one',record=dict(account='one',state='created'))
        assert second['kind']=='verify' and second['owner']=='one'
        assert second['bundle']==batch[-1]['bundle']
        output.write_text(json.dumps(dict(verified=2)))
        return 0
    original=source.read_bytes()
    with patch.object(m,'run_worker',side_effect=check_worker) as worker:
        assert m.verify_applied(db,source,path/'verify-again.jsonl','d',[],{})==1
        try:
            m.verify_applied(db,source,path/'bad.jsonl','wrong-snapshot',[],{})
        except ValueError as e:
            assert 'digests differ' in str(e)
        else:
            raise AssertionError('Snapshot mismatch was accepted')
        assert worker.call_count==1 and source.read_bytes()==original
`], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr || check.error?.message);
});


test('legacy collaborations round-trip through owner-scoped native records and refuse conflicting replay', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'witty-collaboration-'));
  const db = join(directory, 'platform.sqlite3');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(db, plan);
  const runner = createSqliteRunner(db, plan);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const service = collaborationHistory(runner, { async getTraceDetail() { throw Error('Unexpected trace read'); } });
  const ctx = { projectId: 'default', workspaceId: 'default', principalId: 'account:owner', requestId: 'test' };
  const stamp = '2025-06-18T12:20:00.000Z';
  const event = { collaborationId: 'team', eventId: 'e1', fromSessionId: 'from', toSessionId: 'to', description: 'example' };
  const link = { collaborationId: 'team', sessionId: 'from', traceSessionId: 't1' };
  for (const [kind, body] of [['collaborationEvent', event], ['collaborationBinding', link]] as const) {
    const saved = await service.apply(ctx, kind, body, stamp);
    assert.equal(saved.result, 'created');
    await service.verify(ctx, kind, saved);
    await assert.rejects(service.verify({ ...ctx, principalId: 'account:another' }, kind, saved));
    assert.equal((await service.apply(ctx, kind, body, stamp)).result, 'duplicate');
  }
  await assert.rejects(service.apply(ctx, 'collaborationEvent', { ...event, description: 'other' }, stamp));
  const debug = debugHistory(runner, createFilesystemArtifactStore(join(directory, 'artifacts')));
  const match = await debug.applyMatch(ctx, 'execution', { analyzed: true, interactionCount: 1 }, 'trace');
  assert.ok(match);
  await debug.verifyMatch(ctx, match);
  assert.equal(await debug.applyMatch(ctx, 'execution', { analyzed: true, interactionCount: 9 }, 'trace'), undefined);
  const report = { executionId: 'execution', generatedAt: stamp, interactionHash: 'legacy', rootCause: null,
    issues: [], findings: [], stats: { stepCount: 1, candidateWindowCount: 0, issueCount: 0, llmCallCount: 0, durationMs: 0 } };
  const item = { jobId: 'diagnostic-job-test', report, original: { ...report, schemaVersion: 1 } };
  const receipt = await debug.apply(ctx, item, 'trace');
  assert.deepEqual(await debug.apply(ctx, item, 'trace'), receipt);
  await debug.verify(ctx, receipt);
  await assert.rejects(debug.verify({ ...ctx, principalId: 'account:another' }, receipt));
  await assert.rejects(debug.apply(ctx, { ...item, original: { changed: true } }, 'trace'));

  const history = workspaceHistory(runner, ctx.projectId);
  const generator = { table: 'PlaygroundSession' as const, value: {
    id: 'skill-generator-test', title: 'Historical session', updatedAt: stamp,
    files: { 'notes.txt': { content: 'Original', createdAt: stamp, modifiedAt: stamp } },
    messages: [{ id: 'first-message', role: 'user' as const, content: 'A question' }],
  } };
  const privateReceipt = await history.apply(ctx, generator);
  assert.ok(privateReceipt);
  assert.deepEqual(await history.apply(ctx, generator), privateReceipt);
  await assert.rejects(history.verify({ ...ctx, principalId: 'account:another' }, privateReceipt));
  const workbench = { table: 'SkillWorkbenchSession' as const, value: {
    id: 'wb-native-session-test', title: 'Workspace', updatedAt: stamp, stage: 'empty' as const,
    activeView: 'detail' as const, files: {}, source: null, generatorSessionId: generator.value.id,
  } };
  assert.equal(await history.apply({ ...ctx, principalId:'account:another' }, workbench), undefined);
  const workbenchReceipt = await history.apply(ctx, workbench);
  assert.ok(workbenchReceipt);
  await history.verify(ctx, workbenchReceipt);
  await assert.rejects(history.verify({ ...ctx, principalId: 'account:another' }, workbenchReceipt));
  const live = createSkillGeneratorRecords(runner, ctx.projectId);
  await live.update(ctx, generator.value.id, record => { record.title = 'Edited by the owner'; });
  await assert.rejects(history.apply(ctx, generator));
  assert.equal((await live.read(ctx, generator.value.id)).title, 'Edited by the owner');
  await live.remove(ctx, generator.value.id);
  await assert.rejects(history.apply(ctx, generator));
  await assert.rejects(live.read(ctx, generator.value.id));

  const scores = scoreHistory(runner,ctx.projectId);
  const evaluator = {key:'custom-example',version:'legacy'};
  const source = {id:'b9594f01-d4f8-4cf9-8948-70ffe7941155',jobId:'77b06627-9cd2-4bd2-838f-1ad58cc5d1d0',
    name:'Previous evaluation',createdAt:stamp.replace('Z','+00:00'),evaluators:[evaluator],
    cases:[{id:'first',executionId:'e1',input:'question',output:'answer',reference:'expected answer'}],
    results:[{caseId:'first',evaluator,status:'scored' as const,score:85,minimum:0,maximum:100}]};
  const linked = async () => ({traceId:'a'.repeat(32),spanId:'b'.repeat(16),revision:'c'.repeat(64)});
  assert.equal(await scores.apply(ctx,source,async () => undefined),undefined);
  const saved = await scores.apply(ctx,source,linked);
  assert.ok(saved);
  await scores.verify(ctx,saved);
  assert.deepEqual(await scores.apply(ctx,source,linked),saved);
  await assert.rejects(scores.verify({...ctx,principalId:'account:other'},saved));
  await assert.rejects(scores.apply(ctx,{...source,results:[{...source.results[0],score:86}]},linked));
  await scores.verify(ctx,saved);
});

test('selects one final retry only for complete chains and refuses unsafe attachment paths', () => {
  const run = spawnSync('python3', ['-B','-c', `
from pathlib import Path
import sys
sys.path.insert(0,'tools/data-migration')
import json
from harbor_history import check_frozen_case, latest_run
from stage_witty_files import path_for
def row(key,parent=None): return {'id':key,'retryOfRunId':parent}
assert latest_run([row('b','a'),row('a')])['id']=='b'
assert latest_run([{'id':'r2','retryOfEvaluationId':'r1'},{'id':'r1','retryOfEvaluationId':None}],'retryOfEvaluationId')['id']=='r2'
cfg=dict(caseIds=['frozen'],clientId='device',adapterKey='swe-bench',evaluatorKey='swe-bench',runConfig={},datasetContentHash='hash')
public={'instanceId':'case-1'}
env=dict(context=dict(experimentId='exp',caseId='c',runId='r'),benchmark={'key':'swe-bench'},agentConfig={},task={'benchmarkPayload':public})
run=dict(ordinal=0,id='r',experimentId='exp',datasetCaseId=None,adapterKey='swe-bench',clientId='device',
    taskEnvelopeJson=json.dumps(env),publicPayloadJson=json.dumps(public),privatePayloadJson='{}',status='evaluated')
req=dict(benchmark={'key':'swe-bench'},evaluator={'key':'swe-bench'},context=dict(datasetContentHash='hash',caseId='c',experimentId='exp'),executionRunId='r',evaluationId='v')
result=dict(status='done',score=80,verdict='pass',summary='ok')
ev=dict(id='v',status='completed',adapterKey='swe-bench',evaluatorKey='swe-bench',requestJson=json.dumps(req),normalizedResultJson=json.dumps(result))
case=dict(id='c',caseValuesJson=json.dumps(public))
assert check_frozen_case(cfg,case,run,ev,result,set())=='case-1'
for donor,changed in [(run,dict(experimentId='another')), (ev,dict(requestJson=json.dumps(dict(req,executionRunId='other')))),
                      (result,dict(score=1)), (run,dict(ordinal=1))]:
    try: check_frozen_case(cfg,case,run|changed if donor is run else run,ev|changed if donor is ev else ev,result|changed if donor is result else result,set())
    except ValueError: pass
    else: raise AssertionError('Inconsistent frozen benchmark accepted')
for invalid in ([row('a'),row('b')], [row('a','b'),row('b','a')], [row('b','missing')], [row('a'),row('b','a'),row('c','a')]):
    try: latest_run(invalid)
    except ValueError: pass
    else: raise AssertionError('ambiguous retry was selected')
for name in ('/etc/passwd','harbor/../outside','benchmark-artifacts//x'):
    try: path_for(Path('/tmp'),name)
    except ValueError: pass
    else: raise AssertionError('unsafe file path')
`], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('generic Benchmark replay checks the stored creation digest before inserting an existing primary key', async () => {
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'test' };
  const createdAt = '2026-01-01T00:00:00.000Z';
  const source = { id: 'experiment', name: 'Example', state: 'done', datasetId: 'ds', datasetName: 'Dataset',
    clientId: 'client', platform: 'linux', agent: 'agent', model: 'model', timeoutSeconds: 30, concurrency: 1,
    createdAt, cases: [{ id: 'case1', taskId: 't1', datasetVersion: '1', input: 'Example' }] };
  const manifest = { id: 'ds', name: 'Dataset', revision: '1', createdAt, adapterKey: 'orders', evaluatorKey: 'orders',
    requiredArtifacts: [], cases: [{ id: 'case1', externalCaseId: 't1', input: 'Example', executionPayload: {}, evaluationPayload: {} }] };
  let prior: {key: string; digest: string; row: NativeBenchmarkExperiment} | undefined;
  const records: Pick<NativeBenchmarkRecords,'created' | 'create'> = {
    async created(_, key, digest) {
      if (!prior || prior.key !== key) return;
      assert.equal(digest, prior.digest, 'creation digest differs');
      return prior.row;
    },
    async create(_, row, key, digest) {
      assert.equal(prior, undefined, 'attempted a duplicate insert');
      prior = {row, key, digest};
      return row;
    },
  };
  const first = await saveCompletedBenchmark(context, records, source, manifest);
  assert.deepEqual(await saveCompletedBenchmark(context, records, source, manifest), first);
  await assert.rejects(saveCompletedBenchmark(context, records, {...source, name: 'Changed'}, manifest), /creation digest differs/);
});

test('full online orchestration writes a reconciled final report after a partial worker failure', () => {
  const check = spawnSync('python3', ['-B', '-c', `
import json, pathlib, sqlite3, sys, tempfile
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0,'tools/data-migration')
import online_witty as m
with tempfile.TemporaryDirectory() as tmp:
    root=pathlib.Path(tmp)
    source=root/'old.db'
    db=sqlite3.connect(source)
    db.executescript("""
        CREATE TABLE User(username TEXT, disabledAt INTEGER);
        INSERT INTO User VALUES('a',NULL);
        CREATE TABLE Execution(id TEXT,user TEXT,taskId TEXT,parentExecutionId TEXT,timestamp INTEGER);
        INSERT INTO Execution VALUES('x','a','t',NULL,1000);
        CREATE TABLE Session(id TEXT,user TEXT,taskId TEXT);
        CREATE TABLE Incompatible(id TEXT);
        INSERT INTO Incompatible VALUES('keep');
    """)
    db.close()
    def select(db,groups,owners,limit,include_files=False):
        yield dict(kind='accounts',users=[dict(username='a',disabledAt=None)],online=True)
        yield dict(kind='execution',owner='a')
    def worker(command,env,output,header,records):
        items=list(records)
        with output.open('x') as f:
            m.write_json(f,header)
            if items[0]['kind']=='accounts':
                m.write_json(f,dict(account='a',state='created'))
                m.write_json(f,dict(root='x',state='failed',error='test'))
                m.write_json(f,dict(indexed=0,datasets=0,harbor=0,failed=1))
                return 1
            assert items==[dict(kind='verify-header',source=header['source_sha256'],detailed=True),
                           dict(kind='verify',owner='a',record=dict(account='a',state='created'))]
            m.write_json(f,dict(account='a',state='verified'))
            m.write_json(f,dict(verified=1, verifyFailed=0))
            return 0
    args=SimpleNamespace(source=source,api_container='api',artifact_dir=None,report_parent=root,verify_report=None,sample=None,all_supported=True,show_target=False,confirm_target='target-a')
    with patch.object(m,'runtime',return_value=([],{},root)),patch.object(m,'inspect_target',return_value={'confirmation':'target-a'}),patch.object(m,'select_records',side_effect=select),patch.object(m,'run_worker',side_effect=worker):
        with patch.object(m,'monotonic',side_effect=[50,3773.456]):
            assert m.migrate(args)==1
        args.verify_report=next(root.glob('witty-online-*/apply.jsonl'))
        args.report_parent=None
        with patch.object(m,'monotonic',side_effect=[7200,7200.125]):
            assert m.migrate(args)==1
    summary=json.loads(next(root.glob('witty-online-*/summary.json')).read_text())
    assert summary['scan_complete'] and summary['counts']==dict(succeeded=1,failed=1,skipped=1,pending=0)
    assert summary['elapsed_seconds']==3723.456
    recheck=json.loads(next(root.glob('witty-online-*/recheck-*-summary.json')).read_text())
    assert recheck['elapsed_seconds']==0.125
`], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr || check.error?.message);
  assert.match(check.stdout, /迁移总耗时 01:02:03\.456（3723\.456 秒）/);
  assert.match(check.stdout, /回读校验耗时 00:00:00\.125（0\.125 秒）/);
});

test('multiple API deployments require selection and a fingerprint mismatch blocks before opening the source', () => {
  const probe = spawnSync('python3', ['-B','-c', `
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0,'tools/data-migration')
import online_witty as m
with patch.object(m.subprocess,'check_output',return_value='api-a\\napi-b\\n'):
    try: m.runtime(None)
    except ValueError as err: assert 'api-a, api-b' in str(err)
    else: raise AssertionError('ambiguous target accepted')
args=SimpleNamespace(api_container='api-b',artifact_dir=None,source=Path('/absent'),show_target=False,confirm_target='a',verify_report=None)
with patch.object(m,'runtime',return_value=([],{},Path('/absent'))), patch.object(m,'inspect_target',return_value={'confirmation':'b'}), patch.object(m,'run_worker') as worker:
    try: m.migrate(args)
    except ValueError as err: assert 'confirmation' in str(err)
    else: raise AssertionError('wrong target accepted')
    worker.assert_not_called()
`], { encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  assert.match(probe.stdout, /迁移总耗时 /);
});

test('Witty target confirmation binds the S3 endpoint and bucket but excludes credentials', async t => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'witty-target-'));
  const path = join(directory, 'target.sqlite3');
  t.after(() => rm(directory, { recursive: true, force: true }));
  await migrateSqlite(path, readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  const server = createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify({ db: 'default', server: 'analytics', tableId: 'table' }));
  }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const env = { PATH: process.env.PATH, WITTY_DIRECT: '1', SQLITE_PATH: path,
    WITTY_DEPLOYMENT: JSON.stringify({ sharedMounts: [directory] }), PLATFORM_DATA_DIRECTORY: directory,
    CLICKHOUSE_URL: 'http://127.0.0.1:' + address.port, STORAGE_ARTIFACT_ADAPTER: 's3',
    OBS_URL: 'https://objects.example', OBS_BUCKET: 'private-bucket', OBS_ACCESS_KEY: 'test-key', OBS_SECRET_KEY: 'test-secret' };
  async function inspect(overrides: NodeJS.ProcessEnv = {}) {
    const { stdout } = await promisify(execFile)(process.execPath,
      ['--import', 'tsx', 'tools/data-migration/import-records.ts', '--show-target', '--check-import'],
      { env: { ...env, ...overrides } });
    assert.doesNotMatch(stdout, /test-key|test-secret|rotated-secret/);
    return JSON.parse(stdout);
  }
  const target = await inspect();
  assert.deepEqual(target.artifacts, { bucket: 'private-bucket', host: 'objects.example', port: 443, useSSL: true });
  assert.equal((await inspect({ OBS_SECRET_KEY: 'rotated-secret' })).confirmation, target.confirmation);
  assert.notEqual((await inspect({ OBS_BUCKET: 'another-bucket' })).confirmation, target.confirmation);
  assert.notEqual((await inspect({ OBS_URL: 'https://objects.example:9000' })).confirmation, target.confirmation);
});

test('direct Witty preparation rejects missing S3 configuration before touching either database', () => {
  const probe = spawnSync(process.execPath, ['--import', 'tsx', 'tools/data-migration/import-records.ts', '--prepare-direct'], {
    encoding: 'utf8', env: { PATH: process.env.PATH, WITTY_DIRECT: '1', STORAGE_ARTIFACT_ADAPTER: 's3' },
  });
  assert.equal(probe.status, 1);
  assert.match(probe.stderr, /OBS_URL is required/);
});

test('Witty workers use the selected artifact backend without passing credentials in Docker arguments', () => {
  const probe = spawnSync('python3', ['-B', '-c', `
import json, os, sys, tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0, 'tools/data-migration')
import online_witty as online
import direct_witty as direct

storage = dict(STORAGE_ARTIFACT_ADAPTER='s3', OBS_URL='https://objects.example', OBS_BUCKET='artifacts',
    OBS_REGION='test', OBS_ACCESS_KEY='test-key', OBS_SECRET_KEY='private=secret', OBS_SECURE='true', OBS_TLS_VERIFY='true')

def worker(plan):
    command, env, _ = plan
    assert not any('private=secret' in arg or 'test-key' in arg for arg in command)
    keys = {command[i+1] for i, value in enumerate(command) if value == '-e'}
    return {k: env[k] for k in keys if k in ('STORAGE_ARTIFACT_ADAPTER', 'PLATFORM_DATA_DIRECTORY') or k.startswith('OBS_')}

def running(config):
    info = dict(Id='id', Name='/api', Image='image', State=dict(Running=True, Health=dict(Status='healthy')),
        Mounts=[dict(Source='/mnt/test', Destination='/data', Type='bind', RW=True)],
        Config=dict(User='1000', Labels={'com.docker.compose.service':'api'},
            Env=[k+'='+v for k,v in config.items()] + ['OBS_OTHER=not-an-artifact-setting']))
    with patch.object(online.subprocess, 'check_output', return_value=json.dumps([info])):
        return worker(online.runtime('api'))

with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, dict(storage, OBS_OTHER='host-only')):
    args = SimpleNamespace(target_data_dir=Path(directory), source=Path('source.db'), artifact_dir=None,
        network='none', worker_image='witty-test')
    def offline():
        settings = direct.database_settings('sqlite://'+directory+'/target.db', 'http://localhost:8123/default')
        return worker(direct.connection(args, settings))
    api = dict(storage, OBS_BUCKET='api-bucket', OBS_SECRET_KEY='api=private=secret')
    expected = dict(api, PLATFORM_DATA_DIRECTORY='/data')
    assert running(dict(api, PLATFORM_DATA_DIRECTORY='./data')) == expected
    assert running(dict(api, PLATFORM_DATA_DIRECTORY='/host/path')) == expected
    assert running(api) == expected
    assert offline() == storage
    local = dict(STORAGE_ARTIFACT_ADAPTER='filesystem')
    assert running(dict(storage, **local)) == local
    with patch.dict(os.environ, local):
        assert offline() == local
`], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(probe.status, 0, probe.stderr);
});

test('an interrupted online S3 import reuses accounts recorded on the shared data volume', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'witty-s3-retry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'target.sqlite3');
  await migrateSqlite(path, readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  const env = { PATH: process.env.PATH, SQLITE_PATH: path, CLICKHOUSE_URL: 'http://127.0.0.1:1',
    PLATFORM_LOCAL_ACCOUNT_ADMIN: 'operator', PLATFORM_LOCAL_ACCOUNT_PASSWORD: 'test-operator-password',
    PLATFORM_DATA_DIRECTORY: directory, STORAGE_ARTIFACT_ADAPTER: 's3', OBS_URL: 'https://objects.example',
    OBS_BUCKET: 'artifacts', OBS_ACCESS_KEY: 'test-key', OBS_SECRET_KEY: 'test-secret' };
  const accounts = { kind: 'accounts', online: true, source: 'snapshot', users: [{ username: 'reader' }] };
  function worker(...records: object[]) {
    return spawnSync(process.execPath, ['--import', 'tsx', 'tools/data-migration/import-records.ts'], {
      env, encoding: 'utf8', input: records.map(record => JSON.stringify(record)).join('\n') + '\n',
    });
  }
  const interrupted = worker(accounts);
  assert.equal(interrupted.status, 1);
  assert.match(interrupted.stderr, /Incomplete input stream/);
  const ledger = JSON.parse(await readFile(join(directory, '.witty-online-accounts.json'), 'utf8'));
  assert.ok(Object.hasOwn(ledger.accounts, 'reader'));
  const retry = worker(accounts, { kind: 'end' });
  assert.equal(retry.status, 2, retry.stderr + retry.stdout);
  assert.deepEqual(JSON.parse(retry.stdout.split('\n')[0]), { account: 'reader', state: 'reused' });
});

test('direct migration uses only the supplied database targets and passes secrets outside the Docker arguments', () => {
  const probe = spawnSync('python3', ['-B', '-c', `
import sys, tempfile
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0, 'tools/data-migration')
import direct_witty as m
import contextlib, io, runpy
from unittest.mock import patch
pg = 'postgresql://operator:test%40secret@tx.example:15432/control'
ch = 'https://analyst:test%23secret@ch.example:8443/analytics'
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    args = SimpleNamespace(target_data_dir=root,source=root/'source.db',artifact_dir=None,
        worker_image='witty-test',network='host',system_dataset_owner=None)
    args.source.touch()
    command, env, _ = m.connection(args, m.database_settings(pg, ch))
    assert env['POSTGRESQL_URL'] == pg and env['CLICKHOUSE_URL'] == 'https://ch.example:8443'
    assert env['CLICKHOUSE_DATABASE'] == 'analytics' and env['CLICKHOUSE_PASSWORD'] == 'test#secret'
    assert env['OPENGAUSS_URL'] == env['MARIADB_URL'] == ''
    assert env['PLATFORM_ARTIFACT_DIRECTORY'] == '/data/artifacts'
    assert all(env['STORAGE_' + kind + '_ADAPTER'] == '' for kind in ('TRANSACTIONAL', 'ANALYTICAL', 'ARTIFACT', 'CACHE'))
    assert '--volumes-from' not in command and 'PLATFORM_LOCAL_ACCOUNT_PASSWORD' not in command
    assert not any('secret' in arg for arg in command) and command[:2] == ['docker','run']
    # Exercise the actual CLI without contacting a database. Both forms must produce identical driver settings.
    from urllib.parse import unquote, urlsplit
    secret = 'p:a@# %/密'
    script = str(Path('tools/data-migration/direct_witty.py'))
    inputs = ['analyst', 'operator']
    for inline in (True, False):
        users = [name + ':' + secret if inline else name for name in inputs]
        argv = [script,'--source',str(args.source),'--postgresql','http://[::1]:15432',users[0],
                '--clickhouse','http://127.0.0.1:8123',users[1],'--target-data-dir',str(root),
                '--system-dataset-owner','migration-operator']
        stdout = io.StringIO()
        with patch.object(sys,'argv',argv), patch('getpass.getpass',return_value=secret) as prompt, patch('online_witty.migrate',return_value=0) as migrate, contextlib.redirect_stdout(stdout):
            try: runpy.run_path(script,run_name='__main__')
            except SystemExit as exc: assert exc.code == 0
        parsed, (command, env, _) = migrate.call_args.args
        dsn = urlsplit(env['POSTGRESQL_URL'])
        assert (dsn.scheme,dsn.hostname,dsn.port,dsn.path,dsn.username,unquote(dsn.password)) == ('postgresql','::1',15432,'/agent_insight','analyst',secret)
        assert (env['CLICKHOUSE_URL'],env['CLICKHOUSE_DATABASE'],env['CLICKHOUSE_USER'],env['CLICKHOUSE_PASSWORD']) == ('http://127.0.0.1:8123','default','operator',secret)
        assert parsed.system_dataset_owner == 'migration-operator' and secret not in stdout.getvalue() and secret not in ' '.join(command)
        assert prompt.call_count == (0 if inline else 2)
    for flags, key, scheme in [('--opengauss', 'OPENGAUSS_URL', 'postgresql'), ('--mariadb', 'MARIADB_URL', 'mariadb')]:
        argv = [script,'--source',str(args.source),flags,flags[2:]+'://tx.example:12345/custom','custom_user',
                '--clickhouse','https://ch.example:8443/analytics','read_write','--target-data-dir',str(root)]
        with patch.object(sys,'argv',argv), patch('getpass.getpass',return_value=secret), patch('online_witty.migrate',return_value=0) as migrator, contextlib.redirect_stdout(io.StringIO()):
            try: runpy.run_path(script,run_name='__main__')
            except SystemExit as exc: assert exc.code==0
        _,(_,runtime_env,_)=migrator.call_args.args
        conn=urlsplit(runtime_env[key])
        assert (conn.scheme,conn.username,unquote(conn.password),conn.path)==(scheme,'custom_user',secret,'/custom')
    explicit = m.database_settings(m.endpoint_url('PostgreSQL','postgresql://p:5432/other','u:p'),
                                   m.endpoint_url('ClickHouse','https://ch:8443/analytics','c:p'))
    assert explicit['POSTGRESQL_URL'].endswith('/other') and explicit['CLICKHOUSE_DATABASE'] == 'analytics'
    for invalid in ('https://ch/a?database=b','http://ch/a?unused=q','ftp://ch/db'):
        try: m.database_settings(pg, invalid)
        except ValueError: pass
        else: raise AssertionError(invalid)
    try: m.connection(args, m.database_settings('sqlite://' + str(args.source), ch))
    except ValueError: pass
    else: raise AssertionError('same SQLite source and destination accepted')
`], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(probe.status, 0, probe.stderr);
});
