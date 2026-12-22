import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createSqliteRunner } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/session.ts';
import { migrateSqlite } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance.ts';
import { readSchemaPlan } from '../../../packages/core/foundation/storage/schema/schema-plan.ts';
import { createFilesystemArtifactStore } from '../../../packages/core/foundation/storage/adapters/artifacts/filesystem/index.ts';
import { createTraceDiagnosisRecords } from '../../../packages/core/diagnosis/adapters/trace-diagnosis-run-records.ts';
import { createCaseDiagnosisTasks } from '../../../packages/core/diagnosis/application/experiment-case-diagnosis.ts';
import { createDiagnosisPluginRuns } from '../../../packages/core/diagnosis/application/diagnosis-plugin-runs.ts';
import { createDiagnosisEvidenceAccess } from '../../../packages/core/diagnosis/application/diagnosis-evidence.ts';
import { createDiagnosisPluginRegistry } from '../../../extensions/diagnosis/analyzers/registry.ts';
import { readCaseDiagnosisContext } from '../../../packages/core/diagnosis/interfaces/case-diagnosis-context.ts';
import { collectDiagnosisSkills } from '../../../packages/core/diagnosis/application/analyze-trace.ts';
import { executionProjection } from '../../../packages/core/observation/application/indexed-observation.ts';
import { createDiagnosisPlugin } from '../../../extensions/diagnosis/analyzers/diagnosis/index.ts';
import { createToolAgentRuntime } from '../../../packages/core/foundation/agent-runtime/adapters/tool-agent.ts';
import { createLogger } from '../../../packages/core/foundation/common/logging/runtime.ts';
import { createRequire } from 'node:module';
// Load the same CommonJS error class that the server's TypeScript modules throw.
const { createErrorReporter, httpStatusForError } = createRequire(import.meta.url)('../../../packages/core/foundation/common/errors/runtime.ts');
import { createDiagnosisRunController } from '../../../apps/server/src/controllers/diagnosis/diagnosis-runs.ts';
import { createDiagnosisController } from '../../../apps/server/src/controllers/diagnosis/diagnosis.ts';
import { createProjectAccess, json } from '../../../apps/server/src/http/shared/project-request.ts';
import { createBootstrapAccess } from '../../../packages/core/project-auth/adapters/credentials/bootstrap-token.ts';
import { protocolModel, context, traceId, spans } from '../../support/diagnosis/pr711-model.ts';

async function* content(value) { yield Buffer.from(JSON.stringify(value)); }
test('PR711 diagnosis persists across REST replicas, fences leases, cancels workers and correlates one safe error with its log', {timeout:45_000}, async t=>{
  const directory=await mkdtemp(join(tmpdir(),'pr711-diagnosis-system-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const plan=readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  const filename=join(directory,'platform.sqlite');await migrateSqlite(filename,plan);
  const runners=[createSqliteRunner(filename,plan),createSqliteRunner(filename,plan)];t.after(async()=>{await Promise.all(runners.map(r=>r.close()));});
  const artifacts=createFilesystemArtifactStore(join(directory,'artifacts'));
  const snapshot=await artifacts.put(context,content({format:'agent-insight.trace-bundle',version:2,traceId,spans}));
  const observation={async getTraceDetail(){return {traceId,revision:'fixed-v1',spans};},async freeze(){return {traceId,revision:'fixed-v1',artifact:snapshot};},
    async getFrozenSnapshot(_context,id,ref){assert.equal(id,traceId);assert.equal(ref.id,snapshot.id);return {traceId,revision:'fixed-v1',artifact:snapshot};}};
  const logDirectory=join(directory,'logs');
  const logger=createLogger({minLevel:'debug',destination:{kind:'file',directory:logDirectory,maxFileBytes:1024*1024,maxTotalBytes:4*1024*1024,retentionDays:1}});
  const reporter=createErrorReporter(logger);
  const records=runners.map(createTraceDiagnosisRecords);
  function service(index,model=protocolModel('finding')) {
    const plugin=createDiagnosisPlugin({logger,instanceId:'replica-'+index,identify:executionProjection.identify,
      resolveSkills:async(_c,spans)=>collectDiagnosisSkills(spans),
      runtime:createToolAgentRuntime({logger,instanceId:'replica-'+index,complete:model.complete})});
    return createDiagnosisPluginRuns({records:records[index],artifacts,logger,instanceId:'replica-'+index,
      registry:createDiagnosisPluginRegistry([plugin]),defaultAnalyzer:plugin.descriptor.ref,
      evidence:createDiagnosisEvidenceAccess(observation,executionProjection,artifacts),selectModel:async()=> 'model-fixture',
      reportError:(error,owner,jobId)=>reporter.capture(error,{requestId:owner.requestId,module:'diagnosis',instanceId:'replica-'+index,jobId}).response});
  }
  const services=[service(0),service(1)];const token='fixture-diagnosis-project-token';
  const otherToken = 'fixture-other-account-token';
  const accountAccess = (token, principalId) => createProjectAccess(createBootstrapAccess({projectId:'default',token,principalId}));
  const ownerAccess = accountAccess(token, 'owner');
  const otherAccess = accountAccess(otherToken, 'other');
  const authorize = (req, ...args) => (req.headers.authorization === 'Bearer ' + otherToken ? otherAccess : ownerAccess)(req, ...args);
  const servers=services.map(s=>{
    const extra=createDiagnosisRunController({...s,listRuns:async(c,q)=>({items:await s.listRuns(c,q.executionId)}),startRun:(c,input,key)=>s.startRun(c,{evidence:input.evidence,executionId:input.executionId,analyzer:input.analyzer,options:input.options??{}},key)},authorize);const primary=createDiagnosisController(s,authorize);
    return createServer((req,res)=>{const requestId=context.requestId;const url=new URL(req.url,'http://platform');
      void extra(req,res,url,requestId).then(handled=>handled||primary(req,res,url,requestId)).then(handled=>{if(!handled)json(res,404,{});}).catch(error=>{
        const {category,response}=reporter.capture(error,{requestId,module:'diagnosis'});json(res,httpStatusForError(category),response);});});
  });
  for(const server of servers){server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));}
  const request=(replica,path,init={})=>fetch('http://127.0.0.1:'+servers[replica].address().port+'/v1/projects/default/diagnosis/'+path,
    {...init,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...init.headers}});
  const start=(key,body={executionId:traceId,anchors:[]})=>request(0,'runs',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify({executionId:body.executionId,options:{anchors:body.anchors??[]}})});
  const accepted=await start('first');assert.equal(accepted.status,202);const {id}=await accepted.json();
  assert.equal((await (await start('first')).json()).id,id);
  assert.equal((await start('first',{executionId:traceId,anchors:[1]})).status,409);
  assert.equal((await (await request(1,'runs/'+id)).json()).state,'queued');
  await services[1].workOnce(context);
  const completed=await (await request(0,'runs/'+id)).json();assert.equal(completed.state,'completed');assert.equal(completed.state,'completed');
  assert.equal(completed.findings.length,1);assert.equal(completed.findings[0].skill.version,2);
  const output=await (await request(0,'runs/'+id+'/artifacts/output')).json();assert.equal(output[0].fm_list[0].fm_type,'plan.req_omission');
  const trajectory=await (await request(1,'runs/'+id+'/artifacts/trajectory')).json();assert.equal(trajectory.events[0].output,'Export all three rows.');
  const source=await (await request(1,'runs/'+id+'/artifacts/source')).json();
  assert.equal(source.rootExecutionId,traceId+':'+spans[0].spanId);
  assert.match(JSON.stringify(source),/Export all three rows/);
  const activity=completed.protocol.events.filter(event=>event.type==='activity');assert.ok(activity.some(event=>/completed/.test(event.message)));
  assert.equal(completed.protocol.result.report.payload.summary.findingCount,1);assert.deepEqual(completed.protocol.result.report.payload.summary.modes,['plan.req_omission']);
  await assert.rejects(services[0].getArtifact({...context,principalId:'other'},id,'source'));
  await assert.rejects(services[0].getRun({...context,principalId:'other'},id));
  await assert.rejects(services[0].getArtifact({...context,principalId:'other'},id,'output'));
  const invalid=service(1,{async complete(){return {text:'invalid model content: private trace body'};}});
  const failedId=(await (await start('failed')).json()).id;await invalid.workOnce(context);
  const failed=await services[0].getRun(context,failedId);assert.equal(failed.state,'failed');assert.equal(failed.failure.code,'AGENT_RUNTIME_MODEL_OUTPUT_INVALID');
  const logs=(await Promise.all((await readdir(logDirectory)).filter(f=>f.endsWith('.ndjson')).map(f=>readFile(join(logDirectory,f),'utf8')))).join('');
  const failures=logs.split('\n').filter(Boolean).map(JSON.parse).filter(log=>log.error_id===failed.failure.error_id);
  assert.equal(failures.length,1);assert.equal(failures[0].job_id,failedId);assert.equal(failures[0].request_id,failed.failure.request_id);
  assert.doesNotMatch(logs,/private trace body|Export all three rows/);
  const cancelledId=(await (await start('cancelled')).json()).id;
  const cancelled=await (await request(1,'runs/'+cancelledId+'/stop',{method:'POST'})).json();assert.equal(cancelled.state,'cancelled');
  assert.equal(await services[0].workOnce(context),false);
  let entered;const started=new Promise(resolve=>{entered=resolve;});
  const waiting=service(1,{async complete(owner){entered();return new Promise((_resolve,reject)=>owner.signal.addEventListener('abort',()=>reject(owner.signal.reason),{once:true}));}});
  const runningId=(await (await start('running-cancel')).json()).id;const execution=waiting.workOnce(context);await started;
  await services[0].stopRun(context,runningId);await execution;assert.equal((await services[0].getRun(context,runningId)).state,'cancelled');
  await assert.rejects(services[0].deleteRuns({...context,principalId:'other'},[id]));
  const active=(await (await start('delete-active')).json()).id;
  await assert.rejects(services[0].deleteRuns(context,[id,active]),error=>error.definition?.code==='DIAGNOSIS_RUN_ACTIVE');
  assert.equal((await services[0].getRun(context,id)).state,'completed');
  await services[0].stopRun(context,active);
  assert.deepEqual((await services[1].deleteRuns(context,[id,failedId,active])).deletedIds,[id,failedId,active]);
  await assert.rejects(services[0].getArtifact(context,id,'output'));
  const caseJobs=createCaseDiagnosisTasks(services[0]);
  const caseSnapshot={experimentId:'experiment',caseId:'case',inputHash:'d'.repeat(64),input:'Export all three rows.',actualOutput:'Exported two rows.',referenceOutput:null,traceId,traceRevision:'fixed-v1',interactionCount:4,results:[{id:'score',evaluator:'fixture',score:0}]};
  const caseRun=await caseJobs.queueCaseRun(context,{analyzer:{key:'diagnosis',version:'2'},evidence:[{traceId,artifact:{id:snapshot.id,revision:snapshot.revision,digest:snapshot.digest}}]},'case',caseSnapshot);
  assert.equal((await services[0].getRun(context,caseRun.id)).state,'queued');
  await service(1).workOnce(context);
  const caseReport=await services[0].getRun(context,caseRun.id);assert.equal(caseReport.state,'completed',JSON.stringify(caseReport.failure));assert.equal(readCaseDiagnosisContext(caseReport).inputHash,caseSnapshot.inputHash);
  assert.equal((await services[1].getArtifact(context,caseRun.id,'validation')).passed,true);
  for (const outcome of ['failed', 'cancelled']) {
    await t.test('resume a ' + outcome + ' run from its published scan across REST replicas', async () => {
      const initial = protocolModel('finding');
      const resumed = protocolModel('finding', true);
      let scans = 0;
      let resumeCalls = 0;
      const checkpoint = Promise.withResolvers();
      const worker = service(1, {
        async complete(owner, prompt) {
          const restored = prompt.includes('The platform has restored and validated the completed anomaly scan');
          const model = restored ? resumed : initial;
          if (restored) resumeCalls++;
          const reply = await model.complete(owner, prompt);
          const action = JSON.parse(reply.text);
          if (action.script === 'diagnosis_stage.js' && action.args[0] === 'scan') scans++;
          if (!restored && action.tool === 'delegate') {
            checkpoint.resolve();
            if (outcome === 'failed') throw new Error('fixture interruption after published scan');
            return new Promise((_, reject) => owner.signal.addEventListener('abort', () => reject(owner.signal.reason), {once:true}));
          }
          return reply;
        },
      });
      const originalId = (await (await start('checkpoint-' + outcome)).json()).id;
      const work = worker.workOnce(context);
      await checkpoint.promise;
      if (outcome === 'cancelled') assert.equal((await request(0, 'runs/'+originalId+'/stop', {method:'POST'})).status, 200);
      await work;
      const readRun = async id => (await request(0, 'runs/'+id)).json();
      const original = await readRun(originalId);
      assert.equal(original.state, outcome);
      assert.equal(original.canResumeRootCause, true);
      assert.equal(scans, 1);
      const originalCalls = initial.calls;
      const resume = (replica, credential=token) => request(replica, 'runs/'+originalId+'/resume', {
        method:'POST', headers:{'Idempotency-Key':'retry-'+outcome, Authorization:'Bearer '+credential},
      });
      const countRuns = async () => (await (await request(0, 'runs')).json()).items.length;
      const before = await countRuns();
      assert.equal((await resume(1, otherToken)).status, 404);
      const otherRuns = await request(1, 'runs', {headers:{Authorization:'Bearer '+otherToken}});
      assert.deepEqual((await otherRuns.json()).items, []);
      assert.equal(await countRuns(), before);
      const first = await resume(0);
      assert.equal(first.status, 202);
      const {id: resumedId} = await first.json();
      assert.notEqual(resumedId, originalId);
      const retry = await resume(1);
      assert.equal(retry.status, 202);
      assert.equal((await retry.json()).id, resumedId);
      assert.equal(await countRuns(), before + 1);
      await worker.workOnce(context);
      const report = await readRun(resumedId);
      assert.equal(report.state, 'completed', JSON.stringify(report.failure));
      assert.equal(report.resumedFromRunId, originalId);
      assert.deepEqual(report.evidence, original.evidence);
      assert.equal(report.protocol.result.report.payload.summary.findingCount, 1);
      assert.equal((await readRun(originalId)).state, outcome);
      assert.ok(resumeCalls > 0);
      assert.equal(initial.calls, originalCalls);
      assert.equal(scans, 1, 'resuming must not ask the model to scan again');
    });
  }
  const fenced=await records[0].submit(context,'trace-diagnosis',{key:'fence',digest:'a'.repeat(64),fingerprint:'a'.repeat(64),input:{}});
  const old=await records[0].claim(context,['trace-diagnosis'],10);assert.equal(old.id,fenced.id);await delay(25);
  const current=await records[1].claim(context,['trace-diagnosis'],10000);assert.equal(current.id,fenced.id);assert.notEqual(old.leaseToken,current.leaseToken);
  assert.equal(await records[0].progress(context,old,{stale:true}),false);assert.equal(await records[0].settle(context,old,{stale:true}),false);
  assert.equal(await records[1].settle(context,current,{current:true}),true);
});
