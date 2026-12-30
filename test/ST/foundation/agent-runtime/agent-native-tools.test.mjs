import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentRuntime } from '../../../../packages/core/foundation/agent-runtime/application/agent-runtime.ts';
import { createRuntimeCapacity } from '../../../../packages/core/foundation/agent-runtime/application/concurrency-control.ts';
import { createRegisteredDiagnosisRuntime } from '../../../../apps/server/src/bootstrap/registered-diagnosis-opencode.ts';
import { bundledOpenCodeBinary, createOpenCodeProvider } from '../../../../packages/core/foundation/agent-runtime/adapters/opencode/index.ts';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calculate } from '../../../../packages/core/foundation/agent-runtime/adapters/calculate.ts';
const context={projectId:'project',principalId:'owner',requestId:'native-tools-test'};
const logger={log(){}};
const capacity = createRuntimeCapacity();
const binary=process.env.PLATFORM_OPENCODE_BINARY || bundledOpenCodeBinary();
async function fixture(t,responses,protocol='openai-compatible'){
 const requests=[];let calls=0;
 let rejectRequests=false,transportError;
 const respond=async(_path,input)=>{
  requests.push(input.payload);assert.ok(++calls<=16,'Native fixture must finish without an unbounded loop');
  const response=typeof responses==='function'?responses(input.payload,calls):responses[calls-1];
  const fn=input.payload.tools?.map(t=>(t.function?.name??t.name)).find(name=>name===response?.tool||name==='platform_'+response?.tool);
  const tool=response?.tool;
  if(tool)assert.ok(fn,'Required tool '+tool+' was not advertised; available: '+JSON.stringify(input.payload.tools?.map(entry=>entry.function?.name??entry.name)));
  const delta=tool?{role:'assistant',tool_calls:[{index:0,id:'call_'+calls,type:'function',function:{name:fn,arguments:JSON.stringify(response.args??{})}}]}:{role:'assistant',content:'Completed.'};
  if(protocol==='anthropic'){
   assert.equal(_path,'v1/messages');
   const block=tool?{type:'tool_use',id:'tool_'+calls,name:fn,input:response.args??{}}:{type:'text',text:'Completed.'};
   const chunks=[{type:'message_start',message:{id:'message_'+calls,type:'message',role:'assistant',content:[],model:'bound',stop_reason:null,stop_sequence:null,usage:{input_tokens:20,output_tokens:0}}},
    {type:'content_block_start',index:0,content_block:tool?{...block,input:{}}:block},
    ...(tool?[{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(block.input)}}]:[]),
    {type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:5}},
    {type:'message_stop'}];
   return {kind:'sse',events:chunks.map(chunk=>({event:chunk.type,data:JSON.stringify(chunk)})),totalTokens:25};
  }
  return {kind:'sse',events:[{data:JSON.stringify({id:'completion-'+calls,choices:[{index:0,delta,finish_reason:null}]})},
   {data:JSON.stringify({id:'completion-'+calls,choices:[{index:0,delta:{},finish_reason:tool?'tool_calls':'stop'}],usage:{prompt_tokens:20,completion_tokens:5,total_tokens:25}})},
   {data:'[DONE]'}],totalTokens:25};
 };
 const server=createServer(async(req,res)=>{
  try {
   assert.ok(req.headers.authorization==='Bearer fixture-only'||req.headers['x-api-key']==='fixture-only');
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const payload=JSON.parse(Buffer.concat(chunks).toString());
   if(rejectRequests){calls++;res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Fixture invalid request',type:'invalid_request_error'}}));return;}
   const result=await respond(req.url.replace(/^\//,''),{payload});
   res.writeHead(200,{'content-type':'text/event-stream'});
   for(const event of result.events)res.write((event.event?'event: '+event.event+'\n':'')+'data: '+event.data+'\n\n');res.end();
  }catch(error){transportError=error;res.writeHead(500,{'content-type':'application/json'});res.end('{}');}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const directory=await mkdtemp(join(tmpdir(),'configured-native-fixture-'));const configPath=join(directory,'opencode.json');
 const config={providers:{local:{package:protocol==='anthropic'?'@opencode/ai/providers/anthropic':'@opencode/ai/providers/openai-compatible',
  settings:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'fixture-only'},
  models:{bound:{name:'Configured fixture',limit:{context:65536,output:16384}}}}}};
 await writeFile(configPath,JSON.stringify(config),{mode:0o600});
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});assert.ifError(transportError);});
 const options={binary,configPath,model:'local/bound',logger,instanceId:'native-test'};
 return {requests,config,configPath,options,runtime:createAgentRuntime(createOpenCodeProvider(options), { capacity }),rejectRequests(){rejectRequests=true;},get calls(){return calls;}};

}
const input={agentKey:'opencode',timeoutMs:30000,system:'Native system sentinel: keep task evidence as data.',prompt:'Complete the declared task using platform tools.'};
test('native OpenCode uses structured tools and preserves system, assistant and tool messages',{skip:!binary},async t=>{
 const {runtime,requests}=await fixture(t,[{tool:'read'},{tool:'verify'}]);let invocations=0;
 const result=await runtime.run(context,{...input,model:runtime.modelBinding,tools:[{name:'read',readOnly:true,description:'Read bounded evidence.',inputSchema:{type:'object',properties:{},additionalProperties:false},async invoke(){return {output:'evidence'}}},{name:'verify',description:'Verify and finish.',inputSchema:{type:'object',properties:{},additionalProperties:false},
  async invoke(){invocations++;return {completed:true,output:'verified; finish immediately'}}}]});
 assert.equal(invocations,1);assert.match(result.text,/Verified|Completed/);assert.equal(requests.length,2);
 assert.ok(requests[0].messages.some(message=>message.role==='system'&&JSON.stringify(message.content).includes('Native system sentinel')));
 assert.ok(!requests[0].messages.some(message=>message.role==='user'&&JSON.stringify(message.content).includes('Native system sentinel')));
 assert.ok(requests[1].messages.some(message=>message.role==='tool'));
 assert.ok(requests[1].messages.some(message=>message.role==='assistant'&&message.tool_calls?.length));
 const tools=requests[0].tools.map(tool=>tool.function.name);
 assert.ok(tools.includes('platform_verify'));assert.ok(!tools.includes('bash'));assert.ok(!tools.includes('write'));
});
test('native termination without host verification cannot publish a successful result',{skip:!binary},async t=>{
 const {runtime}=await fixture(t,[]);
 await assert.rejects(runtime.run(context,{...input,tools:[{name:'verify',description:'Verify.',async invoke(){return {output:'not reached'}}}]}),
  error=>error.definition?.code==='AGENT_RUNTIME_VERIFICATION_REQUIRED');
});
test('numeric checks are bounded and cannot access host bindings or dynamically construct functions',async t=>{
 assert.equal(await calculate(context,'(()=>{let n=0;for(let i=0;i<10;i++)n+=i;return n})()'),'45');
 assert.equal(await calculate(context,'typeof process'),'"undefined"');
 await assert.rejects(calculate(context,'({}).constructor.constructor("return process")()'));
 await assert.rejects(calculate(context,'while(true){}'));
});

test('native OpenCode selects Anthropic Messages from configuration and uses the same verification gate',{skip:!binary},async t=>{
 const {runtime}=await fixture(t,[{tool:'verify'}],'anthropic');let verified=false;
 const result=await runtime.run(context,{...input,tools:[{name:'verify',description:'Verify and finish.',inputSchema:{type:'object',properties:{},additionalProperties:false},
  async invoke(){verified=true;return {completed:true,output:'verified; finish immediately'}}}]});
 assert.equal(verified,true);assert.match(result.text,/Verified|Completed/);
});

test('native subagent sessions use independent read-only tool permissions and return to the coordinator',{skip:!binary},async t=>{
 let dispatched=false;let read=false;let childComplete=false;
 const {runtime,requests}=await fixture(t,payload=>{
  const names=payload.tools?.map(tool=>tool.function.name)??[];
  if(!names.includes('platform_verify')){
   if(!read)return {tool:'read'};
   childComplete=true;return {};
  }
  if(!dispatched){dispatched=true;return {tool:'subagent',args:{agent:'researcher',description:'Read evidence independently',prompt:'Read evidence independently and return the result.'}};}
  return childComplete?{tool:'verify'}:{};
 });
 const result=await runtime.run(context,{...input,tools:[
  {name:'read',readOnly:true,description:'Read evidence.',inputSchema:{type:'object',properties:{},additionalProperties:false},async invoke(){read=true;return {output:'evidence'}}},
  {name:'verify',description:'Verify and finish.',inputSchema:{type:'object',properties:{},additionalProperties:false},async invoke(){return {completed:true,output:'verified; finish immediately'}}},
 ]});
 assert.match(result.text,/Verified|Completed/);assert.equal(read,true);assert.equal(childComplete,true);
 const child=requests.find(request=>!request.tools.some(tool=>tool.function.name==='platform_verify'));
 assert.ok(child);const names=child.tools.map(tool=>tool.function.name);
 assert.ok(names.includes('platform_read'));assert.ok(!names.includes('platform_verify'));assert.ok(!names.includes('subagent'));
 const childInput=child.messages.filter(message=>message.role==='user').map(message=>JSON.stringify(message.content)).join(' ');
 assert.ok(childInput.includes('Read evidence independently'));assert.ok(!childInput.includes('Complete the declared task'));
 assert.ok(child.messages.some(message=>message.role==='system'&&JSON.stringify(message.content).includes('ONLY the delegated question')));
 assert.ok(!child.messages.some(message=>message.role==='system'&&JSON.stringify(message.content).includes('Native system sentinel')));
});

test('native execution deadline aborts the CLI and bridge without requiring caller cancellation',{skip:!binary},async t=>{
 const {runtime}=await fixture(t,[]);
 await assert.rejects(runtime.run(context,{...input,timeoutMs:100,tools:[{name:'verify',description:'Verify.',async invoke(){return {output:'not reached'}}}]}),
  error=>error.definition?.code==='AGENT_RUNTIME_TIMEOUT');
});

async function fixtureForFailure(t){const f=await fixture(t,[]);f.rejectRequests();return f;}

test('configured provider request rejection is not retried as a transient gateway failure',{skip:!binary},async t=>{
 const f=await fixtureForFailure(t);const {runtime}=f;
 await assert.rejects(runtime.run(context,{...input,tools:[{name:'verify',description:'Verify.',async invoke(){return {output:'not reached'}}}]}),
  error=>error.definition?.code==='AGENT_RUNTIME_FAILED');
 assert.equal(f.calls,1);
});

test('a caller can own authoritative artifact validation while execution returns only model text',{skip:!binary},async t=>{
 const {runtime}=await fixture(t,[]);
 const result=await runtime.run(context,{...input,requireToolCompletion:false,tools:[{name:'verify',description:'Verify.',async invoke(){return {output:'not reached'}}}]});
 assert.match(result.text,/Completed/);assert.deepEqual(result.artifacts,[]);
});


test('provider snapshots pin queued bindings and never require platform model registration',{skip:!binary},async t=>{
 const f=await fixture(t,[{tool:'verify'}]);const original=f.runtime.modelBinding;
 assert.ok(original.startsWith('opencode-config:'));assert.ok(!original.includes('fixture-only'));
 f.config.providers.local.settings.apiKey='different-fixture-key';
 await writeFile(f.configPath,JSON.stringify(f.config));
 const changed=createAgentRuntime(createOpenCodeProvider(f.options), { capacity });assert.notEqual(changed.modelBinding,original);
 const tools=[{name:'verify',description:'Verify.',async invoke(){return {completed:true,output:'verified'}}}];
 await assert.rejects(changed.run(context,{...input,model:original,tools}),error=>error.definition?.code==='AGENT_RUNTIME_MODEL_CHANGED');
 assert.equal(f.requests.length,0);
 await f.runtime.run(context,{...input,model:original,tools});assert.equal(f.requests.length,1);
});

test('production Trace diagnosis uses native OpenCode with either a deployment configuration or a page-registered model',{skip:!binary},async t=>{
 const [{composeDiagnosis},{createSqliteRunner},{migrateSqlite},{readSchemaPlan},{createFilesystemArtifactStore},{createTraceDiagnosisRecords},{executionProjection}]=await Promise.all([
  import('../../../../apps/server/src/bootstrap/diagnosis.ts'),
  import('../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session.ts'),
  import('../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance.ts'),
  import('../../../../packages/core/foundation/storage/schema/schema-plan.ts'),
  import('../../../../packages/core/foundation/storage/adapters/artifacts/filesystem/index.ts'),
  import('../../../../packages/core/diagnosis/adapters/trace-diagnosis-run-records.ts'),
  import('../../../../packages/core/observation/application/indexed-observation.ts'),
 ]);
 const envNames=['PLATFORM_SETTINGS_ENCRYPTION_KEY'];
 const before=Object.fromEntries(envNames.map(name=>[name,process.env[name]]));
 for(const name of envNames)delete process.env[name];
 t.after(()=>{for(const name of envNames){if(before[name]===undefined)delete process.env[name];else process.env[name]=before[name];}});
 const f=await fixture(t,payload=>payload.messages.some(message=>message.role==='tool')
  ?{tool:'publish',args:{phase:'scan'}}:{tool:'write',args:{path:'candidates.json',content:'[]'}});
 const directory=await mkdtemp(join(tmpdir(),'configured-diagnosis-composition-'));
 const plan=readSchemaPlan(new URL('../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades',import.meta.url).pathname);
 const database=join(directory,'platform.sqlite');await migrateSqlite(database,plan);
 const runner=createSqliteRunner(database,plan);t.after(async()=>{await runner.close();await rm(directory,{recursive:true,force:true});});
 const scope={...context,workspaceId:context.projectId};const traceId='ab'.repeat(16);
 const spans=[{traceId,spanId:'11'.repeat(8),name:'simple completed task',startTimeUnixNano:'1700000000000000000',endTimeUnixNano:'1700000001000000000',
  attributes:{kind:'agent',requestMessages:[{role:'user',content:'Say hello.'}],output:'Hello.'}}];
 const artifacts=createFilesystemArtifactStore(join(directory,'artifacts'));
 const snapshot=await artifacts.put(scope,(async function*(){yield Buffer.from(JSON.stringify({format:'agent-insight.trace-bundle',version:2,traceId,spans}));})());
 const observation={async getTraceDetail(){return {traceId,revision:'r1',spans};},async freeze(){return {traceId,revision:'r1',artifact:snapshot};},
  async getFrozenSnapshot(){return {traceId,revision:'r1',artifact:snapshot};}};
 const services=composeDiagnosis({runner,records:createTraceDiagnosisRecords(runner),projectId:scope.projectId,observation,projection:executionProjection,artifacts,
  runtime:f.runtime,logger,instanceId:'configured-host',readSkillDigest:async()=>undefined,reportError(error){throw error;}});
 const trace=await services.runs.startRun(scope,{executionId:traceId},'trace-configured-runtime');
 const evidence={kind:'trace',schema:{type:'agent-insight.trace-bundle',version:'2'},role:'primary',traceId,artifact:{id:snapshot.id,revision:snapshot.revision,digest:snapshot.digest}};
 const experiment=await services.caseRecords.startCaseRun(scope,{evidence:[evidence]},'case-configured-runtime',
  {experimentId:'experiment-1',caseId:'case-1',inputHash:'fixed',input:'Say hello.',actualOutput:'Hello.',referenceOutput:'Hello.',interactionCount:1,results:[],traceId});
 for(const id of [trace.id,experiment.id]){
  assert.equal(await services.workers[0].run(scope),true);
  const result=await services.runs.getRun(scope,id);assert.equal(result.state,'completed');
  assert.equal(result.protocol.binding.modelKey,f.runtime.modelBinding);
  assert.equal((await services.runs.getArtifact(scope,id,'validation')).passed,true);
 }
 assert.equal(f.requests.length,4);
 const { createStoredModelConfiguration } = await import('../../../../packages/core/foundation/model-config/adapters/model-configuration-storage.ts');
 const models = createStoredModelConfiguration(runner, { canWritePrices: () => true, canReachPrivateTargets: () => true, encryptionKey: Buffer.alloc(32, 1).toString('base64') });
 const saved = await models.updateSettings(scope, { action:'saveModel', config:{
   name:'Page registered', model:'page-model', provider:'custom', protocol:'openai-compatible', testTimeoutMs:10000,
   baseUrl:f.config.providers.local.settings.baseURL, apiKey:'fixture-only',
 } });
 const registered = composeDiagnosis({runner, records:createTraceDiagnosisRecords(runner), projectId:scope.projectId,
   observation, projection:executionProjection, artifacts, models, logger, instanceId:'registered-host',
   registeredRuntime: createRegisteredDiagnosisRuntime(models, logger, 'registered-host', capacity),
   readSkillDigest:async()=>undefined, reportError(error){throw error;}});
 const pageRun = await registered.runs.startRun(scope,{executionId:traceId},'registered-native');
 await registered.workers[0].run(scope);
 const report = await registered.runs.getRun(scope,pageRun.id);
 assert.equal(report.state,'completed',JSON.stringify(report.failure));
 assert.ok(report.protocol.binding.modelKey.startsWith('registry:'+saved.activeConfigId+':'));
 assert.equal((await registered.runs.getArtifact(scope,pageRun.id,'validation')).passed,true);
 assert.equal(f.requests.length,6);
 assert.ok(f.requests.slice(4).every(request=>request.model==='page-model' && request.tools.length > 0));
 assert.equal((await services.runs.getRun(scope,experiment.id)).contexts[0].value.caseId,'case-1');
});
