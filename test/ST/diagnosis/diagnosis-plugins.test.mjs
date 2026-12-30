import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp,rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createSqliteRunner } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/session.ts';
import { migrateSqlite } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance.ts';
import { readSchemaPlan } from '../../../packages/core/foundation/storage/schema/schema-plan.ts';
import { createFilesystemArtifactStore } from '../../../packages/core/foundation/storage/adapters/artifacts/filesystem/index.ts';
import { createTraceDiagnosisRecords } from '../../../packages/core/diagnosis/adapters/trace-diagnosis-run-records.ts';
import { createDiagnosisPluginRegistry } from '../../../extensions/diagnosis/analyzers/registry.ts';
import { createDiagnosisPluginRuns } from '../../../packages/core/diagnosis/application/diagnosis-plugin-runs.ts';
import { createDiagnosisRunController } from '../../../apps/server/src/controllers/diagnosis/diagnosis-runs.ts';
import { json } from '../../../apps/server/src/http/shared/project-request.ts';
import { createToolAgentRuntime } from '../../../packages/core/foundation/agent-runtime/adapters/tool-agent.ts';
import { createDiagnosisPlugin as createPR711 } from '../../../extensions/diagnosis/analyzers/diagnosis/index.ts';
import { executionProjection } from '../../../packages/core/observation/application/indexed-observation.ts';
import { protocolModel,context,traceId,spans } from '../../support/diagnosis/pr711-model.ts';
// Use the same CommonJS error class as the TypeScript worker for instanceof checks.
const { ApplicationError,createErrorReporter,httpStatusForError } = createRequire(import.meta.url)('../../../packages/core/foundation/common/errors/runtime.ts');
const logger={log(){}};const reporter=createErrorReporter(logger);
const desc=(key,version='1')=>({protocolVersion:1,ref:{key,version},digest:(version==='1'?'a':'b').repeat(64),title:{zh:key,en:key},requiredEvidence:['trace'],optionsSchema:{type:'object',properties:{},additionalProperties:false},requiresModel:false,report:{type:key+'-report',version:'1',renderer:'generic'}});
async function setup(t,plugins,defaultAnalyzer=plugins[0].descriptor.ref){
 const dir=await mkdtemp(join(tmpdir(),'diagnosis-protocol-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const plan=readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
 const filename=join(dir,'db.sqlite');await migrateSqlite(filename,plan);const runner=createSqliteRunner(filename,plan);t.after(()=>runner.close());
 const artifacts=createFilesystemArtifactStore(join(dir,'artifacts'));const records=createTraceDiagnosisRecords(runner);
 const source={kind:'trace',traceId,artifact:{id:'fixture',revision:'1',digest:'d'.repeat(64)}};
 const options={records,registry:createDiagnosisPluginRegistry(plugins),defaultAnalyzer,artifacts,logger,instanceId:'protocol-system',selectModel:async()=> 'fixture',
  evidence:{async prepare(_c,input){return {...input,evidence:[source]};},async read(){return {format:'agent-insight.trace-bundle',version:2,traceId,spans};}},
  reportError:(error,owner,jobId)=>reporter.capture(error,{requestId:owner.requestId,jobId,module:'diagnosis'}).response};
 const service=createDiagnosisPluginRuns(options);return {service,options,source,runner,filename,plan,dir};
}
test('two different workflows and report shapes share REST, persistence, version binding and access controls',{timeout:20000},async t=>{
 const one={descriptor:desc('first'),async analyze(_c,input,host){await host.publish({type:'stage',stageId:'scan',title:'Scan',state:'running'});await host.readEvidence(input.evidence[0]);await host.publish({type:'artifact',stageId:'scan',key:'draft',visibility:'final',content:{private:'pending'}});await host.publish({type:'stage',stageId:'scan',title:'Scan',state:'completed'});return {summary:'First completed',findings:[],report:{...this.descriptor.report,sections:[{type:'markdown',title:'Narrative',content:'A result'}],payload:{firstOnly:1}}};}};
 const two={descriptor:desc('second'),async analyze(_c,_input,host){for(const id of ['search','correlate','review']){await host.publish({type:'stage',stageId:id,title:id,state:'running'});await host.publish({type:'stage',stageId:id,title:id,state:'completed'});}return {summary:'Second completed',findings:[],report:{...this.descriptor.report,sections:[{type:'table',title:'Links',columns:['Evidence'],rows:[['linked']]}],payload:{secondOnly:['x']}}};}};
 const {service,options}=await setup(t,[one,two]);
 const authorize=async()=>context;const controller=createDiagnosisRunController({...service,listRuns:async(c)=>({items:await service.listRuns(c)})},authorize);
 const server=createServer((req,res)=>void controller(req,res,new URL(req.url,'http://host'),context.requestId).then(ok=>{if(!ok)json(res,404,{});}).catch(error=>{const {category,response}=reporter.capture(error,{requestId:context.requestId,module:'diagnosis'});json(res,httpStatusForError(category),response);}));
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port+'/v1/projects/default/diagnosis/';
 const call=(path,body,key)=>fetch(base+path,body?{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)}:undefined);
 assert.equal((await call('analyzers')).status,404);assert.equal((await service.listAnalyzers(context)).analyzers.length,2);
 const ids=[];
 for(const plugin of [one,two]){const response=await call('runs',{executionId:traceId,analyzer:plugin.descriptor.ref},plugin.descriptor.ref.key);assert.equal(response.status,202);ids.push((await response.json()).id);assert.equal(await service.workOnce(context),true);}
 const first=await service.getRun(context,ids[0]),second=await service.getRun(context,ids[1]);
 assert.equal(first.state,'completed');assert.equal(first.protocol.stages.length,1);assert.equal(second.protocol.stages.length,3);
 assert.equal(first.protocol.result.report.sections[0].type,'markdown');assert.equal(second.protocol.result.report.sections[0].type,'table');
 assert.deepEqual((await service.getArtifact(context,ids[0],'draft')),{private:'pending'});
 assert.ok(second.protocol.events.every(e=>e.runId===ids[1]&&e.requestId===context.requestId&&e.analyzer.key==='second'));
 const replacement={...one,descriptor:desc('first','2')};const upgraded=createDiagnosisPluginRuns({...options,registry:createDiagnosisPluginRegistry([replacement,two]),defaultAnalyzer:replacement.descriptor.ref});
 assert.equal((await upgraded.getRun(context,ids[0])).analyzer.version,'1');
 assert.equal((await upgraded.getRun(context,ids[0])).protocol.result.report.payload.firstOnly,1);
 await assert.rejects(service.getRun({...context,principalId:'other'},ids[0]));
 const queued=await service.startRun(context,{executionId:traceId,analyzer:one.descriptor.ref},'bound-old');
 assert.equal(await upgraded.workOnce(context),true);assert.equal((await upgraded.getRun(context,queued.id)).failure.code,'DIAGNOSIS_ANALYZER_UNAVAILABLE');
 const cancelled=await service.startRun(context,{executionId:traceId},'cancel');await service.stopRun(context,cancelled.id);assert.equal((await service.getRun(context,cancelled.id)).state,'cancelled');
 await assert.rejects(service.startRun(context,{executionId:traceId,analyzer:{key:'missing',version:'1'}},'unknown'));
 await assert.rejects(service.startRun(context,{executionId:traceId,options:{foreign:1}},'options'));
 const replay=await service.startRun(context,{executionId:traceId,analyzer:one.descriptor.ref},'first');assert.equal(replay.id,ids[0]);
 await assert.rejects(service.startRun(context,{executionId:traceId,analyzer:two.descriptor.ref},'first'));
 assert.deepEqual((await service.deleteRuns(context,[cancelled.id])).deletedIds,[cancelled.id]);
});
test('the production PR711 plugin satisfies the common protocol without an alternate plugin',{timeout:45000},async t=>{
 const pr711=createPR711({logger,instanceId:'plugin-test',identify:executionProjection.identify,
  runtime:createToolAgentRuntime({logger,instanceId:'plugin-test',complete:protocolModel('finding').complete})});
 const {service}=await setup(t,[pr711]);
 const {id}=await service.startRun(context,{executionId:traceId},'default-diagnosis');await service.workOnce(context);
 const run=await service.getRun(context,id);assert.equal(run.state,'completed',JSON.stringify(run.failure));assert.equal(run.protocol.result.findings.length,1);
 assert.equal(run.analyzer.key,'diagnosis');
 await assert.rejects(service.prepare(context,{evidence:[]}),e=>e.definition?.code==='DIAGNOSIS_EVIDENCE_REQUIRED');
 assert.equal((await service.getArtifact(context,id,'validation')).passed,true);assert.ok(run.protocol.events.some(e=>e.type==='activity'));
 await assert.rejects(service.startRun(context,{executionId:traceId,analyzer:{key:'trace-integrity',version:'1'}},'removed-plugin'),e=>e.definition?.code==='DIAGNOSIS_ANALYZER_UNAVAILABLE');
});

test('bound model generation survives a default switch and rejects changes to bound credentials',async t=>{
 const {createStoredModelConfiguration}=await import('../../../packages/core/foundation/model-config/adapters/model-configuration-storage.ts');
 const {runner}=await setup(t,[{descriptor:desc('fixture'),async analyze(){throw new Error('unused');}}]);
 const requests=[],usage=[];
 const models=createStoredModelConfiguration(runner,{canWritePrices:caller=>caller.principalId===context.principalId,
  canReachPrivateTargets:caller=>caller.principalId===context.principalId,encryptionKey:Buffer.alloc(32,7).toString('base64'),
  resolveModelHost:async()=>['93.184.216.34'],
  recordUsage(_context,entry){usage.push(entry);},
  async modelTransport(_url,init){requests.push({body:JSON.parse(init.body),headers:new Headers(init.headers)});return Response.json({choices:[{finish_reason:'stop',message:{content:'bound'}}]});}});
 const config={provider:'custom',model:'first-model',protocol:'openai-compatible',baseUrl:'https://model.test/v1',testTimeoutMs:10000,name:'First',apiKey:'first-test-secret',headers:{'x-test':'one'}};
 let settings=await models.updateSettings(context,{action:'saveModel',config});const first=settings.activeConfigId;
 const binding=await models.bindModel(context);
 const { createSettingDocument } = await import('../../../packages/core/foundation/settings/adapters/setting-transactions.ts');
 const stored = createSettingDocument(runner, 'model-settings', 'principal', () => ({ models: [] }));
 await stored.update(context, state => {
   state.models[0].maxOutputTokens = 4096;
   return state;
 });
 assert.ok(!Object.hasOwn((await models.readSettings(context, 'registry')).configs[0], 'maxOutputTokens'));
 assert.deepEqual(await models.bindModel(context), binding);
 const runtimeModel=await models.resolveRuntimeModel(context);
 assert.equal(runtimeModel.revision,binding.revision);
 assert.equal(runtimeModel.limit, undefined);
 settings=await models.updateSettings(context,{action:'saveModel',config:{...config,name:'Second',model:'second-model',apiKey:'second-test-secret'}});
 const second=settings.configs.find(c=>c.id!==first).id;
 await models.updateSettings(context,{action:'activateModel',configId:second});
 assert.equal(await models.completeBoundText(context,binding,'test'),'bound');
 assert.ok(!Object.hasOwn(requests[0].body, 'max_tokens'));
 assert.equal(requests[0].body.model,'first-model');assert.equal(requests[0].headers.get('authorization'),'Bearer first-test-secret');
 assert.equal(requests[0].headers.get('x-test'),'one');
 await assert.rejects(models.completeBoundText(context,binding,'test',{requireActive:true}),e=>e.definition?.code==='MODEL_CONFIGURATION_CHANGED');
 const request = { payload: {messages:[{role:'user',content:'test'}]}, stream:false, inputTokens:1, includeUsage:false };
 await models.forwardBoundRequest(context,binding,'v1/chat/completions',request,{operation:'diagnosis',taskId:'bound-run',maxOutputTokens:8192});
 assert.equal(requests[1].body.model,'first-model');
 assert.equal(requests[1].body.max_tokens,8192);
 assert.equal(usage.length,2);
 assert.equal(usage[1].operation,'diagnosis');
 assert.equal(usage[1].taskId,'bound-run');
 assert.equal(usage[1].modelRevision,binding.revision);
 assert.equal(usage[1].maxOutputTokens,8192);
 const {apiKey,headers,...retained}=config;
 await models.updateSettings(context,{action:'saveModel',configId:first,config:{...retained,name:'Renamed',testTimeoutMs:20000}});
 assert.ok(!Object.hasOwn((await stored.read(context)).models[0], 'maxOutputTokens'));
 assert.deepEqual(await models.bindModel(context,first),binding);
 await models.updateSettings(context,{action:'saveModel',configId:first,config:{...retained,maxTokens:6000}});
 await assert.rejects(models.completeBoundText(context,binding,'test'),e=>e.definition?.code==='MODEL_CONFIGURATION_CHANGED');
 const limited=await models.bindModel(context,first);
 await models.completeBoundText(context,limited,'test');
 assert.equal(requests.at(-1).body.max_tokens,6000);
 await models.forwardBoundRequest(context,limited,'v1/chat/completions',request,{maxOutputTokens:8192});
 assert.equal(usage.at(-1).maxOutputTokens,6000);
 assert.equal(requests.at(-1).body.max_tokens,6000);
 await models.updateSettings(context,{action:'activateModel',configId:first});
 assert.equal((await models.resolveRuntimeModel(context)).limit.output,6000);
 await models.updateSettings(context,{action:'saveModel',configId:first,config:retained});
 assert.deepEqual(await models.bindModel(context,first),binding);
 await models.updateSettings(context,{action:'saveModel',configId:first,config:{...config,headers:{'x-test':'changed'}}});
 await assert.rejects(models.completeBoundText(context,binding,'test'),e=>e.definition?.code==='MODEL_CONFIGURATION_CHANGED');
 await assert.rejects(models.forwardBoundRequest(context,binding,'v1/chat/completions',request),e=>e.definition?.code==='MODEL_CONFIGURATION_CHANGED');
 await assert.rejects(models.forwardBoundRequest({...context,principalId:'other'},binding,'v1/chat/completions',request),
   e=>e.definition?.code==='MODEL_CONFIGURATION_NOT_FOUND');
 assert.equal(requests.length,4);
 await assert.rejects(models.completeBoundText({...context,principalId:'other'},binding,'test'));
 const member = { ...context, principalId: 'member' };
 const memberSettings = await models.updateSettings(member, { action:'saveModel', config:{...config, name:'Member'} });
 assert.deepEqual(memberSettings.configs.map(item=>item.name), ['Member']);
 assert.deepEqual((await models.readSettings(context)).configs.map(item=>item.name), ['First','Second']);
 const memberBinding = await models.bindModel(member);
 assert.equal(await models.completeBoundText(member, memberBinding, 'test'), 'bound');
 await assert.rejects(models.updateSettings(member, { action:'saveModel', config:{...config, name:'Internal', baseUrl:'http://10.0.0.5/v1'} }),
   e=>e.definition?.code==='MODEL_CONFIGURATION_TARGET_FORBIDDEN');
 await assert.rejects(models.replacePricing(member, []), /permission/i);
 assert.equal((await models.updateSettings(context, { action:'saveModel', config:{...config, name:'Internal', baseUrl:'http://10.0.0.5/v1'} })).configs.length, 3);
 assert.equal(requests.length, 5);
});
test('unpublished final artifacts stay private while progress artifacts remain available',async t=>{
 let entered,release;const ready=new Promise(r=>entered=r),resume=new Promise(r=>release=r);
 const plugin={descriptor:desc('paused'),async analyze(_c,_i,host){
  await host.publish({type:'stage',stageId:'work',title:'Work',state:'running'});
  for(const visibility of ['progress','final'])await host.publish({type:'artifact',stageId:'work',key:visibility,visibility,content:{visibility}});
  entered();await resume;await host.publish({type:'stage',stageId:'work',title:'Work',state:'completed'});
  return {summary:'Finished',findings:[],report:{...this.descriptor.report,sections:[]}};
 }};
 const {service}=await setup(t,[plugin]);const {id}=await service.startRun(context,{executionId:traceId},'paused');const work=service.workOnce(context);
 try{await ready;assert.equal((await service.getRun(context,id)).protocol.artifacts.final,undefined);
  await assert.rejects(service.getArtifact(context,id,'final'));assert.deepEqual(await service.getArtifact(context,id,'progress'),{visibility:'progress'});
 }finally{release();await work;}
 assert.deepEqual(await service.getArtifact(context,id,'final'),{visibility:'final'});
});

test('case diagnosis shares the persisted task lifecycle and versioned context',async t=>{
 const {createCaseDiagnosisTasks}=await import('../../../packages/core/diagnosis/application/experiment-case-diagnosis.ts');
 const {readCaseDiagnosisContext}=await import('../../../packages/core/diagnosis/interfaces/case-diagnosis-context.ts');
 const plugin={descriptor:desc('case-plugin'),async analyze(_c,input,host){
  assert.equal(input.evaluation,undefined);
  assert.equal(readCaseDiagnosisContext(input).caseId,'case-1');
  await host.publish({type:'stage',stageId:'evaluate',title:'Review evaluation',state:'running'});
  await host.publish({type:'stage',stageId:'evaluate',title:'Review evaluation',state:'completed'});
  return {summary:'Case reviewed',findings:[],report:{...this.descriptor.report,sections:[]}};
 }};
 const {service,source}=await setup(t,[plugin]);
 const cases=createCaseDiagnosisTasks(service);
 const snapshot={experimentId:'experiment-1',caseId:'case-1',inputHash:'fixed',input:'input',actualOutput:'actual',referenceOutput:'expected',interactionCount:1,results:[],traceId};
 const {id}=await cases.startCaseRun(context,{evidence:[source],analyzer:plugin.descriptor.ref},'case-key',snapshot);
 assert.match(id,/^diagnosis-run-/);assert.equal((await service.getRun(context,id)).protocol.binding.descriptor.ref.key,'case-plugin');
 assert.equal(await service.workOnce(context),true);const run=await service.getRun(context,id);
 assert.equal(run.state,'completed');assert.equal(run.caseSnapshot,undefined);assert.equal(readCaseDiagnosisContext(run).caseId,'case-1');
 assert.equal(run.protocol.stages[0].id,'evaluate');assert.ok(run.protocol.stages[0].updatedAt);
 assert.equal((await cases.listCaseRuns(context,{experimentId:'experiment-1',caseId:'case-1'}))[0].id,id);
});

test('a plugin cannot change task evidence by mutating its input copy',async t=>{
 const plugin={descriptor:desc('mutating'),async analyze(_c,input){
  input.evidence[0].artifact.id='foreign-evidence';
  return {summary:'Invalid citation',findings:[{code:'invalid',explanation:'Foreign citation',evidence:input.evidence}],report:{...this.descriptor.report,sections:[]}};
 }};
 const {service,source}=await setup(t,[plugin]);const {id}=await service.startRun(context,{executionId:traceId},'immutable-evidence');
 await service.workOnce(context);const run=await service.getRun(context,id);
 assert.equal(run.failure.code,'DIAGNOSIS_RESULT_INVALID');assert.equal(run.evidence[0].artifact.id,source.artifact.id);
});

async function replica(t, environment, plugins) {
 const runner=createSqliteRunner(environment.filename,environment.plan);t.after(()=>runner.close());
 const records=createTraceDiagnosisRecords(runner);
 const service=createDiagnosisPluginRuns({...environment.options,records,
  artifacts:createFilesystemArtifactStore(join(environment.dir,'artifacts')),registry:createDiagnosisPluginRegistry(plugins),instanceId:'independent-replica'});
 return {service,records};
}

test('failed diagnosis keeps durable progress and error context readable from an independent replica',async t=>{
 const plugin={descriptor:desc('failed-progress'),async analyze(_c,_i,host){
  await host.publish({type:'stage',stageId:'inspect',title:'Inspect evidence',state:'running'});
  await host.publish({type:'activity',stageId:'inspect',message:'Evidence inspection began'});
  await host.publish({type:'artifact',stageId:'inspect',key:'progress',visibility:'progress',content:{checked:1}});
  await host.publish({type:'artifact',stageId:'inspect',key:'unverified',visibility:'final',content:{draft:true}});
  throw new ApplicationError({code:'DIAGNOSIS_FIXTURE_FAILED',category:'upstream-failure',safeMessage:'Diagnostic failure fixture',retryable:false});
 }};
 const environment=await setup(t,[plugin]);const other=await replica(t,environment,[plugin]);
 const input={executionId:traceId};const {id}=await environment.service.startRun(context,input,'same-request');
 assert.equal((await other.service.startRun(context,input,'same-request')).id,id);
 assert.equal(await environment.service.workOnce(context),true);
 const run=await other.service.getRun(context,id);
 assert.equal(run.state,'failed');assert.equal(run.failure.code,'DIAGNOSIS_FIXTURE_FAILED');
 assert.equal(run.failure.request_id,context.requestId);assert.ok(run.failure.error_id);
 assert.equal(run.protocol.stages.length,1);assert.equal(run.protocol.stages[0].state,'failed');
 assert.ok(run.protocol.events.some(event=>event.message==='Evidence inspection began'));
 assert.deepEqual(await other.service.getArtifact(context,id,'progress'),{checked:1});
 assert.equal(run.protocol.artifacts.unverified,undefined);assert.equal(run.protocol.result,undefined);
 await assert.rejects(other.service.getArtifact(context,id,'unverified'));
});

test('generic diagnosis leases and checkpoints survive replica changes and reject stale writers',async t=>{
 const plugin={descriptor:desc('lease-fixture'),async analyze(){throw new Error('unused');}};
 const environment=await setup(t,[plugin]);const other=await replica(t,environment,[plugin]);
 const records=environment.options.records;
 const queued=await records.submit(context,'diagnosis',{key:'fencing',digest:'a'.repeat(64),fingerprint:'b'.repeat(64),input:{}});
 const old=await records.claim(context,['diagnosis'],10);assert.equal(old.id,queued.id);
 assert.equal(await records.progress(context,old,{checkpoint:'before-recovery'}),true);
 assert.deepEqual((await other.records.job(context,'diagnosis',queued.id)).result,{checkpoint:'before-recovery'});
 await delay(25);
 const current=await other.records.claim(context,['diagnosis'],10000);assert.equal(current.id,queued.id);assert.notEqual(current.leaseToken,old.leaseToken);
 assert.equal(await records.renew(context,old,10000),false);
 assert.equal(await records.progress(context,old,{checkpoint:'stale'}),false);
 assert.equal(await records.settle(context,old,{checkpoint:'stale'}),false);
 assert.equal(await other.records.settle(context,current,{checkpoint:'current'}),true);
 assert.deepEqual((await records.job(context,'diagnosis',queued.id)).result,{checkpoint:'current'});
});

// The worker unrefs its lease timer. These tests have no server keeping the process alive.
function waitForLeaseAbort(signal) {
 if(signal.aborted)return Promise.resolve();
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>reject(new Error('Worker did not abort on lease renewal')),8000);
  signal.addEventListener('abort',()=>{clearTimeout(timeout);resolve();},{once:true});
 });
}

test('cancellation registered by another replica aborts the worker and cannot publish a late result',{timeout:10000},async t=>{
 let entered;const ready=new Promise(resolve=>entered=resolve);
 const plugin={descriptor:desc('cancel-across-replicas'),async analyze(c,_i,host){
  await host.publish({type:'stage',stageId:'inspect',title:'Inspect evidence',state:'running'});entered();
  await waitForLeaseAbort(c.signal);
  return {summary:'Late result',findings:[],report:{...this.descriptor.report,sections:[]}};
 }};
 const environment=await setup(t,[plugin]);const other=await replica(t,environment,[plugin]);
 const logs=[];environment.service=createDiagnosisPluginRuns({...environment.options,logger:{log(level,message,fields,details){logs.push({level,message,fields,details});}}});
 const {id}=await environment.service.startRun(context,{executionId:traceId},'cancel-on-another-replica');
 const work=environment.service.workOnce(context);
 await ready;await other.service.stopRun(context,id);await work;
 const run=await other.service.getRun(context,id);assert.equal(run.state,'cancelled');
 assert.equal(run.protocol.stages[0].state,'skipped');assert.equal(run.protocol.result,undefined);
 assert.ok(logs.some(entry=>entry.level==='info'&&entry.details.operation==='diagnosis.cancelled'));
 assert.ok(!logs.some(entry=>entry.level==='warn'&&entry.fields.code==='TRACE_DIAGNOSIS_LEASE_LOST'));
});

test('an actual lost renewal with a running persisted job remains a lease warning',{timeout:10000},async t=>{
 const plugin={descriptor:desc('lost-renewal'),async analyze(c,_i,host){
  await host.publish({type:'stage',stageId:'work',title:'Work',state:'running'});
  await waitForLeaseAbort(c.signal);
  return {summary:'Late',findings:[],report:{...this.descriptor.report,sections:[]}};
 }};
 const environment=await setup(t,[plugin]),logs=[];
 const service=createDiagnosisPluginRuns({...environment.options,records:{...environment.options.records,async renew(){return false;}},
  logger:{log(level,message,fields,details){logs.push({level,message,fields,details});}}});
 const {id}=await service.startRun(context,{executionId:traceId},'lost-renewal');await service.workOnce(context);
 assert.ok(logs.some(entry=>entry.level==='warn'&&entry.fields.code==='TRACE_DIAGNOSIS_LEASE_LOST'));
 assert.ok(!logs.some(entry=>entry.details.operation==='diagnosis.cancelled'));
 assert.equal((await service.getRun(context,id)).protocol.result,undefined);
 await service.stopRun(context,id);
});

test('cancellation committed immediately before settlement remains an informational event',async t=>{
 const plugin={descriptor:desc('cancel-at-settlement'),async analyze(){
  return {summary:'Completed just before cancellation',findings:[],report:{...this.descriptor.report,sections:[]}};
 }};
 const environment=await setup(t,[plugin]),other=await replica(t,environment,[plugin]),logs=[];
 const records=environment.options.records;
 const service=createDiagnosisPluginRuns({...environment.options,records:{...records,async settle(c,job,result,error){
  if(result!==undefined)await other.service.stopRun(context,job.id);
  return records.settle(c,job,result,error);
 }},logger:{log(level,message,fields,details){logs.push({level,message,fields,details});}}});
 const {id}=await service.startRun(context,{executionId:traceId},'cancel-before-settlement');await service.workOnce(context);
 assert.equal((await other.service.getRun(context,id)).state,'cancelled');
 assert.ok(!logs.some(entry=>entry.level==='warn'&&entry.fields.code==='TRACE_DIAGNOSIS_LEASE_LOST'));
 assert.ok(logs.some(entry=>entry.level==='info'&&entry.details.operation==='diagnosis.cancelled'));
});


test('uniform diagnosis REST hides retired history before pagination and preserves cancellation, atomic deletion and receipts',{timeout:30000},async t=>{
 const {executionProjection}=await import('../../../packages/core/observation/application/indexed-observation.ts');
 const {createDiagnosisRuns}=await import('../../../packages/core/diagnosis/application/diagnosis-runs.ts');
 const plugin={descriptor:desc('portable'),async analyze(_c,_input,host){
  await host.publish({type:'stage',stageId:'work',title:'Work',state:'running'});
  await host.publish({type:'artifact',stageId:'work',key:'portable.text',visibility:'progress',content:'portable value'});
  await host.publish({type:'stage',stageId:'work',title:'Work',state:'completed'});
  return {summary:'Portable report',findings:[],report:{...this.descriptor.report,sections:[]}};
 }};
 const first=await setup(t,[plugin]);const runnerB=createSqliteRunner(first.filename,first.plan);t.after(()=>runnerB.close());
 const recordsB=createTraceDiagnosisRecords(runnerB);const currentB=createDiagnosisPluginRuns({...first.options,records:recordsB});
 const records=[first.options.records,recordsB],currents=[first.service,currentB];
 const facades=currents.map((current,index)=>{
  const unavailable={matchesRunId:()=>false,async getRun(){throw Error('No matching report');},async stopRun(){throw Error('No matching report');}};
  return createDiagnosisRuns({records:records[index],current,cases:unavailable,logger,instanceId:'uniform-'+index});
 });
 const servers=facades.map(service=>{
  const controller=createDiagnosisRunController(service,async req=>({...context,principalId:req.headers['x-owner']??context.principalId}));
  return createServer((req,res)=>void controller(req,res,new URL(req.url,'http://host'),context.requestId).then(ok=>{if(!ok)json(res,404,{});}).catch(error=>{const captured=reporter.capture(error,{requestId:context.requestId,module:'diagnosis'});json(res,httpStatusForError(captured.category),captured.response);}));
 });
 for(const server of servers){server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));}
 async function api(index,path,method='GET',body,key,expected=200,owner=context.principalId){
  const response=await fetch('http://127.0.0.1:'+servers[index].address().port+'/v1/projects/default/diagnosis/'+path,{method,headers:{'Content-Type':'application/json','x-owner':owner,...(key&&{'Idempotency-Key':key})},body:body===undefined?undefined:JSON.stringify(body)});
  const value=await response.json();assert.equal(response.status,expected,JSON.stringify(value));return value;
 }
 const body={executionId:'filter-a'};
 const started=await Promise.all([0,1].map(i=>api(i,'runs','POST',body,'uniform-start',202)));
 const id=started[0].id;assert.equal(started[1].id,id);
 assert.equal(await first.service.workOnce(context),true);
 const completed=await api(1,'runs/'+id);assert.equal(completed.state,'completed');assert.ok(completed.protocol.events.length);
 assert.equal(await api(1,'runs/'+id+'/artifacts/portable.text'),'portable value');
 await api(1,'runs/'+id+'/artifacts/catalog','GET',undefined,undefined,404);
 await api(1,'runs/'+id,'GET',undefined,undefined,404,'other');
 const legacy=await records[0].submit(context,'trace-diagnosis',{key:'uniform-legacy',digest:'old',fingerprint:'old',input:{diagnosis:{executionId:'filter-a',evidence:[]},analyzerDigest:'removed',modelKey:''}});
 const lease=await records[0].claim(context,['trace-diagnosis'],10000);
 await records[0].settle(context,lease,{id:legacy.id,state:'completed',diagnosisDetails:{executionId:'filter-a',anchors:[],status:'done',phase:'verify',updatedAt:new Date().toISOString(),artifacts:{}}});
 const second=await api(0,'runs','POST',{executionId:'filter-a'},'second-visible',202);await api(0,'runs/'+second.id+'/stop','POST');
 await api(0,'runs/'+legacy.id,'GET',undefined,undefined,404);
 const page=await api(1,'runs?executionId=filter-a&limit=1');assert.equal(page.items.length,1);assert.ok(page.nextCursor);
 const next=await api(0,'runs?executionId=filter-a&limit=1&cursor='+encodeURIComponent(page.nextCursor));assert.equal(next.items.length,1);assert.notEqual(next.items[0].id,page.items[0].id);assert.equal(next.nextCursor,undefined);
 await api(0,'runs?executionId=other&cursor='+page.nextCursor,'GET',undefined,undefined,400);
 const original=await records[0].job(context,'diagnosis',id);
 const retired=await records[0].submit(context,'diagnosis',{key:'retired-key',digest:'retired',fingerprint:'retired',input:{...original.input,binding:{...original.input.binding,descriptor:{...original.input.binding.descriptor,ref:{key:'removed-scheme',version:'1'}}}}});
 for(const suffix of ['', '/artifacts/portable.text'])await api(0,'runs/'+retired.id+suffix,'GET',undefined,undefined,404);
 await api(1,'runs/'+retired.id+'/stop','POST',undefined,undefined,404);
 assert.equal((await records[0].job(context,'diagnosis',retired.id)).status,'pending');
 const visible=await api(0,'runs?executionId=filter-a');assert.deepEqual(new Set(visible.items.map(item=>item.id)),new Set([id,second.id]));
 for(let n=0;n<105;n++)await records[n%2].submit(context,'diagnosis',{key:'page-'+n,digest:'page-'+n,fingerprint:'page-'+n,input:{...original.input,submission:{...original.input.submission,executionId:'bulk-trace'}}});
 let cursor,all=[];do{const result=await api(all.length%2,'runs?executionId=bulk-trace&limit=17'+(cursor?'&cursor='+cursor:''));all.push(...result.items);cursor=result.nextCursor;}while(cursor);
 assert.equal(all.length,105);assert.equal(new Set(all.map(row=>row.id)).size,105);
 await api(0,'runs/diagnosis-run-%E0%A4%A/stop','POST',undefined,undefined,400);
 for(const query of ['limit=0','limit=101','limit=1.5','cursor=bad','analyzerKey=portable'])await api(0,'runs?'+query,'GET',undefined,undefined,400);
 const active=await api(0,'runs','POST',{executionId:'filter-a'},'delete-active',202);
 await api(1,'runs','DELETE',{ids:[id,active.id]},undefined,409);
 assert.equal((await api(0,'runs/'+id)).state,'completed');await api(0,'runs/'+legacy.id,'GET',undefined,undefined,404);
 await api(1,'runs','DELETE',{ids:[id,legacy.id]},undefined,404,'other');assert.equal((await api(0,'runs/'+id)).state,'completed');
 assert.equal((await api(1,'runs/'+active.id+'/stop','POST')).state,'cancelled');assert.equal((await api(0,'runs/'+active.id)).state,'cancelled');
 await api(0,'runs','DELETE',{ids:[id,legacy.id]},undefined,404);assert.equal((await api(0,'runs/'+id)).state,'completed');
 const removed=await api(1,'runs','DELETE',{ids:[id,active.id]});assert.deepEqual(removed.deletedIds,[id,active.id]);
 await api(0,'runs/'+id,'GET',undefined,undefined,404);await api(0,'runs','POST',body,'uniform-start',404);
 assert.equal((await records[0].job(context,'trace-diagnosis',legacy.id)).status,'done');assert.equal((await records[0].previouslySubmitted(context,'trace-diagnosis','uniform-legacy','old')).id,legacy.id);
 for(const path of ['trace-diagnosis/runs','trace-diagnosis/catalog','analyzers','runs/'+active.id+'/events'])await api(0,path,'GET',undefined,undefined,404);
});

test('Trace and experiment REST share validation, one queue and cross-replica reports without merging different source inputs',{timeout:30000},async t=>{
 const {createDiagnosisServices}=await import('../../../packages/core/diagnosis/application/diagnosis-services.ts');
 const {createExperimentCaseDiagnosis}=await import('../../../packages/core/diagnosis/application/experiment-case-diagnosis.ts');
 const {createCaseDiagnosisController}=await import('../../../apps/server/src/controllers/diagnosis/diagnosis-case.ts');
 const {readCaseDiagnosisContext}=await import('../../../packages/core/diagnosis/interfaces/case-diagnosis-context.ts');
 const boundSkill={name:'reviewer',version:1,digest:'sha256:'+'b'.repeat(64)};
 const plugin={descriptor:desc('shared-source'),async analyze(_c,input,host){
  const bundle=await host.readEvidence(input.evidence[0]);assert.equal(bundle.traceId,traceId);
  const snapshot=readCaseDiagnosisContext(input);
  await host.publish({type:'stage',stageId:'inspect',title:'Inspect',state:'running'});
  await host.publish({type:'artifact',stageId:'inspect',key:'output',visibility:'final',content:{source:snapshot?'experiment':'trace'}});
  await host.publish({type:'stage',stageId:'inspect',title:'Inspect',state:'completed'});
  return {summary:'Source reviewed',skills:[boundSkill],findings:[{code:'SKILL_REPAIR',explanation:'Repair the recorded Skill',skill:boundSkill,evidence:input.evidence},{code:'TOOL_FAILURE',explanation:'External fault',evidence:input.evidence}],report:{...this.descriptor.report,sections:[{type:'markdown',title:'Result',content:snapshot?.input??'Trace'}]}};
 }};
 const env=await setup(t,[plugin]);const runnerB=createSqliteRunner(env.filename,env.plan);t.after(()=>runnerB.close());
 const runners=[env.runner,runnerB],records=[env.options.records,createTraceDiagnosisRecords(runnerB)];
 const artifact=await env.options.artifacts.put(context,(async function*(){yield Buffer.from(JSON.stringify({format:'agent-insight.trace-bundle',version:2,traceId,spans}));})());
 const log=[];const logSink={log(...args){log.push(args);}};
 const observation={async getTraceDetail(c,id){assert.equal(c.principalId,context.principalId);assert.equal(id,traceId);return {traceId,revision:'trace-rev',spans,indexing:false};},
  async freeze(c,id,{revision}){await this.getTraceDetail(c,id);assert.equal(revision,'trace-rev');return {traceId,revision,artifact};},
  async getFrozenSnapshot(c,id,ref){await this.getTraceDetail(c,id);assert.equal(ref.digest,artifact.digest);return {traceId,revision:'trace-rev',artifact};}};
 let answer='expected';const experiments={async readCases(c){assert.equal(c.principalId,context.principalId);return {name:'Experiment',cases:[{id:'case-1',input:'query',actualOutput:'actual',expectedOutput:answer,traceId,traceRevision:'trace-rev'}],
  results:['score-a','score-b'].map(id=>({id,caseId:'case-1',evaluator:{key:'fixture',version:'1'},score:0,status:'scored'}))};}};
 const hosts=runners.map((runner,index)=>createDiagnosisServices({runner,records:records[index],projectId:context.projectId,observation,projection:executionProjection,artifacts:env.options.artifacts,
  plugins:env.options.registry,defaultAnalyzer:plugin.descriptor.ref,model:{select:async()=> 'fixture'},readSkillDigest:async()=>undefined,logger:logSink,instanceId:'sources-'+index,reportError:env.options.reportError}));
 const authorize=async req=>({...context,principalId:req.headers['x-owner']??context.principalId});
 const servers=hosts.map(host=>{
  const common=createDiagnosisRunController(host.runs,authorize);
  const cases=createCaseDiagnosisController(createExperimentCaseDiagnosis(experiments,observation,host.caseRecords,{
   matches:id=>id==='artifacts-only',async read(){return {input:'query',actualOutput:'actual',referenceOutput:null,interactionCount:0,results:[{id:'score-a',evaluator:'fixture',score:0}],artifacts:[{id:'artifact',name:'recorded.json',digest:'fixed'}]};}
  }),authorize,1024**2);
  return createServer((req,res)=>void(async()=>{const url=new URL(req.url,'http://host');if(!await common(req,res,url,context.requestId)&&!await cases(req,res,url,context.requestId))json(res,404,{});})().catch(error=>{const captured=reporter.capture(error,{requestId:context.requestId,module:'diagnosis'});json(res,httpStatusForError(captured.category),captured.response);}));
 });
 for(const server of servers){server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));}
 async function api(index,path,method='GET',body,key,status=200,owner=context.principalId){
  const response=await fetch('http://127.0.0.1:'+servers[index].address().port+'/v1/projects/default/diagnosis/'+path,{method,headers:{'Content-Type':'application/json','x-owner':owner,...(key&&{'Idempotency-Key':key})},body:body===undefined?undefined:JSON.stringify(body)});
  const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;
 }
 const casePath='experiments/experiment-1/cases/case-1/diagnoses';
 const preview=await api(0,casePath,'POST',{preview:true,resultIds:['score-a']});assert.equal(preview.capability.available,true);
 const request={resultIds:['score-a'],expectedInputHash:preview.inputHash,background:true};
 const pair=await Promise.all([0,1].map(i=>api(i,casePath,'POST',request,'case-shared',202)));assert.equal(pair[0].id,pair[1].id);
 const trace=await api(0,'runs','POST',{executionId:traceId},'trace-shared',202);assert.notEqual(trace.id,pair[0].id);
 const secondPreview=await api(1,casePath,'POST',{preview:true,resultIds:['score-b']});
 const other=await api(1,casePath,'POST',{...request,resultIds:['score-b'],expectedInputHash:secondPreview.inputHash},'other-selection',202);assert.notEqual(other.id,pair[0].id);
 assert.equal((await api(1,'runs')).items.length,3);
 for(let i=0;i<3;i++)assert.equal(await hosts[1].workers[0].run(context),true);
 const caseRun=await api(0,'runs/'+pair[0].id);assert.equal(caseRun.state,'completed');assert.equal(caseRun.caseSnapshot,undefined);assert.equal(caseRun.diagnosisDetails,undefined);assert.equal(readCaseDiagnosisContext(caseRun).referenceOutput,'expected');
 const traceRun=await api(1,'runs/'+trace.id);
 assert.deepEqual(traceRun.capabilities.skillOptimization,{available:true,eligibleFindings:[0]});
 assert.deepEqual(traceRun.capabilities.skillVerification,{executionId:traceId});
 assert.equal(traceRun.contexts?.length??0,0);
 assert.deepEqual(caseRun.capabilities.skillOptimization,traceRun.capabilities.skillOptimization);
 for(const run of [caseRun,traceRun]){
  const source=await hosts[1].readOptimizationSource(context,run.id);
  assert.deepEqual(source.recordedFindings.map(item=>item.index),[0]);
  assert.equal(source.sourceExperimentId,run.id===caseRun.id?'experiment-1':undefined);
 }
 assert.equal(caseRun.source.type,'experiment.case');assert.ok(caseRun.protocol.events.every(event=>event.requestId===context.requestId&&event.runId===caseRun.id));
 assert.deepEqual(await api(0,'runs/'+caseRun.id+'/artifacts/output'),{source:'experiment'});
 assert.deepEqual(await api(1,'runs/'+trace.id+'/artifacts/output'),{source:'trace'});
 assert.equal((await api(0,casePath)).runs.length,2);
 await api(0,'runs/'+caseRun.id,'GET',undefined,undefined,404,'other');
 const noTrace='experiments/artifacts-only/cases/case-1/diagnoses';
 const denied=await api(0,noTrace,'POST',{preview:true,resultIds:['score-a']});assert.equal(denied.capability.available,false);assert.deepEqual(denied.capability.missingEvidence,['trace']);
 const deniedError=await api(1,noTrace,'POST',{...request,expectedInputHash:denied.inputHash},'no-trace',422);assert.equal(deniedError.code,denied.capability.code);assert.ok(deniedError.error_id&&deniedError.request_id);
 assert.equal((await api(0,'runs')).items.length,3);
 answer='changed';await api(0,casePath,'POST',request,'stale-preview',409);
 assert.equal((await api(1,casePath,'POST',request,'case-shared',202)).id,caseRun.id);
 const fresh=await api(1,casePath,'POST',{preview:true,resultIds:['score-a']});
 const cancelled=await api(0,casePath,'POST',{...request,expectedInputHash:fresh.inputHash},'cancel-case',202);
 assert.equal((await api(1,'runs/'+cancelled.id+'/stop','POST')).state,'cancelled');
 await api(0,'runs','DELETE',{ids:[caseRun.id]},undefined,409);
 await api(0,'runs','DELETE',{ids:[trace.id]});await api(1,'runs/'+trace.id,'GET',undefined,undefined,404);
 assert.equal(new Set(log.filter(entry=>entry[3]?.operation==='diagnosis.submit').map(entry=>entry[2].jobId)).size,4);
});

test('a newly registered evidence reader and plugin can diagnose without Trace-specific host assumptions',async t=>{
 const {createDiagnosisEvidenceAccess}=await import('../../../packages/core/diagnosis/application/diagnosis-evidence.ts');
 const schema={type:'owned-log-snapshot',version:'1'};
 const plugin={descriptor:{...desc('logs-only'),requiredEvidence:['logs']},async analyze(_c,input,host){
  assert.equal(input.executionId,undefined);
  const payload=await host.readEvidence(input.evidence[0]);assert.equal(payload.lines[0],'synthetic timeout');
  return {summary:'Log issue',findings:[{code:'LOG_TIMEOUT',explanation:'Timeout recorded',evidence:input.evidence}],report:{...this.descriptor.report,sections:[]}};
 }};
 const env=await setup(t,[plugin]);let reads=0;
 const artifact=await env.options.artifacts.put(context,(async function*(){yield Buffer.from(JSON.stringify({lines:['synthetic timeout']}));})());
 const reader={kind:'logs',schema,async read(owner,source){
  assert.equal(owner.principalId,context.principalId);assert.equal(source.artifact.digest,artifact.digest);reads++;
  const parts=[];for await(const part of await env.options.artifacts.read(owner,artifact))parts.push(part);
  return JSON.parse(Buffer.concat(parts));
 }};
 const evidence=createDiagnosisEvidenceAccess({},executionProjection,env.options.artifacts,[reader]);
 const service=createDiagnosisPluginRuns({...env.options,evidence});
 const source={kind:'logs',schema,role:'primary',artifact:{id:artifact.id,revision:artifact.revision,digest:artifact.digest}};
 const {id}=await service.startRun(context,{evidence:[source]},'logs-only');await service.workOnce(context);
 const run=await service.getRun(context,id);assert.equal(run.state,'completed',JSON.stringify(run.failure));assert.equal(run.findings[0].code,'LOG_TIMEOUT');assert.ok(reads>=2);
 await assert.rejects(service.startRun(context,{evidence:[{...source,schema:{...schema,version:'2'}}]},'unsupported-version'),e=>e.definition?.code==='DIAGNOSIS_EVIDENCE_KIND_UNAVAILABLE');
 await assert.rejects(service.startRun(context,{evidence:[source],source:{type:'experiment.case',id:'forged'},contexts:[]},'forged-source'),e=>e.definition?.code==='DIAGNOSIS_PROTOCOL_INVALID');
});

test('validator failures retain bounded task diagnostics while invalid final artifacts remain private',{timeout:30000},async t=>{
 const plugin=createPR711({logger,instanceId:'validation-diagnostics',identify:executionProjection.identify,
  runtime:createToolAgentRuntime({logger,instanceId:'validation-diagnostics',complete:protocolModel('invalid-quote').complete})});
 const {service}=await setup(t,[plugin]);const {id}=await service.startRun(context,{executionId:traceId},'invalid-quote-diagnostics');
 await service.workOnce(context);const run=await service.getRun(context,id);
 assert.equal(run.state,'failed');
 const diagnostics=run.protocol.events.filter(event=>event.message.startsWith('TRACE_DIAGNOSIS_VALIDATION_FAILED:'));
 assert.ok(diagnostics.length,'Validator explanation must survive the failed execution directory');
 assert.ok(diagnostics.every(event=>event.message.length<=3040&&event.requestId===context.requestId));
 assert.ok(diagnostics.some(event=>event.message.includes('[workspace]')||event.message.includes('quote')||event.message.includes('证据')));
 assert.equal(run.protocol.artifacts.output,undefined);assert.equal(run.protocol.artifacts.validation,undefined);
 await assert.rejects(service.getArtifact(context,id,'output'));
 await assert.rejects(service.getRun({...context,principalId:'other'},id));
});

test('artifact-only Benchmark diagnosis binds authorized content across replicas without pretending to have a Trace',{timeout:30000},async t=>{
 const {createHash}=await import('node:crypto');
 const {createDiagnosisServices}=await import('../../../packages/core/diagnosis/application/diagnosis-services.ts');
 const {createExperimentCaseDiagnosis}=await import('../../../packages/core/diagnosis/application/experiment-case-diagnosis.ts');
 const {createBenchmarkCaseDiagnosisReader,createBenchmarkArtifactEvidence}=await import('../../../packages/core/diagnosis/adapters/benchmark-case-diagnosis.ts');
 const {createArtifactDiagnosisEvidence}=await import('../../../packages/core/diagnosis/adapters/artifact-diagnosis-evidence.ts');
 const {createArtifactDiagnosisPlugin}=await import('../../../extensions/diagnosis/analyzers/artifact-diagnosis/index.ts');
 const {createCaseDiagnosisController}=await import('../../../apps/server/src/controllers/diagnosis/diagnosis-case.ts');
 let body=Buffer.from('{"records":[1,2]}');
 const digest=createHash('sha256').update(body).digest('hex');
 let downloaded=0, invalidQuote=false;
 const metadata={artifactId:'result',name:'answer.json',mediaType:'application/json',sizeBytes:body.length,sha256:digest};
 const dataset={id:'dataset',revision:'1',digest:'sha256:'+'b'.repeat(64),cases:[{id:'case',input:'Deliver three records',expectedOutput:'[1,2,3]'}]};
 function authorizeSource(c){if(c.principalId!==context.principalId)throw new ApplicationError({code:'FORBIDDEN',category:'forbidden',safeMessage:'Access denied.',retryable:false});}
 const benchmark={
  async overview(c){authorizeSource(c);return {results:[],experiment:{name:'Artifact benchmark',plan:{dataset:{id:dataset.id,revision:dataset.revision,digest:dataset.digest}}}};},
  async dataset(c){authorizeSource(c);return dataset;},
  async report(c){authorizeSource(c);return {benchmark:{evaluatorKey:'fixture'},cases:[{caseId:'case',execution:{traceId:null},evaluation:{evaluationId:'score'},score:0,summary:'One record missing',submissions:[metadata],evidenceArtifacts:[]}]};},
  async artifact(c,id){authorizeSource(c);assert.equal(id,'result');downloaded++;return {artifact:metadata,bytes:body};},
 };
 const model={async complete(_c,prompt){
  const history=prompt.split('\nTool history:\n').at(-1).split('\n').filter(Boolean).map(JSON.parse);
  if(!history.length)return {text:JSON.stringify({tool:'read_context'})};
  if(history.length===1)return {text:JSON.stringify({tool:'read_artifact',artifactId:'result'})};
  if(history.length>2)throw new Error('Rejected artifact report must not be retried as a Trace diagnosis');
  return {text:JSON.stringify({tool:'submit_report',summary:'Delivered artifact omits a record',findings:[{title:'One record is missing',analysis:'The file lists two records.',
   references:[{artifactId:'result',quote:invalidQuote?'fabricated evidence':'[1,2]'}],suggestions:['Check delivered record count.']}],limitations:['No execution Trace; internal cause is unknown.']})};
 }};
 const artifactPlugin=createArtifactDiagnosisPlugin({runtime:createToolAgentRuntime({logger,instanceId:'artifact-st',complete:model.complete})});
 const tracePlugin={descriptor:desc('trace-default'),async analyze(){throw new Error('The Trace method cannot analyze artifact-only input');}};
 const env=await setup(t,[tracePlugin,artifactPlugin]);
 const runnerB=createSqliteRunner(env.filename,env.plan);t.after(()=>runnerB.close());
 const records=[env.options.records,createTraceDiagnosisRecords(runnerB)];
 const snapshots=createArtifactDiagnosisEvidence(env.options.artifacts);
 const observation={async getTraceDetail(){throw new Error('Artifact-only source must never read or manufacture a Trace');},async freeze(){throw new Error('No Trace');}};
 const hosts=[env.runner,runnerB].map((runner,i)=>createDiagnosisServices({runner,records:records[i],projectId:context.projectId,observation,projection:executionProjection,
  artifacts:env.options.artifacts,plugins:env.options.registry,defaultAnalyzer:tracePlugin.descriptor.ref,model:{select:async()=> 'fixture'},readSkillDigest:async()=>undefined,logger,instanceId:'artifact-'+i,reportError:env.options.reportError}));
 const source={matches:id=>id==='benchmark',read:createBenchmarkCaseDiagnosisReader(benchmark),evidence:createBenchmarkArtifactEvidence(benchmark,snapshots)};
 const servers=hosts.map(host=>{
  const authorize=async req=>({...context,principalId:req.headers['x-owner']??context.principalId});
  const runs=createDiagnosisRunController(host.runs,authorize);
  const cases=createCaseDiagnosisController(createExperimentCaseDiagnosis({},observation,host.caseRecords,source),authorize);
  return createServer((req,res)=>void(async()=>{const url=new URL(req.url,'http://host');if(!await cases(req,res,url,context.requestId)&&!await runs(req,res,url,context.requestId))json(res,404,{});})().catch(error=>{
   const captured=reporter.capture(error,{requestId:context.requestId,module:'diagnosis'});json(res,httpStatusForError(captured.category),captured.response);
  }));
 });
 for(const server of servers){server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));}
 async function api(replica,path,method='GET',data,key,status=200,principal=context.principalId){
  const response=await fetch('http://127.0.0.1:'+servers[replica].address().port+'/v1/projects/default/diagnosis/'+path,{method,
   headers:{'Content-Type':'application/json','x-owner':principal,...(key&&{'Idempotency-Key':key})},body:data===undefined?undefined:JSON.stringify(data)});
  const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;
 }
 const path='experiments/benchmark/cases/case/diagnoses';
 await api(0,path,'POST',{preview:true,resultIds:['score']},undefined,403,'other');
 const preview=await api(0,path,'POST',{preview:true,resultIds:['score']});assert.equal(preview.capability.available,true);assert.equal(preview.snapshot.traceId,undefined);
 const request={resultIds:['score'],expectedInputHash:preview.inputHash,background:true};
 const accepted=await api(0,path,'POST',request,'artifact-only',202);
 assert.equal((await api(1,path,'POST',request,'artifact-only',202)).id,accepted.id);
 const queued=await api(1,'runs/'+accepted.id);assert.equal(queued.analyzer.key,'artifact-diagnosis');assert.equal(queued.protocol.input.executionId,undefined);
 const reads=downloaded;body=Buffer.from('The live source was changed after admission.');
 await hosts[1].workers[0].run(context);
 assert.equal(downloaded,reads,'Workers must read the pinned copy, never a changed live artifact');
 const completed=await api(0,'runs/'+accepted.id);assert.equal(completed.state,'completed',JSON.stringify(completed.failure));
 assert.equal(completed.protocol.result.report.renderer,'generic');assert.match(completed.findings[0].explanation,/\[1,2\]/);
 assert.equal(completed.findings[0].skill,undefined);assert.equal(completed.capabilities.skillOptimization.available,false);
 assert.equal(completed.capabilities.skillVerification,undefined);
 assert.equal((await api(1,'runs/'+accepted.id+'/artifacts/report')).findings[0].references[0].quote,'[1,2]');
 await api(1,'runs/'+accepted.id,'GET',undefined,undefined,404,'other');
 assert.equal((await api(1,path,'POST',request,'artifact-only',202)).id,accepted.id,'Accepted idempotency remains stable after source changes');
 body=Buffer.from('{"records":[1,2]}');invalidQuote=true;
 const bad=await api(0,path,'POST',request,'invalid-quotation',202);await hosts[1].workers[0].run(context);
 const failed=await api(0,'runs/'+bad.id);assert.equal(failed.state,'failed');assert.ok(failed.failure.error_id&&failed.failure.request_id);
 assert.equal(failed.protocol.result,undefined);
 await api(1,'runs/'+bad.id+'/artifacts/report','GET',undefined,undefined,404);
 metadata.mediaType='application/octet-stream';
 const blocked=await api(0,path,'POST',{preview:true,resultIds:['score']});assert.equal(blocked.capability.code,'DIAGNOSIS_ARTIFACTS_UNREADABLE');
 await api(0,path,'POST',{...request,expectedInputHash:blocked.inputHash},'binary-only',422);
 // Explicit choices never silently switch; overlapping alternatives must be disambiguated.
 await assert.rejects(hosts[0].caseRecords.checkCapability(context,{evidence:queued.evidence,analyzer:tracePlugin.descriptor.ref,options:{}}).then(cap=>{if(!cap.available)throw new Error('Trace evidence missing');}),/Trace evidence missing/);
 const routing=createDiagnosisPluginRuns({...env.options,evidence:{async prepare(_c,input){return input;},async read(){return {};}}});
 assert.equal((await routing.prepare(context,{evidence:[...queued.evidence,env.source],options:{}})).descriptor.ref.key,'trace-default','A compatible configured default wins over artifact alternatives');
 const other={...artifactPlugin,descriptor:{...artifactPlugin.descriptor,ref:{key:'other-artifacts',version:'1'}}};
 const ambiguous=createDiagnosisPluginRuns({...env.options,registry:createDiagnosisPluginRegistry([tracePlugin,artifactPlugin,other]),evidence:{async prepare(_c,input){return input;},read:snapshots.reader.read}});
 await assert.rejects(ambiguous.checkCapability(context,{evidence:queued.evidence,options:{}}),error=>error.definition?.code==='DIAGNOSIS_ANALYZER_AMBIGUOUS');
});

test('unreviewed pagination incrementally publishes scoped membership once for 301 jobs and 1001 traces', {timeout:30000}, async t=>{
 const {createDiagnosisServices}=await import('../../../packages/core/diagnosis/application/diagnosis-services.ts');
 const {defineStatement}=await import('../../../packages/core/foundation/storage/runtime/statements.ts');
 const {createDiagnosisExecutionController}=await import('../../../apps/server/src/controllers/diagnosis/diagnosis-executions.ts');
 const plugin={descriptor:desc('candidate-method'),async analyze(){throw new Error('Candidate queries must never execute diagnosis');}};
 const env=await setup(t,[plugin]);
 const id=index=>String(index+1).padStart(32,'0');
 const input=(index,key=plugin.descriptor.ref.key)=>({binding:{descriptor:{ref:{key,version:'1'}}},submission:{executionId:id(index),evidence:[]}});
 for(let index=0;index<301;index++)await env.options.records.submit(context,'diagnosis',{key:'candidate-'+index,digest:'candidate-'+index,fingerprint:'candidate-'+index,input:input(index)});
 const duplicate=await env.options.records.submit(context,'diagnosis',{key:'duplicate',digest:'duplicate',fingerprint:'duplicate',input:input(0)});
 const failed=await env.options.records.submit(context,'diagnosis',{key:'failed',digest:'failed',fingerprint:'failed',input:input(301)});
 const cancelled=await env.options.records.submit(context,'diagnosis',{key:'cancelled',digest:'cancelled',fingerprint:'cancelled',input:input(302)});
 await env.options.records.submit({...context,principalId:'other'},'diagnosis',{key:'foreign',digest:'foreign',fingerprint:'foreign',input:input(303)});
 await env.options.records.submit({...context,workspaceId:'other'},'diagnosis',{key:'workspace',digest:'workspace',fingerprint:'workspace',input:input(304)});
 await env.options.records.submit(context,'diagnosis',{key:'retired',digest:'retired',fingerprint:'retired',input:input(305,'unregistered-method')});
 await env.options.records.submit(context,'trace-diagnosis',{key:'retired-kind',digest:'retired-kind',fingerprint:'retired-kind',input:input(306)});
 await env.options.records.submit(context,'diagnosis',{key:'artifact-only',digest:'artifact-only',fingerprint:'artifact-only',input:{binding:input(0).binding,submission:{evidence:[{kind:'artifacts',artifact:{id:'snapshot'}}]}}});
 await env.options.records.cancel(context,'diagnosis',failed.id);await env.options.records.cancel(context,'diagnosis',cancelled.id);
 const setStatus=defineStatement('write','test.candidate-status',"UPDATE diagnosis_native_jobs SET status=$2,result_json=$3 WHERE job_id=$1",q=>[q.id,q.status,'Not a report to decode during candidate listing']);
 await env.runner.transaction(context,async db=>{for(const [job,status] of [[duplicate,'done'],[failed,'failed'],[cancelled,'skipped']])await db.execute(setStatus,{id:job.id,status});});
 const metadataCalls=[]; const records={...env.options.records,async executionIndexBatch(c,limit){const batch=await env.options.records.executionIndexBatch(c,limit);metadataCalls.push(batch);return batch;}};
 const published=[];
 const executionSets={async append(c,entries){assert.equal(c.principalId,context.principalId);published.push(...entries);}};
 const rows=Array.from({length:1001},(_,index)=>({executionId:id(index),id:id(index),traceId:id(index),taskId:'task-'+index,input:'task '+index,
  output:'answer',timestamp:new Date(1700000000000+index).toISOString(),platform:'fixture',agentName:'fixture',ownership:'user',isSubagent:false,status:'success',traceStatus:'success',anomaly:'normal'}));
 const pageReads=[];
 const matching=(c,q)=>{assert.equal(c.principalId,context.principalId);assert.equal(q.excludeExecutionIds,undefined);const latest=new Map();
  for(const entry of published)if(q.excludeExecutionSets.keys.includes(entry.key)&&BigInt(entry.revision)<=BigInt(q.excludeExecutionSets.revision)) {
    if(!latest.has(entry.id)||BigInt(latest.get(entry.id).revision)<BigInt(entry.revision))latest.set(entry.id,entry);
  }
  return rows.filter(row=>!latest.get(row.executionId)?.present);};
 const browser={executionSets,async listExecutions(c,q){const matchingRows=matching(c,q),offset=(q.page-1)*q.limit;const items=matchingRows.slice(offset,offset+q.limit);pageReads.push(items.length);return {items};},
  async getTraceListStatistics(c,q){return {total:matching(c,q).length,failedCount:0,avgLatencyMs:0,toolErrorRate:0};}};
 const host=createDiagnosisServices({runner:env.runner,records,projectId:context.projectId,observation:{},projection:executionProjection,artifacts:env.options.artifacts,
  plugins:env.options.registry,defaultAnalyzer:plugin.descriptor.ref,model:{select:async()=> 'fixture'},readSkillDigest:async()=>undefined,logger,instanceId:'candidates',reportError:env.options.reportError});
 const controller=createDiagnosisExecutionController(host.executionQueries(browser),async()=>context);
 const server=createServer((req,res)=>void controller(req,res,new URL(req.url,'http://test'),context.requestId).then(handled=>{if(!handled)json(res,404,{});}).catch(error=>{const captured=reporter.capture(error,{requestId:context.requestId,module:'diagnosis'});json(res,httpStatusForError(captured.category),captured.response);}));
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const request=async page=>{const response=await fetch('http://127.0.0.1:'+server.address().port+'/v1/projects/default/diagnosis/executions?diagnosis=unreviewed&page='+page+'&limit=10');const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));return body;};
 const first=await request(1),second=await request(2);
 assert.deepEqual(first.items.map(row=>row.executionId),rows.slice(301,311).map(row=>row.executionId));
 assert.deepEqual(second.items.map(row=>row.executionId),rows.slice(311,321).map(row=>row.executionId));
 assert.equal(first.total,700);assert.equal(second.total,700);
 assert.deepEqual(pageReads,[10,10]);assert.equal(metadataCalls.length,3);assert.ok(metadataCalls.every(batch=>batch.entries.length<=256));
 assert.equal(metadataCalls.at(-1).entries.length,0,'Second page reads only the persisted checkpoint');
 const count=published.length;await request(1);assert.equal(published.length,count,'Unchanged history is never re-published');
 // The checkpoint survives creating another adapter, as in a different server process.
 const otherRecords=createTraceDiagnosisRecords(env.runner);
 assert.equal((await otherRecords.executionIndexBatch(context,256)).entries.length,0);
 const fresh=await records.submit(context,'diagnosis',{key:'new',digest:'new',fingerprint:'new',input:input(301)});
 assert.equal((await request(1)).total,699);assert.equal(published.length,count+1);
 await records.cancel(context,'diagnosis',fresh.id);assert.equal((await request(1)).total,700);assert.equal(published.length,count+2);
});


test('execution membership follows terminal state, duplicate runs and deletion without decoding report bodies',async t=>{
 const env=await setup(t,[{descriptor:desc('indexed'),async analyze(){throw new Error('unused');}}]);
 const records=env.options.records;
 const input={binding:{descriptor:{ref:{key:'indexed',version:'1'}}},submission:{executionId:traceId}};
 const submit=key=>records.submit(context,'diagnosis',{key,digest:key,fingerprint:key,input});
 const one=await submit('one'),two=await submit('two');
 assert.equal((await records.executionIndexBatch(context,256)).entries.length,1);
 await records.cancel(context,'diagnosis',one.id);
 assert.equal((await records.executionIndexBatch(context,256)).entries[0].present,true,'Another active run retains membership');
 const claimed=await records.claim(context,['diagnosis'],30000);assert.equal(claimed.id,two.id);
 await records.progress(context,claimed,{stage:'working'});
 assert.equal((await records.executionIndexBatch(context,256)).revision,'1','Progress does not invalidate the index');
 await records.settle(context,claimed,{}, {code:'TEST',category:'internal',safe_message:'test',retryable:false,error_id:'test',request_id:'test'});
 let batch=await records.executionIndexBatch(context,256);assert.equal(batch.entries[0].present,false);
 await records.acknowledgeExecutionIndex(context,batch.from,batch.to);
 const three=await submit('three');const working=await records.claim(context,['diagnosis'],30000);assert.equal(working.id,three.id);
 await records.settle(context,working,{valid:'report'});
 assert.equal((await records.executionIndexBatch(context,256)).entries[0].present,true,'Completed runs retain membership');
 await records.deleteDiagnosisRuns(context,[{id:three.id,kind:'diagnosis'}]);
 batch=await records.executionIndexBatch(context,256);assert.equal(batch.entries[0].present,false);
 assert.equal((await records.executionIndexBatch({...context,principalId:'other'},256)).revision,'0');
});


test('execution membership migration backfills supported jobs once without reading old reports',async t=>{
 const {DatabaseSync}=await import('node:sqlite');
 const dir=await mkdtemp(join(tmpdir(),'diagnosis-index-upgrade-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const filename=join(dir,'database.sqlite3');
 const plan=readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
 // Seed legacy jobs before the execution index backfill, even after later migrations land.
 await migrateSqlite(filename,plan.filter(step=>step.version<'065'));
 const db=new DatabaseSync(filename);
 const insert=db.prepare("INSERT INTO diagnosis_native_jobs(project_id,workspace_id,owner_id,kind,job_id,subject_id,fingerprint,status,input_json,request_id,result_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
 const input=JSON.stringify({binding:{descriptor:{ref:{key:'indexed',version:'1'}}},submission:{executionId:traceId}});
 for(const [id,kind,status,owner] of [['one','diagnosis','done',context.principalId],['two','diagnosis','pending',context.principalId],['failed','diagnosis','failed',context.principalId],['retired','trace-diagnosis','done',context.principalId],['foreign','diagnosis','done','foreign']])
  insert.run(context.projectId,context.workspaceId,owner,kind,id,id,id,status,input,context.requestId,'This report is intentionally unreadable');
 db.close();await migrateSqlite(filename,plan);
 const runner=createSqliteRunner(filename,plan);t.after(()=>runner.close());
 const records=createTraceDiagnosisRecords(runner);const batch=await records.executionIndexBatch(context,256);
 assert.deepEqual(batch,{from:'0',to:'1',revision:'1',entries:[{key:'indexed',id:traceId,revision:'1',present:true}]});
 await records.acknowledgeExecutionIndex(context,batch.from,batch.to);
 await migrateSqlite(filename,plan);assert.equal((await records.executionIndexBatch(context,256)).entries.length,0);
});
