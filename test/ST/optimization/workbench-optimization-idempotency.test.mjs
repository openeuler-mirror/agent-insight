import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createSqliteRunner } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/session.ts';
import { migrateSqlite } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance.ts';
import { readSchemaPlan } from '../../../packages/core/foundation/storage/schema/schema-plan.ts';
import { createErrorReporter } from '../../../packages/core/foundation/common/errors/runtime.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkbenchQualityRecords } from '../../../packages/core/evaluation/adapters/workbench-quality-postgresql.ts';
import { createNativeWorkbenchQuality } from '../../../packages/core/evaluation/application/workbench-quality-native.ts';
import { skillEdits } from '../../../packages/core/optimization/application/skill-edits.ts';
import { createWorkbenchRecords } from '../../../packages/core/evaluation/adapters/workbench-native-postgresql.ts';
import { createNativeWorkbench } from '../../../packages/core/evaluation/application/workbench-native.ts';
import { createSkillOptimizationSessionRecords } from '../../../packages/core/optimization/adapters/skill-optimization-session-records.ts';
import { createSkillOptimizationSessions } from '../../../packages/core/optimization/application/skill-optimization-sessions.ts';
import { createWorkbenchWorkspace } from '../../../packages/core/optimization/application/workbench-workspace.ts';

const context={projectId:'default',workspaceId:'default',principalId:'owner',requestId:'workspace-replica-test'};
const files={'SKILL.md':'# A Skill with explicit steps'};
const logger={log(){}};
async function setup(t) {
 const dir=await mkdtemp(join(tmpdir(),'workbench-idempotency-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const filename=join(dir,'db.sqlite'),plan=readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
 await migrateSqlite(filename,plan);
 const catalog={async getVersion(_c,name,version){return {skill:{id:'skill-'+name,revision:String(version),digest:'sha256:'+createHash('sha256').update(name+version).digest('hex')},fileContents:files};}};
 function instance() {
  const runner=createSqliteRunner(filename,plan);t.after(()=>runner.close());
  const records=createSkillOptimizationSessionRecords(runner,async()=>{throw new Error('Publication is not part of session creation');});
  const optimization=createSkillOptimizationSessions({projectId:'default',catalog,records,
   inspect(){return {issues:[{id:'issue',summary:'Review a step',severity:'high',evidence:'Recorded step',path:'SKILL.md',dimension:'workflow',suggestedFix:'Improve the step'}],redacted:new Map(),highIssueCount:1};},
   resolution(){return {async read(){return {};}};},async bindCompletion(){throw new Error('No model is needed to create a session');}});
  const workbench=createNativeWorkbench({records:createWorkbenchRecords(runner),catalog,datasets:{},evaluators:{},observation:{},evidence:{},reporter:createErrorReporter(logger)}).service;
  const workspace=createWorkbenchWorkspace(workbench,{...catalog,...optimization},{});
  return {optimization,workbench,workspace,quality:createWorkbenchQualityRecords(runner)};
 }
 return {a:instance(),b:instance(),instance};
}
async function workspace(app) {
 const session=await app.workbench.createSession(context,'Workspace');
 await app.workbench.attachWorkspaceSkill(context,session.id,{name:'sample',version:1,source:'management',files});
 return session.id;
}

test('two independently connected workspace services create and link one optimization session',async t=>{
 const {a,b}=await setup(t);const id=await workspace(a);
 const results=await Promise.all([a.workspace.beginOptimization(context,id),b.workspace.beginOptimization(context,id)]);
 assert.equal(results[0].optSessionId,results[1].optSessionId);
 assert.equal((await a.optimization.listSessions(context,'sample',1)).length,1);
 assert.equal((await b.workbench.getSession(context,id)).optSessionId,results[0].optSessionId);
 const plan=await a.optimization.createPlan(context,results[0].optSessionId,'sample',1);
 assert.equal((await b.optimization.editPlanItem(context,plan.items[0].id,{route:'backlog'})).targetFile,null);
});

test('retry after creation but before linking and service restart reuses the durable creation receipt',async t=>{
 const {a,b,instance}=await setup(t);const id=await workspace(a);
 const interrupted=createWorkbenchWorkspace({...a.workbench,async linkWorkspaceSession(){throw new Error('Interrupted between modules');}},
  {getVersion:async()=>{},...a.optimization},{});
 await assert.rejects(interrupted.beginOptimization(context,id),/Interrupted between modules/);
 const before=await b.optimization.listSessions(context,'sample',1);assert.equal(before.length,1);
 const restarted=instance();const result=await restarted.workspace.beginOptimization(context,id);
 assert.equal(result.optSessionId,before[0].id);
 assert.equal((await restarted.optimization.listSessions(context,'sample',1)).length,1);
});

test('keyed session creation validates scope and fingerprint and never resurrects closed sessions',async t=>{
 const {a,b}=await setup(t);
 const first=await a.optimization.openSession(context,'sample',1,'fixed-key');
 assert.equal((await b.optimization.openSession(context,'sample',1,'fixed-key')).id,first.id);
 await assert.rejects(b.optimization.openSession(context,'sample',2,'fixed-key'),e=>e.definition?.category==='conflict');
 const other={...context,principalId:'another-owner'};
 assert.notEqual((await b.optimization.openSession(other,'sample',1,'fixed-key')).id,first.id);
 await assert.rejects(b.optimization.getSession(other,first.id));
 await a.optimization.closeSession(context,first.id);
 await assert.rejects(b.optimization.openSession(context,'sample',2,'fixed-key'),e=>e.definition?.category==='conflict');
 await assert.rejects(b.optimization.openSession(context,'sample',1,'fixed-key'),e=>e.definition?.category==='not-found');
 assert.equal((await b.optimization.listSessions(context,'sample',1)).length,0);
 assert.notEqual((await a.optimization.openSession(context,'sample',1)).id,(await b.optimization.openSession(context,'sample',1)).id);
 await assert.rejects(a.optimization.openSession(context,'sample',1,''));
});

test('a stale optimization start cannot link a session after the workspace Skill changes',async t=>{
 const {a,b}=await setup(t);const id=await workspace(a);
 const app=createWorkbenchWorkspace(a.workbench,{...a.optimization,async openSession(...args){
  const result=await a.optimization.openSession(...args);
  await b.workbench.attachWorkspaceSkill(context,id,{name:'sample',version:2,source:'management',files});
  return result;
 }},{});
 await assert.rejects(app.beginOptimization(context,id),e=>e.definition?.category==='conflict');
 const saved=await b.workbench.getSession(context,id);assert.equal(saved.workVersion,2);assert.equal(saved.optSessionId,undefined);
 const result=await b.workspace.beginOptimization(context,id);assert.equal((await a.optimization.getSession(context,result.optSessionId)).baseVersion,2);
});

test('a reserved repair attempt survives a lease handoff and is never replayed or written after cancellation', async t => {
  const { a, b } = await setup(t);
  const id = await workspace(a);
  let calls = 0;
  const worker = app => createNativeWorkbenchQuality({
    records: app.quality, edits: skillEdits, getSession: app.workbench.getSession,
    async staticReviewModel() {},
    async bindRepair() { return async () => { calls++; throw Error('must not replay'); }; },
  });
  const asset = { name: 'sample', version: 1, sessionId: id };
  const source = await worker(a).runStaticEvaluation(context, asset, false, 'source');
  const evaluation = source.overview.evaluation.id;
  const task = await worker(a).repairStaticQuality(context, id, evaluation, 'first');
  const lease = await a.quality.claim(context, 250);
  const progress = { attempt: 1, batch: 1, batches: 1, issueCount: 2, stage: 'editing', calls: [] };
  assert.equal(await a.quality.checkpoint(context, { ...lease.record, progress }, lease.token), true);
  await delay(320);
  assert.equal(await worker(b).workOnce(context), true);
  const previous = await b.quality.get(context, task.optSessionId);
  assert.equal(previous.status, 'optimization_failed');
  assert.equal(previous.progress.attempt, 1);
  assert.equal(await a.quality.finish(context, lease.record, lease.token), false);
  await worker(b).repairStaticQuality(context, id, evaluation, 'manual-retry');
  const retry = await b.quality.claim(context, 5000);
  assert.equal(retry.record.progress, undefined);
  await worker(a).cancelRepair(context, id, task.task.id);
  assert.equal(await b.quality.checkpoint(context, retry.record, retry.token), false);
  assert.equal(await b.quality.finish(context, retry.record, retry.token), false);
  assert.equal((await a.quality.get(context, task.optSessionId)).status, 'optimization_cancelled');
  assert.equal(calls, 0);
});
