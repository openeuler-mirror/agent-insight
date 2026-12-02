/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { GET } from '@/app/api/evaluation-assets/experiments/route';
import { withCoreExperiments } from '@/lib/storage-core/experiments';
import { createIsolatedDatabase } from './helpers/isolated-database';
import { prisma } from './helpers/historical-prisma';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

const database = createIsolatedDatabase();
const user = 'analysis@example.test';
let core: Awaited<ReturnType<typeof startIsolatedControlCore>>;

test.before(async () => {
 core = await startIsolatedControlCore([user]);
 await prisma.experiment.createMany({data:[{user,name:'mine',configSnapshotJson:JSON.stringify({secret:'fixture-no-export',assetVersions:{schemaVersion:1}})},{user:'other@example.test',name:'private-other'},{user,name:'deleted',deletedAt:new Date()}]});
});
test.after(async () => {
 try { await core?.dispose(); }
 finally { await prisma.$disconnect(); database.dispose(); }
});

async function readAnalysis() {
 const request = new Request('http://localhost/api/evaluation-assets/experiments?user=other@example.test', {
  headers: { authorization: `Bearer ${core.tokens[user]}` },
 });
 return withCoreExperiments(request, () => GET(request), {
  fetcher: async (input, init) => {
   if (new URL(String(input)).pathname === '/v1/auth/me') return fetch(input, init);
   assert.equal(new URL(String(input)).pathname, '/v1/compat/experiments');
   assert.equal(JSON.parse(String(init?.body)).action, 'read_view');
   const experiments = await prisma.experiment.findMany({
    where: { user, deletedAt: null },
    include: { cases: { include: {
     traceAttempts: { select: { id: true, attemptNo: true, traceId: true, workerId: true, platform: true, agent: true, model: true, timeoutSeconds: true, status: true } },
     results: { select: { id: true, evaluatorId: true, status: true, score: true, humanScore: true } },
    } } },
   });
   const executions = await prisma.execution.findMany({ where: { user } });
   const byId = new Map(executions.map(row => [row.id, row]));
   const snapshots = experiments.map(experiment => ({
    coverage: 'complete',
    experiment,
    executions: experiment.cases.flatMap(row => {
     const execution = row.executionId && byId.get(row.executionId);
     return execution ? [execution] : [];
    }),
   }));
   return Response.json({ value: { coverage: 'complete', snapshots } });
  },
 });
}

test('版本分析API只读取当前认证账号，不信任query user，也不输出冻结定义',async()=>{
 assert.equal((await GET(new Request('http://localhost/api/evaluation-assets/experiments?user='+user))).status,401);
 const response=await readAnalysis();assert.equal(response.status,200);const result=await response.json();
 assert.deepEqual(result.runs.map((r:any)=>r.name),['mine']);assert.equal(result.meta.truncated,false);
 assert.ok(!JSON.stringify(result).includes('fixture-no-export'));
});
test('持久化实验评分和冻结版本可经过真实API生成可比趋势，保留运行链接',async()=>{
 const asset=(id:string,v=1)=>({businessId:id,versionId:id+v,version:v,contentHash:id+v,definition:{name:id}});
 for(const version of [1,2]){
  const id='scored-analysis-'+version;
  await prisma.execution.create({data:{id:id+'-trace',user,model:'fixture-model',framework:'opencode',clientId:'fixture-client'}});
  await prisma.experiment.create({data:{id,user,name:'scored-'+version,status:'done',agentName:'build',evaluatorIdsJson:'["quality"]',configSnapshotJson:JSON.stringify({traceSource:'generate',executionTarget:{platform:'opencode',workerId:'fixture-client',model:'fixture-model',timeoutSeconds:60},assetVersions:{schemaVersion:1,agent:asset('agent',version),dataset:{...asset('dataset'),definition:{name:'dataset',cases:[{id:'one'}]}},evaluators:{quality:asset('quality')}}}),cases:{create:{input:'same input',referenceOutput:'same output',executionId:id+'-trace',caseValuesJson:JSON.stringify({__agentInsightDatasetCase:{datasetId:'dataset',caseId:'one'}}),traceAttempts:{create:{experimentId:id,attemptNo:1,workerId:'fixture-client',platform:'opencode',agent:'build',model:'fixture-model',timeoutSeconds:60,traceId:id+'-trace',status:'ready'}},results:{create:{experimentId:id,evaluatorId:'quality',status:'done',score:version*30}}}}}});
 }
 const response=await readAnalysis();assert.equal(response.status,200);const result=await response.json();
 const group=result.groups.find((g:any)=>g.variable==='agent'&&g.versionCount===2);
 assert.equal(group.runIds.length,2);assert.deepEqual(result.runs.filter((r:any)=>r.id.startsWith('scored-analysis')).map((r:any)=>r.score).sort(),[30,60]);
 assert.ok(!JSON.stringify(result).includes('same input'));
});
test('真实API隔离重试后的实际模型与客户端，混合Case不可比且不读取其他账号Execution',async()=>{
 const asset=(id:string,v=1)=>({businessId:id,versionId:id+v,version:v,contentHash:id+v,definition:{name:id}});
 const create=async(id:string,version:number,profiles:Array<{model:string;worker:string;owner?:string}>)=>{
  const cases=[];
  for(const [index,profile] of profiles.entries()){
   const trace=id+'-trace-'+index;
   await prisma.execution.create({data:{id:trace,user:profile.owner||user,model:profile.model,framework:'opencode',clientId:profile.worker}});
   cases.push({input:'same input',referenceOutput:'same output',executionId:trace,caseValuesJson:JSON.stringify({__agentInsightDatasetCase:{datasetId:'actual-dataset',caseId:'case-'+index}}),traceAttempts:{create:[{experimentId:id,attemptNo:1,workerId:'old-client',platform:'opencode',agent:'build',model:'fixture-model',timeoutSeconds:60,traceId:'old-trace-'+id+index,status:'ready'},{experimentId:id,attemptNo:2,workerId:profile.worker,platform:'opencode',agent:'build',model:profile.model,timeoutSeconds:60,traceId:trace,status:'ready'}]},results:{create:{experimentId:id,evaluatorId:'quality',status:'done',score:70}}});
  }
  await prisma.experiment.create({data:{id,user,name:id,status:'done',agentName:'build',evaluatorIdsJson:'["quality"]',configSnapshotJson:JSON.stringify({traceSource:'generate',executionTarget:{platform:'opencode',workerId:'fixture-client',model:'fixture-model',timeoutSeconds:60},assetVersions:{schemaVersion:1,agent:asset('actual-agent',version),dataset:{...asset('actual-dataset'),definition:{name:'actual-dataset',cases:profiles.map((_,i)=>({id:'case-'+i}))}},evaluators:{quality:asset('quality')}}}),cases:{create:cases}}});
 };
 await create('actual-first',1,[{model:'fixture-model',worker:'fixture-client'}]);
 await create('actual-model',2,[{model:'changed-model',worker:'fixture-client'}]);
 await create('actual-worker',3,[{model:'fixture-model',worker:'changed-client'}]);
 await create('actual-mixed',4,[{model:'fixture-model',worker:'fixture-client'},{model:'changed-model',worker:'changed-client'}]);
 await create('actual-foreign',5,[{model:'private-other-owner-model',worker:'private-other-owner-client',owner:'other@example.test'}]);
 const response=await readAnalysis();assert.equal(response.status,200);const result=await response.json();
 const groups=result.groups.filter((g:any)=>g.variable==='agent'&&g.runIds.some((id:string)=>id.startsWith('actual-')));
 assert.equal(groups.length,3);assert.ok(groups.every((g:any)=>g.runIds.length===1));
 assert.match(result.runs.find((r:any)=>r.id==='actual-mixed').reason,/实际.*不一致/);
 assert.equal(result.runs.find((r:any)=>r.id==='actual-foreign').comparable,false);
 assert.ok(!JSON.stringify(result).includes('private-other-owner-model'));assert.ok(!JSON.stringify(result).includes('private-other-owner-client'));
 assert.ok(groups.some((g:any)=>g.conditions.some((c:any)=>c.label==='实际执行条件'&&c.value.includes('changed-client'))));
});
test('限定 1000 条记录并明确截断，旧数据库环境变量不改变 Core 读路径',async()=>{
 await prisma.experiment.createMany({data:Array.from({length:1001},(_,i)=>({user,name:'run-'+i}))});
 const response=await readAnalysis();assert.equal(response.status,200);const result=await response.json();
 assert.equal(result.runs.length,1000);assert.equal(result.meta.truncated,true);assert.equal(result.meta.limit,1000);
 const previous = process.env.DB_HOST;
 process.env.DB_HOST = 'fixture';
 try { assert.equal((await readAnalysis()).status, 200); }
 finally { if (previous === undefined) delete process.env.DB_HOST; else process.env.DB_HOST = previous; }
});
