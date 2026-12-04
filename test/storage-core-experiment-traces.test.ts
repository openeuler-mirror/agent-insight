import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {withCoreExperiments} from '@/lib/storage-core/experiments';
import {GET} from '@/app/api/experiments/traces/route';
test('experiment Trace selection reads authorized new facts and retains the old page DTO and filters',async()=>{
 const previous=process.env.AGENT_INSIGHT_TRACE_STORAGE;process.env.AGENT_INSIGHT_TRACE_STORAGE='core';process.env.AGENT_INSIGHT_STORAGE_CORE_URL='http://127.0.0.1:19000';
 const request=new Request('http://localhost/api/experiments/traces?agent=build&model=selected&search=完整&tagIds=tag&pageSize=1',{headers:{authorization:'Bearer api_'+'T'.repeat(43)}});let reads=0;
 const fetcher:typeof fetch=async(url)=>{
  const parsed=new URL(String(url));if(parsed.pathname==='/v1/auth/me')return Response.json({principal_id:'owner',username:'owner',workspace_id:'w',workspaces:[{workspace_id:'w'}]});
  assert.equal(parsed.pathname,'/v1/compat/observe/data');assert.equal(parsed.searchParams.get('workspace_id'),'w');assert.equal(parsed.searchParams.get('agentName'),'build');assert.equal(parsed.searchParams.get('query'),'完整');assert.equal(parsed.searchParams.get('tagIds'),'tag');assert.equal(parsed.searchParams.get('ownership'),'user');assert.deepEqual(JSON.parse(parsed.searchParams.get('filters')!),[{column:'model',operator:'=',value:'selected'}]);reads++;
  return Response.json({value:[{upload_id:'execution',task_id:'task',query:'完整输入',final_result:'实际输出',latency:12,tokens:15,timestamp:'2026-11-14T00:00:00Z',tool_call_error_count:0,trace_status:'success',model:'selected',skills:['skill'],invoked_skills:[{name:'skill',version:2}]}]});
 };
 try{const response=await withCoreExperiments(request,()=>GET(request),{fetcher});assert.equal(response.status,200);assert.deepEqual(await response.json(),{total:1,page:1,pageSize:1,items:[{id:'execution',taskId:'task',query:'完整输入',finalResult:'实际输出',latency:12,tokens:15,timestamp:'2026-11-14T00:00:00Z',ok:true,model:'selected',skillName:'skill',skillVersion:2}]});assert.equal(reads,1);}
 finally{if(previous===undefined)delete process.env.AGENT_INSIGHT_TRACE_STORAGE;else process.env.AGENT_INSIGHT_TRACE_STORAGE=previous;}
});

test('Jiuwen uses the bound client catalogue for Core Trace lists and both comparison groups, without warning on stale names', async t => {
 const {startIsolatedControlCore} = await import('./helpers/isolated-control-core');
 const {prisma} = await import('@/lib/storage/prisma');
 const {initialEnterpriseComparisonCases} = await import('@/lib/engine/experiment/comparison-runner');
 const agent = 'jiuwen-ee-' + 'a'.repeat(32);
 const fixture = await startIsolatedControlCore(['alice', 'bob']);
 t.after(() => fixture.dispose());
 const catalogOwner='catalog-owner';
 const identityFile=path.join(fixture.root,'identity-mapping.json');
 const previousIdentityFile=process.env.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE;
 await writeFile(identityFile,JSON.stringify({version:1,core_origin:fixture.origin,bindings:[{
   legacy_username:catalogOwner,legacy_api_key_sha256:'a'.repeat(64),principal_id:'alice',workspace_id:'alice',credential:fixture.tokens.alice,
 }]}),{mode:0o600});
 process.env.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE=identityFile;
 t.after(()=>{if(previousIdentityFile===undefined)delete process.env.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE;else process.env.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE=previousIdentityFile;});
 const {resolveUser}=await import('@/lib/auth/auth');
 const {username}=await fixture.run('alice',()=>resolveUser(fixture.request('alice')));
 assert.equal(username,catalogOwner);
 const catalog = (traceAgentName: string) => JSON.stringify({actions:['RUN_EXPERIMENT_CASE'],platforms:[{id:'jiuwenswarm',agents:[agent],
   actions:['RUN_EXPERIMENT_CASE'],runExperimentCase:{version:2,ready:true,returnsTraceId:true},
   agentCatalog:[{id:agent,label:'显示标签',traceAgentName,ready:true,models:[]}]}]});
 const request = new Request('http://localhost/api/experiments/traces?agent='+agent+'&search=example',
   {headers:fixture.request('alice').headers});
 const reads: URLSearchParams[] = [];
 const groups = [{id:'a',key:'A',variableValue:'m1'}, {id:'b',key:'B',variableValue:'m2'}];
 const {GET: agents} = await import('@/app/api/experiments/agents/route');
 let groupReads = 0;
 const ordinaryTraces = ['alice', 'bob'].map(user => ({user, agentName:'ordinary', framework:'opencode', upload_id:'ordinary-'+user}));
 const fetcher: typeof fetch = async (url, init) => {
   const parsed = new URL(String(url));
   if (parsed.pathname !== '/v1/compat/observe/data') return fetch(url, init);
   const query = parsed.searchParams;
   reads.push(query);
   if (query.get('summary') === 'agentGroups') {
     if (++groupReads === 1) return Response.json({code:'TRACE_INDEXING'}, {status:503});
     assert.equal(query.get('workspace_id'), 'alice');
     assert.equal(query.get('ownership'), 'user');
     if (query.has('traceUser')) {
       assert.equal(query.get('traceUser'), 'alice');
       assert.equal(query.get('framework'), 'jiuwenswarm');
       return Response.json({value:{agentGroups:[
         {agentName:'template',framework:'jiuwenswarm',traces:1},
         {agentName:'stale',framework:'jiuwenswarm',traces:1},
       ]}});
     }
     return Response.json({value:{agentGroups:[
       {agentName:'template',framework:'jiuwenswarm',traces:2},
       {agentName:'ordinary',framework:'opencode',traces:2},
       {agentName:'template',framework:'opencode',traces:1},
       {agentName:'stale',framework:'jiuwenswarm',traces:1},
     ]}});
   }
   if (query.get('agentName') === 'ordinary') {
     assert.equal(query.has('traceUser'), false);
     return Response.json({value:ordinaryTraces});
   }
   assert.equal(query.get('workspace_id'), 'alice');
   assert.equal(query.get('agentName'), 'template');
   assert.equal(query.get('framework'), 'jiuwenswarm');
   assert.equal(query.get('traceUser'), 'alice');
   assert.equal(query.get('ownership'), 'user');
   assert.notEqual(query.get('includeSubagents'), 'true');
   const model = JSON.parse(query.get('filters')||'[]')[0]?.value || 'default';
   return Response.json({value:[{upload_id:'trace-'+model, task_id:'task-'+model, query:'example',
     timestamp:'2026-11-15T12:00:00Z', agentName:'template', model, framework:'jiuwenswarm', user:'alice'}]});
 };
 const list = () => withCoreExperiments(request,()=>GET(request),{fetcher});
 await fixture.run('bob',()=>prisma.reliabilityClient.create({data:{user:'bob',clientId:'other',name:'other',lastSeenAt:new Date(),capabilitiesJson:catalog('other')}}));
 const missing = await list(); assert.equal(missing.status,409); assert.equal((await missing.json()).code,'JIUWEN_TRACE_AGENT_NAME_MISSING');
 await fixture.run('alice',()=>prisma.reliabilityClient.createMany({data:[
   {id:'a',user:username,clientId:'online',name:'new',lastSeenAt:new Date(),status:'online',capabilitiesJson:catalog('template')},
   {id:'b',user:username,clientId:'offline',name:'old',lastSeenAt:new Date(0),capabilitiesJson:catalog('stale')},
 ]}));
 const response = await list(); assert.equal(response.status,200);
 const result = await response.json(); assert.equal(result.mappingWarning,undefined);
 assert.deepEqual(result.items.map((row:{id:string})=>row.id),['trace-default']); assert.equal(reads[0].get('query'),'example');
 const candidatesRequest = new Request('http://localhost/api/experiments/agents',{headers:request.headers});
 const candidates = await withCoreExperiments(candidatesRequest,()=>agents(candidatesRequest),{fetcher});
 assert.equal(candidates.status,200);
 const payload = await candidates.json();
 assert.equal(groupReads, 3);
 assert.equal(result.total, 1);
 assert.equal(payload.agents.find((item:{name:string})=>item.name===agent)?.traces, result.total);
 const ordinaryRequest = new Request('http://localhost/api/experiments/traces?agent=ordinary', {headers:request.headers});
 const ordinaryResponse = await withCoreExperiments(ordinaryRequest,()=>GET(ordinaryRequest),{fetcher});
 assert.equal(ordinaryResponse.status, 200);
 const ordinary = await ordinaryResponse.json();
 assert.equal(ordinary.total, 2);
 assert.equal(payload.agents.find((item:{name:string})=>item.name==='ordinary')?.traces, ordinary.total);
 const cases = await withCoreExperiments(request,()=>initialEnterpriseComparisonCases('example-experiment',agent,groups),{fetcher});
 assert.deepEqual(cases.map(row=>[row.groupId,row.executionId]),[['a','trace-m1'],['b','trace-m2']]);
 const {requireCoreExperimentContext,runWithCoreExperimentContext} = await import('@/lib/storage-core/experiments');
 const {createComparisonExperiment,rescanComparison} = await import('@/lib/engine/experiment/comparison-runner');
 const {cloneExperimentFromFrozenConfig} = await import('@/lib/engine/experiment/reuse-config');
 const writes: Array<Record<string,unknown>> = [];
 const create = () => createComparisonExperiment({user:catalogOwner,name:'Jiuwen',agentName:agent,variableDimension:'llm',
   groups:[{key:'A',value:'m1'},{key:'B',value:'m2'}],evaluatorIds:['preset-agent-trace-quality']});
 const run = <T>(action:()=>Promise<T>) => withCoreExperiments(request,()=>{
   const context = requireCoreExperimentContext();
   return runWithCoreExperimentContext({...context,rpc:async(op,body={})=>{
     if(op==='lookup_operation')return {found:false};
     if(op==='create'){const data=body.experiment as Record<string,unknown>;writes.push(data);return {experiment:{id:data.id}};}
     if(op==='read')return {revision:'1',experiment:{...writes.find(item=>item.id===body.experiment_id),status:'done'}};
     throw new Error('Unexpected experiment operation '+op);
   }},action);
 },{fetcher});
 const original = await run(create);
 const clone = await run(()=>cloneExperimentFromFrozenConfig({sourceExperimentId:original.id,user:catalogOwner}));
 assert.notEqual(clone.id, original.id);
 assert.equal(writes.length,2);
 for(const saved of writes){
   assert.equal(saved.agentName,agent);
   const cases=saved.cases as Array<{id:string;executionId:string;groupId:string;taskId:string}>;
   assert.deepEqual(cases.map(c=>c.executionId),['trace-m1','trace-m2']);
   assert.deepEqual(cases.map(c=>c.groupId),(saved.groups as Array<{id:string}>).map(g=>g.id));
   for(const c of cases)assert.equal(c.id,'comparison-'+createHash('sha256').update(JSON.stringify([saved.id,c.groupId,c.taskId])).digest('hex').slice(0,40));
 }
 assert.equal((await run(()=>rescanComparison(original.id,catalogOwner))).newPairsCount,0);
 assert.equal((await run(()=>rescanComparison(clone.id,catalogOwner))).newPairsCount,0);
 const {resolveExperimentTraceAgent} = await import('@/lib/engine/experiment/execution-targets');
 await fixture.run('alice', async()=>{
   const resolve = () => resolveExperimentTraceAgent(catalogOwner,agent);
   await prisma.reliabilityClient.update({where:{id:'b'},data:{lastSeenAt:new Date(),status:'online'}});
   assert.equal((await resolve()).agentName,'template');
   await prisma.reliabilityClient.update({where:{id:'a'},data:{lastSeenAt:new Date(0)}});
   await prisma.reliabilityClient.update({where:{id:'b'},data:{lastSeenAt:new Date(1000)}});
   assert.equal((await resolve()).agentName,'stale');
   await prisma.reliabilityClient.update({where:{id:'b'},data:{unboundAt:new Date()}});
   assert.equal((await resolve()).agentName,'template');
 });
 await fixture.run('alice',()=>prisma.reliabilityClient.update({where:{id:'a'},data:{unboundAt:new Date()}}));
 await assert.rejects(()=>run(create),{code:'JIUWEN_TRACE_AGENT_NAME_MISSING'});
 assert.equal(writes.length,2);
});
