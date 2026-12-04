import assert from 'node:assert/strict';import test from 'node:test';import {execFileSync,spawn} from 'node:child_process';import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import http from 'node:http';import {createHash} from 'node:crypto';import {createRequire} from 'node:module';

import type {BenchmarkCallbackContext} from '@/lib/benchmark/core-store';



import {createIsolatedDatabase} from './helpers/isolated-database';
import {isolatedHomeEnv} from './helpers/isolated-home';
import {fileURLToPath} from 'node:url';
const variants=[[false,false,false,false,false],[true,false,false,false,false],[false,true,false,false,false],[false,false,true,false,false],[false,false,false,true,false],[false,false,false,false,true]] as const;
const variantName=([recoverInterruptedRaw,supplemental,retry,cancel,caseRetry]:readonly boolean[])=>caseRetry?'manual Benchmark Case retry runs a fresh Agent command and Trial while preserving old receipts':cancel?'delete-only Benchmark cancellation persists an exact command before real device cleanup and fences the old capability':retry?'manual Benchmark reevaluation validates the same Trial result again and preserves the original single Agent command':supplemental?'primary HTTP result and missing-Trace supplemental close through native failed-null work without a model':recoverInterruptedRaw?'durable raw HTTP completion recovers after inline normalization interruption without starting another Trial':'real executor callbacks persist Harbor Verifier results through isolated core storage';
const selected=process.env.AGENT_INSIGHT_BENCHMARK_HTTP_CASE;
if(selected===undefined){
 for(const [index,variant] of variants.entries())test(variantName(variant),{concurrency:false},async(t)=>{
  const home=await mkdtemp(path.join(os.tmpdir(),'benchmark-http-case-'));
  const environment:NodeJS.ProcessEnv={...isolatedHomeEnv(home),AGENT_INSIGHT_BENCHMARK_HTTP_CASE:String(index)};delete environment.NODE_TEST_CONTEXT;
  const child=spawn(process.execPath,['--import','tsx','--test','--test-reporter=spec',fileURLToPath(import.meta.url)],{cwd:process.cwd(),env:environment,stdio:['ignore','pipe','pipe']});
  let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',value=>{output=(output+String(value)).slice(-120000);});
  const abort=()=>child.kill('SIGTERM');t.signal.addEventListener('abort',abort,{once:true});
  try{const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});assert.equal(code,0,output);assert.match(output,/tests 1(?:\r?\n)/);assert.match(output,/pass 1(?:\r?\n)/);assert.match(output,/fail 0(?:\r?\n)/);assert.match(output,/skipped 0(?:\r?\n)/);}
  finally{t.signal.removeEventListener('abort',abort);await rm(home,{recursive:true,force:true});}
 });
}else{
 if(!/^[0-5]$/.test(selected))throw Error('Invalid Benchmark HTTP fixture case');
const database=createIsolatedDatabase();
process.env.AGENT_INSIGHT_TRACE_STORAGE='core';
const require=createRequire(import.meta.url);
const {withCoreExperiments,runWithCoreExperimentContext,requireCoreExperimentContext}=require('@/lib/storage-core/experiments');
const {benchmarkCoreRpc,benchmarkCallbackRpc}=require('@/lib/benchmark/core-store') as typeof import('@/lib/benchmark/core-store');
const {resumeCoreBenchmarkIntents}=require('@/lib/benchmark/core-runtime');
const {maybeCancelCoreBenchmarkExecution,reconcileCoreBenchmarkCancellation}=require('@/lib/benchmark/core-cancellation');
const {retryCoreBenchmarkCase}=require('@/lib/benchmark/core-retry');
const {createBenchmarkExperiment}=require('@/lib/benchmark/experiment-service');
const {startBenchmarkExperiment}=require('@/lib/benchmark/scheduler');
const {POST:genericRunRoute}=require('@/app/api/experiments/[id]/run/route');
const {POST:genericCreateRoute}=require('@/app/api/experiments/route');
const {POST:environmentPrepareRoute}=require('@/app/api/experiments/environment-preparations/route');
const {resolveReuseEnvironment}=require('@/lib/engine/experiment/reuse-environment');
const {readBenchmarkReuseConfig}=require('@/lib/benchmark/reuse') as typeof import('@/lib/benchmark/reuse');
const {POST:retryResultRoute}=require('@/app/api/experiments/[id]/results/[resultId]/retry/route');
const {getBenchmarkExperimentResult}=require('@/lib/benchmark/experiment-result-service');
const {prisma}=require('@/lib/storage/prisma');
const {POST:executionProgressRoute}=require('@/app/api/benchmark/v1/runs/[runId]/progress/route');
const {POST:executionCompleteRoute}=require('@/app/api/benchmark/v1/runs/[runId]/complete/route');
const {POST:executionArtifactRoute}=require('@/app/api/benchmark/v1/artifacts/route');
const {GET:submissionContentRoute}=require('@/app/api/benchmark/v1/artifacts/[artifactId]/content/route');
const {GET:evaluationContentRoute}=require('@/app/api/benchmark/v1/evaluations/[evaluationId]/artifacts/[artifactId]/content/route');
const {POST:evaluationProgressRoute}=require('@/app/api/benchmark/v1/evaluations/[evaluationId]/progress/route');
const {POST:evaluationCompleteRoute}=require('@/app/api/benchmark/v1/evaluations/[evaluationId]/complete/route');
const {POST:evaluationArtifactRoute}=require('@/app/api/benchmark/v1/evaluations/[evaluationId]/artifacts/route');
const {GET:detailRoute}=require('@/app/api/benchmark/v1/experiments/[experimentId]/route');
const {GET:pollCommandRoute}=require('@/app/api/reliability/client/v1/commands/next/route');
const {POST:commandStatusRoute}=require('@/app/api/reliability/client/v1/commands/[commandId]/status/route');

test.after(async()=>{await prisma.$disconnect();database.dispose();});

const {AgentInsightCallbackClient}=require('../services/executor/src/index.cjs') as {AgentInsightCallbackClient:new(options:Record<string,unknown>)=>{progress(request:unknown,stage:string):Promise<unknown>;uploadArtifact(request:unknown,artifact:unknown):Promise<{artifactId:string}>;complete(request:unknown,completion:unknown):Promise<unknown>}};
const {harborCommand}=require('@/lib/benchmark/harbor-command') as typeof import('@/lib/benchmark/harbor-command');
const {resolveAgentInsightDataPath}=require('@/lib/env') as typeof import('@/lib/env');
const manifest={adapterKey:'harbor',evaluation:{evaluatorKey:'harbor'}};
const makeAnswer = (runId: string) => execFileSync('python3', ['-c', `
import json,sys,tempfile
from pathlib import Path
from services.harbor.benchmark import OPENCODE_MOUNTED_IMPORT,archive_tree,tree_digest,write_json
request=json.loads(Path(sys.argv[1]).read_text())
agent={'name':request['agent'],'model_name':request['model']}
agent_info={}
if request['agent'].startswith('opencode-host.'):
    agent={'import_path':OPENCODE_MOUNTED_IMPORT,'kwargs':{'native_agent':request['agent'].removeprefix('opencode-host.')},'model_name':request['model']}
    agent_info={'name':'opencode-mounted'}
with tempfile.TemporaryDirectory() as temp:
    root=Path(temp)
    submission=root/'submission'
    verifier=submission/'verifier'
    verifier.mkdir(parents=True)
    write_json(verifier/'report.json', {'checks': 'passed'})
    write_json(submission/'result.json', {
        'id':'fixture-trial','task_name':request['taskId'],'finished_at':'finished',
        'agent_execution':{'finished_at':'finished'},
        'config':{'agent':agent},'agent_info':agent_info,
        'verifier_result':{'rewards':{'reward':0.75}},
    })
    write_json(root/'run.json', request | {'trialId':'fixture-trial','submissionHash':tree_digest(submission)})
    sys.stdout.buffer.write(archive_tree(root, 1024*1024))
`,resolveAgentInsightDataPath('harbor','runs',runId,'request.json')]);
const pythonFixture=String.raw`
import json,os,signal,sys,threading,time
from pathlib import Path
from services.storage.tests.test_benchmark_core import BenchmarkCoreTests
from services.storage.tests.test_trace_service import QueryFacts
from services.storage.trace_service import TraceRuntime,create_server
case=BenchmarkCoreTests('runTest');case.setUp()
try:
    case.control.clock=lambda:int(time.time()*1000);case.iam.clock=case.control.clock;case.token=case.iam.issue_session_for_provisioning('alice')
    service=case.service();runtime=TraceRuntime(case.control,QueryFacts(),cursor_secret=b'isolated-benchmark-http-cursor-credential',default_workspace='w',controller_key_file=service.controller_key_file)
    server=create_server(runtime,port=0);worker=threading.Thread(target=server.serve_forever,daemon=True);worker.start()
    with os.fdopen(os.open(sys.argv[1],os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'w') as out:json.dump({'origin':'http://127.0.0.1:'+str(server.server_port),'token':case.token,'controller_key_file':str(service.controller_key_file),'delete_token':case.iam.issue_api_credential(case.token,'w',['delete']),'readonly_token':case.iam.issue_api_credential(case.token,'w',['read'])},out)
    stopped=threading.Event();signal.signal(signal.SIGTERM,lambda *_:stopped.set());stopped.wait();server.shutdown();server.server_close();worker.join()
finally:case.doCleanups()
`;
async function listen(server:http.Server){await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address() as {port:number};return {origin:'http://127.0.0.1:'+address.port,close:()=>new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeIdleConnections();})};}

for(const [caseIndex,variant] of variants.entries()){if(caseIndex!==Number(selected))continue;const [recoverInterruptedRaw,supplemental,retry,cancel,caseRetry]=variant;test(variantName(variant),async(t)=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'benchmark-real-http-'));const config=path.join(directory,'private.json');const child=spawn(process.env.PYTHON||'python3',['-u','-c',pythonFixture,config],{cwd:process.cwd(),stdio:['ignore','ignore','pipe']});let stderr='';child.stderr.on('data',value=>{if(stderr.length<8192)stderr+=String(value);});const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));
 const old={mode:process.env.AGENT_INSIGHT_TRACE_STORAGE,url:process.env.AGENT_INSIGHT_STORAGE_CORE_URL,key:process.env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE};let platform:Awaited<ReturnType<typeof listen>>|undefined;const platformErrors:string[]=[];let blockInlineNormalization=recoverInterruptedRaw;const ownedWork=new Set<Promise<unknown>>();const own=<T,>(work:Promise<T>)=>{ownedWork.add(work);void work.catch(()=>{});return work;};
 try{
  let settings:{origin:string;token:string;controller_key_file:string;delete_token:string;readonly_token:string}|undefined;const deadline=Date.now()+30_000;while(!settings){try{settings=JSON.parse(await readFile(config,'utf8'));}catch{if(child.exitCode!==null)throw Error('Benchmark fixture failed: '+stderr);if(Date.now()>deadline)throw Error('Benchmark fixture startup timed out');await new Promise(resolve=>setTimeout(resolve,20));}}
  process.env.AGENT_INSIGHT_TRACE_STORAGE='core';
const require=createRequire(import.meta.url);process.env.AGENT_INSIGHT_STORAGE_CORE_URL=settings.origin;process.env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE=settings.controller_key_file;
  let interruptedCalls=0;let recoveredIntents=0;const nativeFetch=fetch;
  if(recoverInterruptedRaw)t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,options?:RequestInit)=>{if(String(input).startsWith(settings!.origin)&&String(options?.body||'').includes('load_normalization_work')&&blockInlineNormalization){interruptedCalls++;return Response.json({error:'injected normalization transport interruption'},{status:503});}return nativeFetch(input,options);});
  platform=await listen(http.createServer((incoming,response)=>void(async()=>{
   try{
    const chunks:Buffer[]=[];for await(const value of incoming)chunks.push(Buffer.from(value));const bytes=Buffer.concat(chunks);const url=new URL(incoming.url!,platform!.origin);const headers=new Headers(incoming.headers as Record<string,string>);const request=new Request(url,{method:incoming.method,headers,...(incoming.method==='GET'?{}:{body:bytes})});const segments=url.pathname.split('/');let result:Response;
    if(url.pathname.startsWith('/api/reliability/'))result=url.pathname.endsWith('/next')?await pollCommandRoute(request):await commandStatusRoute(request,{params:Promise.resolve({commandId:segments.at(-2)!})});
    else if(url.pathname==='/api/benchmark/v1/artifacts')result=await executionArtifactRoute(request);
    else if(url.pathname.includes('/evaluations/')&&url.pathname.endsWith('/content'))result=await evaluationContentRoute(request,{params:Promise.resolve({evaluationId:segments.at(-4)!,artifactId:segments.at(-2)!})});
    else if(url.pathname.endsWith('/content'))result=await submissionContentRoute(request,{params:Promise.resolve({artifactId:segments.at(-2)!})});
    else if(url.pathname.includes('/experiments/'))result=await detailRoute(request,{params:Promise.resolve({experimentId:segments.at(-1)!})});
    else if(url.pathname.includes('/runs/'))result=await (url.pathname.endsWith('/progress')?executionProgressRoute:executionCompleteRoute)(request,{params:Promise.resolve({runId:segments.at(-2)!})});
    else result=await (url.pathname.endsWith('/artifacts')?evaluationArtifactRoute:url.pathname.endsWith('/progress')?evaluationProgressRoute:evaluationCompleteRoute)(request,{params:Promise.resolve({evaluationId:segments.at(-2)!})});
    const content=Buffer.from(await result.arrayBuffer());if(result.status>=400)platformErrors.push(result.status+':'+content.toString());response.writeHead(result.status,Object.fromEntries(result.headers));response.end(content);
   }catch(error){const code=error&&typeof error==='object'&&'status'in error?Number(error.status):500;platformErrors.push(String(error));response.writeHead(code,{'content-type':'application/json'});response.end(JSON.stringify({error:{code:'ISOLATED_CALLBACK_FAILED'}}));}
  })()));
  const target=caseIndex===0?{platform:'opencode',agent:'build'}:{platform:'harbor',agent:'oracle'};
  const openCodeDefinition={runtimeKey:'opencode',displayName:'OpenCode',definitionDigest:'sha256:'+'a'.repeat(64),
    targets:[{platform:'opencode',agent:'*'}],parameterGroups:[],parameters:[],presets:[],configuration:{version:2,defaults:{}}};
  const capabilities={actions:['RUN_BENCHMARK_CASE'],platforms:[{id:target.platform,agents:[target.agent],models:['fixture/model'],
    runBenchmarkCase:{returnsTraceId:true},...(caseIndex===0?{parameterDefinitions:[openCodeDefinition]}:{})}],
    executionBindings:[],components:{['agent-runtime/'+target.platform+'/v1']:{ready:true}}};
  await withCoreExperiments(new Request('http://localhost/device-fixture',{headers:{authorization:'Bearer '+settings.token}}),async()=>{await prisma.reliabilityClient.deleteMany({where:{clientId:'device'}});await prisma.reliabilityClient.create({data:{clientId:'device',user:'alice',name:'isolated HTTP device',status:'online',serviceHealth:'healthy',lastSeenAt:new Date(),capabilitiesJson:JSON.stringify(capabilities),credentials:{create:{credentialHash:createHash('sha256').update('dc_iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii').digest('hex')}}}});});
  const taskDir=path.join(directory,'fixture-task');
  await mkdir(taskDir);
  await writeFile(path.join(taskDir,'task.toml'),'[task]\nname = "fixture"\n');
  await writeFile(path.join(taskDir,'instruction.md'),'A public test question');
  const dataset = await harborCommand(['import', taskDir]);
  const reference = {taskId:'fixture',datasetVersion:dataset.datasetVersion};
  const request=new Request('http://localhost/api/experiments',{method:'POST',headers:{authorization:'Bearer '+settings.token,'content-type':'application/json'},body:'{}'});
  await withCoreExperiments(request,async()=>{
   await benchmarkCoreRpc('dataset_import',{dataset_id:'dataset',adapter_key:manifest.adapterKey,source:{datasetVersion:dataset.datasetVersion},public_dataset:{id:'public',name:'Fixture',datasetKind:'benchmark',description:'',fields:[],tags:[],cases:[{id:'dc',input:'public question',expectedOutput:'',trajectory:'',evaluationFocus:'',tags:[],values:{}}]},cases:[{id:'dc',ordinal:0,externalCaseId:'fixture',publicPayload:reference,privatePayload:{},rawCase:{...reference,input:'A public test question'}}],operation_key:'dataset'});
   const created=await createBenchmarkExperiment({user:'alice',name:'HTTP Benchmark',datasetId:'dataset',agentEvalDatasetId:'public',clientId:'device',caseSelection:{mode:'all'},...(supplemental?{evaluatorIds:['preset-agent-trace-quality']}:{}),frozenCustomEvaluators:{schemaVersion:1,cards:{}},runConfig:{...target,model:'fixture/model',agentTimeoutSeconds:30}});let experimentId=created.id;
   if(caseIndex===0){
    const source=await requireCoreExperimentContext().rpc('read',{experiment_id:created.id});
    const snapshot=JSON.parse(source.experiment.configSnapshotJson);
    assert.deepEqual(snapshot.runConfig.agentOptions,{version:2,runtimeKey:'opencode',definitionDigest:openCodeDefinition.definitionDigest,values:{}});
    const nonEmptyOptions={...snapshot.runConfig.agentOptions,values:{temperature:0}};
    assert.deepEqual(readBenchmarkReuseConfig({...snapshot,runConfig:{...snapshot.runConfig,agentOptions:nonEmptyOptions}},source.experiment.cases).runConfig.agentOptions,nonEmptyOptions);
    const headers={authorization:'Bearer '+settings!.token,'content-type':'application/json','idempotency-key':'same-config-fixture'};
    const prepare=new Request(platform!.origin+'/api/experiments/environment-preparations',{method:'POST',headers,
      body:JSON.stringify({sourceExperimentId:created.id,requestId:'same-config-fixture'})});
    await prisma.reliabilityClient.update({where:{clientId:'device'},data:{lastSeenAt:new Date(0)}});
    const offline=await withCoreExperiments(prepare,()=>environmentPrepareRoute(prepare));
    assert.equal(offline.status,409,await offline.clone().text());
    assert.equal((await offline.json()).error.code,'CLIENT_OFFLINE');
    await prisma.reliabilityClient.update({where:{clientId:'device'},data:{lastSeenAt:new Date()}});
    const selection=await withCoreExperiments(prepare,()=>resolveReuseEnvironment('alice',created.id));
    assert.deepEqual(selection.caseIds,['dc']);
    assert.equal(selection.timeoutSeconds,30);
    const clone=()=> {
      const request=new Request(platform!.origin+'/api/experiments',{method:'POST',headers,
        body:JSON.stringify({createMode:'same-config',sourceExperimentId:created.id})});
      return withCoreExperiments(request,()=>genericCreateRoute(request));
    };
    const result=await clone();
    assert.equal(result.status,201,await result.clone().text());
    assert.equal(selection.agentOptions,undefined);
    const cloned=await result.json();
    assert.notEqual(cloned.id,created.id);
    assert.equal((await (await clone()).json()).id,cloned.id);
    const frozen=await requireCoreExperimentContext().rpc('read',{experiment_id:cloned.id});
    assert.equal(frozen.experiment.sourceExperimentId,created.id);
    assert.equal(frozen.experiment.cases.length,1);
    experimentId=cloned.id;
   }
   let started:Awaited<ReturnType<typeof startBenchmarkExperiment>>;
   if(!recoverInterruptedRaw&&!supplemental&&!retry&&!cancel&&!caseRetry){
    const runRequest=new Request(platform!.origin+'/api/experiments/'+experimentId+'/run',{method:'POST',headers:{authorization:'Bearer '+settings!.token,'content-type':'application/json'},body:'{}'});const context=requireCoreExperimentContext();
    const response=await runWithCoreExperimentContext({...context,request:runRequest},()=>genericRunRoute(runRequest,{params:Promise.resolve({id:experimentId})}));assert.equal(response.status,202);started=await response.json();
   }else started=await startBenchmarkExperiment({experimentId,user:'alice',publicCallbackOrigin:platform!.origin,executorCallbackOrigin:platform!.origin});assert.ok(started);if(started.completion instanceof Promise)own(started.completion);
   const deviceHeaders={authorization:'Bearer dc_iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii','x-agent-insight-client-id':'device'};const polled=await fetch(platform!.origin+'/api/reliability/client/v1/commands/next?waitSeconds=10',{headers:deviceHeaders});assert.equal(polled.status,200);const frame=await polled.json() as {commandId:string;action:string;payload:{request:Record<string,unknown>}};assert.equal(frame.action,'RUN_BENCHMARK_CASE');
   const acknowledged=await fetch(platform!.origin+'/api/reliability/client/v1/commands/'+frame.commandId+'/status',{method:'POST',headers:{...deviceHeaders,'content-type':'application/json'},body:JSON.stringify({status:'RUNNING',result:{runId:frame.payload.request.runId,requestDigest:frame.payload.request.requestDigest}})});assert.equal(acknowledged.status,200);await started.completion;const dispatch={request:frame.payload.request};
   assert.equal((dispatch.request.task as {agentConfig:{harborAgentTimeoutOverrideSeconds:number}}).agentConfig.harborAgentTimeoutOverrideSeconds,30);
   assert.equal(dispatch.request.timeoutSeconds,600+1200+30+600+120);
   const client=new AgentInsightCallbackClient({clientId:'device',deviceCredential:'dc_iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii',insightBaseUrl:platform!.origin});await client.progress(dispatch.request,'agent_running');const submission=makeAnswer(String(dispatch.request.runId));const artifact=await client.uploadArtifact(dispatch.request,{name:'answer.zip',mediaType:'application/zip',sha256:'sha256:'+createHash('sha256').update(submission).digest('hex'),bytes:submission});
   if(cancel){const deletion=new Request('http://localhost/api/experiments/'+experimentId,{method:'DELETE',headers:{authorization:'Bearer '+settings!.delete_token}});await withCoreExperiments(deletion,async()=>{const {requireCoreExperimentContext}=require('@/lib/storage-core/experiments');const context=requireCoreExperimentContext();await assert.rejects(async()=>await prisma.reliabilityClient.findFirst({where:{clientId:'device'}}),(error:any)=>error.status===403);const record=await maybeCancelCoreBenchmarkExecution(context,experimentId,{deleteExperiment:true});assert.equal(record?.status,'pending');const target=JSON.parse(record!.targetsJson).find((value:{kind:string})=>value.kind==='benchmark');await assert.rejects(benchmarkCoreRpc('cancel_control',{cancellation_id:record!.id,target_id:'forged-target',operation:'lookup'}),(error:any)=>error.status===409);await assert.rejects(benchmarkCoreRpc('cancel_control',{cancellation_id:record!.id,target_id:target.jobId,command_id:'cmd_wrong',operation:'lookup'}),(error:any)=>error.status===409);await withCoreExperiments(new Request('http://localhost/cancel-denied',{headers:{authorization:'Bearer '+settings!.readonly_token}}),async()=>{await assert.rejects(benchmarkCoreRpc('cancel_control',{cancellation_id:record!.id,target_id:target.jobId,operation:'lookup'}),(error:any)=>error.status===403);});const oldCapability=(dispatch.request.callbackHeaders as Record<string,string>)['x-agent-insight-callback-token'];const fenced=await fetch(platform!.origin+'/api/benchmark/v1/runs/'+dispatch.request.runId+'/progress',{method:'POST',headers:{...deviceHeaders,'x-agent-insight-callback-token':oldCapability,'content-type':'application/json'},body:JSON.stringify({kind:'execution',stage:'agent_running',occurredAt:new Date().toISOString(),progress:{}})});assert.ok([403,404,409].includes(fenced.status));const polled=await fetch(platform!.origin+'/api/reliability/client/v1/commands/next?waitSeconds=10',{headers:deviceHeaders});assert.equal(polled.status,200);const stop=await polled.json() as {commandId:string;action:string;payload:Record<string,unknown>};assert.equal(stop.action,'CANCEL_EXPERIMENT_RUN');assert.deepEqual(stop.payload,{kind:'benchmark',runId:dispatch.request.runId,requestDigest:dispatch.request.requestDigest});const acknowledged=await fetch(platform!.origin+'/api/reliability/client/v1/commands/'+stop.commandId+'/status',{method:'POST',headers:{...deviceHeaders,'content-type':'application/json'},body:JSON.stringify({status:'SUCCEEDED',result:{runId:dispatch.request.runId,status:'cancelled'}})});assert.equal(acknowledged.status,200);const done=await reconcileCoreBenchmarkCancellation(context,record!.id);assert.equal(done?.status,'completed');const capability=(dispatch.request.callbackHeaders as Record<string,string>)['x-agent-insight-callback-token'];const denied=await fetch(platform!.origin+'/api/benchmark/v1/runs/'+dispatch.request.runId+'/progress',{method:'POST',headers:{...deviceHeaders,'x-agent-insight-callback-token':capability,'content-type':'application/json'},body:JSON.stringify({kind:'execution',stage:'agent_running',occurredAt:new Date().toISOString(),progress:{}})});assert.ok([403,404,409].includes(denied.status));});return;}
   const finishTrial = () => client.complete(dispatch.request,{kind:'execution',status:'succeeded',artifacts:[{artifactId:artifact.artifactId,name:'answer.zip',sha256:'sha256:'+createHash('sha256').update(submission).digest('hex')}],runFacts:{},cleanup:{status:'succeeded'}});
   if (recoverInterruptedRaw) await assert.rejects(finishTrial);
   else await finishTrial();
   let result:Awaited<ReturnType<typeof getBenchmarkExperimentResult>>|undefined;const end=Date.now()+15_000;while(Date.now()<end){result=await getBenchmarkExperimentResult({experimentId,user:'alice',page:1,pageSize:20});if(supplemental){await resumeCoreBenchmarkIntents({workerId:'http-supplemental-owner'});const {requireCoreExperimentContext}=require('@/lib/storage-core/experiments');const snapshot=await requireCoreExperimentContext().rpc('read',{experiment_id:experimentId}) as {experiment:{cases:Array<{results:Array<{evaluatorId:string;status:string;score:number|null}>}>}};const extra=snapshot.experiment.cases[0].results.find(row=>row.evaluatorId==='preset-agent-trace-quality');if(extra?.status==='failed'){assert.equal(extra.score,null);result=await getBenchmarkExperimentResult({experimentId,user:'alice',page:1,pageSize:20});break;}}else if(result.progress.completed===1)break;if(recoverInterruptedRaw){const jobs=await benchmarkCoreRpc<Array<{protocol_state:string}>>('list_jobs',{experiment_id:experimentId});if(interruptedCalls>0&&jobs.some(job=>job.protocol_state==='normalizing')){const recovery=await resumeCoreBenchmarkIntents({workerId:'http-raw-recovery'});recoveredIntents+=recovery.completed;blockInlineNormalization=false;}}await new Promise(resolve=>setTimeout(resolve,30));}
   if(retry){
    const context = requireCoreExperimentContext();
    type TestResult = { id: string; evaluatorId: string; status: string; attempts: number };
    type TestSnapshot = { experiment: { cases: Array<{ results: TestResult[] }> } };
    const snapshot = await context.rpc('read', { experiment_id: experimentId }) as TestSnapshot;
    const primary = snapshot.experiment.cases[0].results.find(row => row.evaluatorId === 'benchmark:' + manifest.evaluation.evaluatorKey);
    assert.ok(primary);
    const retryRequest = new Request(platform!.origin + '/api/experiments/' + experimentId + '/results/' + primary.id + '/retry', {
      method: 'POST', headers: { authorization: 'Bearer ' + settings!.token },
    });
    const response = await retryResultRoute(retryRequest, { params: Promise.resolve({ id: experimentId, resultId: primary.id }) });
    assert.equal(response.status, 200, await response.clone().text());
    const started = await response.json();
    assert.equal(started.status, 'running');
    assert.ok(started.evaluationRunId);
    const until = Date.now() + 15_000;
    let completed = false;
    while(Date.now() < until){
      const current = await context.rpc('read', { experiment_id: experimentId }) as TestSnapshot;
      if (current.experiment.cases[0].results.some(row => row.evaluatorId === primary.evaluatorId && row.status === 'done' && row.attempts === 2)) {
        result = await getBenchmarkExperimentResult({ experimentId, user: 'alice', page: 1, pageSize: 20 });
        completed = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.ok(completed, 'Expected the second evaluation to complete');
    assert.equal(await prisma.reliabilityCommand.count({ where: { action: 'RUN_BENCHMARK_CASE' } }), 1);
   }
   if(caseRetry){
    const {requireCoreExperimentContext}=require('@/lib/storage-core/experiments');const context=requireCoreExperimentContext();
    const before=await benchmarkCoreRpc<Array<{job_id:string;kind:string;attempt_no:number;retry_of_job_id:string|null}>>('list_jobs',{experiment_id:experimentId});const original=before.find(job=>job.kind==='execute')!;
    const snapshot=await context.rpc('read',{experiment_id:experimentId}) as {experiment:{cases:Array<{id:string}>}};
    const next=await retryCoreBenchmarkCase({experimentId,caseId:snapshot.experiment.cases[0].id,user:'alice'});own(next.completion);assert.notEqual(next.runId,original.job_id);
    const deviceHeaders={authorization:'Bearer dc_iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii','x-agent-insight-client-id':'device'};
    const polled=await fetch(platform!.origin+'/api/reliability/client/v1/commands/next?waitSeconds=10',{headers:deviceHeaders});assert.equal(polled.status,200);const frame=await polled.json() as {commandId:string;action:string;payload:{request:Record<string,unknown>}};assert.equal(frame.action,'RUN_BENCHMARK_CASE');assert.equal(frame.payload.request.runId,next.runId);
    const acknowledged=await fetch(platform!.origin+'/api/reliability/client/v1/commands/'+frame.commandId+'/status',{method:'POST',headers:{...deviceHeaders,'content-type':'application/json'},body:JSON.stringify({status:'RUNNING',result:{runId:frame.payload.request.runId,requestDigest:frame.payload.request.requestDigest}})});assert.equal(acknowledged.status,200);await next.completion;
    const client=new AgentInsightCallbackClient({clientId:'device',deviceCredential:'dc_iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii',insightBaseUrl:platform!.origin});await client.progress(frame.payload.request,'agent_running');const bytes=makeAnswer(String(frame.payload.request.runId));const digest='sha256:'+createHash('sha256').update(bytes).digest('hex');const artifact=await client.uploadArtifact(frame.payload.request,{name:'answer.zip',mediaType:'application/zip',sha256:digest,bytes});await client.complete(frame.payload.request,{kind:'execution',status:'succeeded',artifacts:[{artifactId:artifact.artifactId,name:'answer.zip',sha256:digest}],runFacts:{},cleanup:{status:'succeeded'}});
    const until=Date.now()+15000;while(Date.now()<until){result=await getBenchmarkExperimentResult({experimentId,user:'alice',page:1,pageSize:20});const jobs=await benchmarkCoreRpc<Array<{job_id:string;kind:string;attempt_no:number;retry_of_job_id:string|null;protocol_state:string}>>('list_jobs',{experiment_id:experimentId});if(jobs.some(job=>job.kind==='evaluate'&&job.protocol_state==='completed'&&job.job_id!==before.find(old=>old.kind==='evaluate')?.job_id)){const rerun=jobs.find(job=>job.job_id===next.runId)!;assert.equal(rerun.attempt_no,2);assert.equal(rerun.retry_of_job_id,original.job_id);result=await getBenchmarkExperimentResult({experimentId,user:'alice',page:1,pageSize:20});break;}await new Promise(resolve=>setTimeout(resolve,30));}
    assert.equal(await prisma.reliabilityCommand.count({where:{action:'RUN_BENCHMARK_CASE'}}),2);
   }
   if(recoverInterruptedRaw){assert.ok(interruptedCalls>0);assert.equal(recoveredIntents,1);assert.ok(platformErrors.every(error=>error.startsWith('503:')));}else assert.deepEqual(platformErrors,[]);assert.equal(result?.cases[0].score,75);assert.equal(result?.cases[0].runStatus,'evaluated');assert.equal(result?.cases[0].evidenceArtifacts.length,1);assert.equal(JSON.stringify(result).includes('PRIVATE GOLD'),false);const publicRead=await fetch(platform!.origin+'/api/benchmark/v1/experiments/'+experimentId,{headers:{authorization:'Bearer '+settings!.token}});assert.equal(publicRead.status,200);assert.deepEqual(await publicRead.json(),JSON.parse(JSON.stringify(result)));
   const evidence = await fetch(platform!.origin+result!.cases[0].evidenceArtifacts[0].contentUrl,{headers:{authorization:'Bearer '+settings!.token}});
   assert.equal(evidence.status,200,await evidence.clone().text());
   assert.deepEqual(await evidence.json(),{checks:'passed'});
  });
 }finally{
  blockInlineNormalization=false;
  await Promise.allSettled([...ownedWork]);
  await (require('@/lib/benchmark/scheduler') as typeof import('@/lib/benchmark/scheduler')).stopBenchmarkBackgroundWorkForTest();
  await platform?.close();if(child.exitCode===null)child.kill('SIGTERM');await exited;for(const [name,value] of [['AGENT_INSIGHT_TRACE_STORAGE',old.mode],['AGENT_INSIGHT_STORAGE_CORE_URL',old.url],['AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE',old.key]]){if(value===undefined)delete process.env[name!];else process.env[name!]=value;}await rm(directory,{recursive:true,force:true});}
});

}
}
