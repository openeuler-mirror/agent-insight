import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createSqliteRunner } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/session.ts';
import { migrateSqlite } from '../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance.ts';
import { readSchemaPlan } from '../../../packages/core/foundation/storage/schema/schema-plan.ts';
import { createFilesystemArtifactStore } from '../../../packages/core/foundation/storage/adapters/artifacts/filesystem/index.ts';
import { createTraceDiagnosisRecords } from '../../../packages/core/diagnosis/adapters/trace-diagnosis-run-records.ts';
import { createDiagnosisPluginRuns } from '../../../packages/core/diagnosis/application/diagnosis-plugin-runs.ts';
import { executionProjection } from '../../../packages/core/observation/application/indexed-observation.ts';
import { createErrorReporter } from '../../../packages/core/foundation/common/errors/runtime.ts';
import { composeDiagnosisPlugins, selectDefaultDiagnosisAnalyzer } from '../../../apps/server/src/bootstrap/diagnosis.ts';

async function freePort(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const p=s.address().port;await new Promise(r=>s.close(r));return p;}
const logger={log(){}},reporter=createErrorReporter(logger);
const context={projectId:'default',workspaceId:'default',principalId:'observation-api',requestId:'replacement-host'};

test('two full API processes boot with only a replacement scheme, hide retired reports and coordinate workspace opens',{timeout:60000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'replacement-host-'));const children=[],processLogs=[];
 let analytical;
 t.after(async()=>{
  for(const child of children){if(child.exitCode!==null)continue;const closed=once(child,'exit');child.kill('SIGTERM');
   const deadline=new AbortController();try{const expired=await Promise.race([closed.then(()=>false),delay(5000,true,{signal:deadline.signal})]);if(expired){child.kill('SIGKILL');await closed;}}finally{deadline.abort();}}
  if(analytical)await new Promise(r=>analytical.close(r));await rm(dir,{recursive:true,force:true});
 });
 const folder=join(dir,'replacement-diagnosis');await mkdir(folder);
 const registryPath=join(dir,'registry.json');await writeFile(registryPath,JSON.stringify([{key:'replacement-diagnosis',entry:'replacement-diagnosis/index.ts',factory:'createDiagnosisPlugin'}]));
 await writeFile(join(folder,'index.ts'),`exports.createDiagnosisPlugin=function(){return {
  descriptor:{protocolVersion:1,ref:{key:'replacement-diagnosis',version:'1'},digest:'d'.repeat(64),title:{zh:'替换方案',en:'Replacement'},requiredEvidence:['trace'],requiresModel:false,optionsSchema:{type:'object',properties:{},additionalProperties:false},report:{type:'replacement-report',version:'1',renderer:'generic'}},
  async analyze(_c,_i,host){await host.publish({type:'stage',stageId:'inspect',title:'Replacement inspection',state:'running'});await host.publish({type:'stage',stageId:'inspect',title:'Replacement inspection',state:'completed'});return {summary:'Replacement completed',findings:[],report:{type:'replacement-report',version:'1',renderer:'generic',sections:[{type:'markdown',title:'Result',content:'Replacement result'}]}};}
 };};`);
 const options={logger,instanceId:'replacement-test',runtime:{key:'unused',version:'1',async run(){throw Error('Unexpected runtime invocation');}},identify:executionProjection.identify};
 const registry=composeDiagnosisPlugins(options,registryPath),defaultAnalyzer=selectDefaultDiagnosisAnalyzer(registry);
 assert.equal(defaultAnalyzer.key,'replacement-diagnosis');
 const plan=readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/sqlite/upgrades')),filename=join(dir,'platform.sqlite');await migrateSqlite(filename,plan);
 const runner=createSqliteRunner(filename,plan),artifacts=createFilesystemArtifactStore(join(dir,'artifacts')),records=createTraceDiagnosisRecords(runner);
 const artifact=await artifacts.put(context,(async function*(){yield Buffer.from('[]');})());
 const legacy=await records.submit(context,'trace-diagnosis',{key:'old-report',digest:'a'.repeat(64),fingerprint:'b'.repeat(64),input:{diagnosis:{evidence:[],executionId:'original-trace'},analyzerDigest:'old',modelKey:'old'}});
 const lease=await records.claim(context,['trace-diagnosis'],10000);
 await records.settle(context,lease,{id:legacy.id,state:'completed',analyzer:{key:'diagnosis',version:'2'},evidence:[],findings:[],diagnosisDetails:{executionId:'original-trace',anchors:[],status:'done',phase:'verify',updatedAt:new Date().toISOString(),artifacts:{output:artifact}}});
 const service=createDiagnosisPluginRuns({records,registry,defaultAnalyzer,artifacts,logger,instanceId:'replacement-test',
  evidence:{async prepare(_c,input){return {...input,evidence:[{kind:'trace',traceId:'fixture',artifact}]};},async read(){return {};}},
  reportError:(error,c,id)=>reporter.capture(error,{requestId:c.requestId,jobId:id,module:'diagnosis'}).response});
 const modern=await service.startRun(context,{executionId:'fixture'},'replacement-run');await service.workOnce(context);assert.equal((await service.getRun(context,modern.id)).state,'completed');
 const unavailable=await records.submit(context,'trace-diagnosis',{key:'removed-executor',digest:'c'.repeat(64),fingerprint:'e'.repeat(64),input:{diagnosis:{evidence:[],executionId:'old-pending-trace'},analyzerDigest:'old',modelKey:'old'}});
 await runner.close();
 // Analytical transport is unused by these diagnosis/optimization paths; relational and artifact stores are real and shared.
 analytical=createServer((req,res)=>{req.resume();req.once('end',()=>res.end(''));});analytical.listen(0,'127.0.0.1');await once(analytical,'listening');
 const token=randomUUID();
 async function start(){
  const port=await freePort(),origin='http://127.0.0.1:'+port;
  const env={...process.env,PROJECT_ID:'default',OBS_TOKEN:token,OBS_HOST:'127.0.0.1',OBS_PORT:String(port),
   POSTGRESQL_URL:'',OPENGAUSS_URL:'',OBS_DATABASE_URL:'',OBS_TRANSACTIONAL_ADAPTER:'sqlite',SQLITE_PATH:filename,
   CLICKHOUSE_URL:'http://127.0.0.1:'+analytical.address().port,CLICKHOUSE_DATABASE:'default',CLICKHOUSE_USER:'',CLICKHOUSE_PASSWORD:'',
   OBS_ARTIFACT_DIRECTORY:join(dir,'artifacts'),PLATFORM_DATA_DIRECTORY:join(dir,'state'),PLATFORM_LOG_DIRECTORY:join(dir,'logs'),OBS_LOG_DIRECTORY:'',
   PLATFORM_LOCAL_ACCOUNT:'0',PLATFORM_ACCOUNT_MOCK:'0',OPTIMIZATION_WORKSPACE_MOCK:'0',EVALUATION_WORKBENCH_MOCK:'0',DIAGNOSIS_WORKSPACE_MOCK:'0',
   DIAGNOSIS_ANALYZER_REGISTRY:registryPath,DIAGNOSIS_DEFAULT_ANALYZER_KEY:''};
  const child=spawn(process.execPath,['--import','tsx','apps/server/src/bootstrap/http.ts'],{cwd:resolve('.'),env,stdio:['ignore','pipe','pipe']});children.push(child);
  let log='';processLogs.push(()=>log);for(const stream of [child.stdout,child.stderr])stream.on('data',data=>log=(log+data).slice(-10000));
  for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{if((await fetch(origin+'/health',{signal:AbortSignal.timeout(500)})).ok)return origin;}catch{}await delay(100);}
  throw Error('Replacement-only API failed to start: '+log);
 }
 const a=await start(),b=await start();
 async function api(origin,path,method='GET',body,expected=200,key){
  const headers={Authorization:'Bearer '+token};if(body&&!(body instanceof FormData))headers['Content-Type']='application/json';if(key)headers['Idempotency-Key']=key;
  const response=await fetch(origin+'/v1/projects/default'+path,{method,headers,body:body instanceof FormData?body:body&&JSON.stringify(body),signal:AbortSignal.timeout(10000)});
  const value=response.status===204?undefined:await response.json();assert.equal(response.status,expected,JSON.stringify(value));return value;
 }
 for(const origin of [a,b]){
  await api(origin,'/diagnosis/analyzers','GET',undefined,404);const listing=await api(origin,'/diagnosis/runs');assert.ok(listing.items.some(x=>x.id===modern.id));assert.ok(!listing.items.some(x=>x.id===legacy.id));
  assert.equal((await api(origin,'/diagnosis/runs/'+modern.id)).protocol.result.summary,'Replacement completed');
  await api(origin,'/diagnosis/runs/'+legacy.id,'GET',undefined,404);
  await api(origin,'/diagnosis/runs/'+legacy.id+'/artifacts/output','GET',undefined,404);
  await api(origin,'/diagnosis/trace-diagnosis/catalog','GET',undefined,404);await api(origin,'/diagnosis/runs/'+legacy.id+'/artifacts/catalog','GET',undefined,404);
 }
 await api(b,'/diagnosis/runs/'+unavailable.id,'GET',undefined,404);
 const form=new FormData();form.append('files',new File(['---\nname: host-race\ndescription: Repeatable session\n---\n\nRead the supplied task.'],'SKILL.md'));form.append('paths','host-race/SKILL.md');
 await api(a,'/optimization/skills/upload','POST',form,201,'host-skill');
 const wb=(await api(a,'/optimization/skill-workbench/sessions','POST',{title:'Cross-process workspace'},201)).session;
 await api(a,'/optimization/skill-workbench/sessions/'+wb.id+'/context','PUT',{skillName:'host-race',version:1});
 const opened=await Promise.all([a,b].map(origin=>api(origin,'/optimization/skill-workbench/sessions/'+wb.id+'/optimization','POST',{})));
 assert.equal(opened[0].optSessionId,opened[1].optSessionId);
 assert.equal((await api(b,'/optimization/skill-sessions?kind=opt&skillName=host-race&baseVersion=1')).sessions.length,1);
 const manual=await Promise.all([a,b].map(origin=>api(origin,'/optimization/skill-opt/sessions','POST',{skillName:'host-race',baseVersion:1},201,'manual-session-key')));
 assert.equal(manual[0].session.id,manual[1].session.id);
 await api(a,'/optimization/skill-opt/sessions/'+manual[0].session.id,'DELETE',undefined,204);
 await api(b,'/optimization/skill-opt/sessions','POST',{skillName:'host-race',baseVersion:1},404,'manual-session-key');
 assert.equal((await api(b,'/optimization/skill-sessions?kind=opt&skillName=host-race&baseVersion=1')).sessions.length,1);
});
