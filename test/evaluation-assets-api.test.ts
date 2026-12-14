/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {startIsolatedControlCore} from './helpers/isolated-control-core';

const home=fs.mkdtempSync(path.join(os.tmpdir(),'versioned-assets-api-'));
fs.mkdirSync(path.join(home,'data'));
const database=path.join(home,'data/witty_insight.db');fs.closeSync(fs.openSync(database,'a'));
process.env.AGENT_INSIGHT_HOME=home;delete process.env.AGENT_INSIGHT_DATA_DIR;process.env.DATABASE_URL='file:'+database;delete process.env.DB_HOST;
execFileSync(process.execPath,[path.resolve('node_modules/prisma/build/index.js'),'db','push','--skip-generate'],{env:process.env,stdio:'pipe'});

let prisma:any, route:any;
const user='versions-api@example.test',key='wi_fixture_versions_api',datasetId='versions-api-dataset';
function request(body?:unknown,query='',apiKey=key){
 return new Request('http://localhost/api/evaluation-assets'+query,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-witty-api-key':apiKey},...(body?{body:JSON.stringify(body)}:{})});
}
test.before(async()=>{
 prisma=(await import('./helpers/historical-prisma')).prisma;
 route=await import('@/app/api/evaluation-assets/route');
 await prisma.user.create({data:{username:user,apiKey:key}});
 await prisma.agentEvalDataset.create({data:{id:datasetId,user,name:'Existing dataset',fieldsJson:'[]',casesJson:JSON.stringify([{id:'one',input:'initial',expectedOutput:'old',tags:[],trajectory:'',evaluationFocus:''}])}});
});
test.after(async()=>{await prisma?.$disconnect();fs.rmSync(home,{recursive:true,force:true});});

const jsonlHeader = { type: 'dataset', schemaVersion: 1, name: '退款客服多轮回归', description: '验证跨轮退款查询', tags: ['回归'] };
const jsonlCase = {
  type: 'case', id: 'refund-001',
  turns: [
    { input: '记住订单号 A1024。' },
    { input: '查询这笔订单。', expectedOutput: ' 处理中 ', expectation: {
      outputMatch: 'contains', requiredTools: [{ name: 'lookup_order', arguments: { order_id: 'A1024' } }], expectedSkill: 'refund-support',
    } },
  ],
};

async function importDatasetJsonl(text: string, apiKey?: string, operationKey?: string) {
  const { POST } = await import('@/app/api/agent-datasets/route');
  return POST(new Request('http://localhost/api/agent-datasets', {
    method: 'POST', body: text,
    headers: { 'Content-Type': 'application/x-ndjson', ...(apiKey && { 'x-witty-api-key': apiKey }), ...(operationKey && { 'Idempotency-Key': operationKey }) },
  }));
}

test('JSONL 一次创建整套多轮数据集、归属当前用户并发布含逐轮规则的 v1', async t => {
  const core = await startIsolatedControlCore([user]);
  t.after(() => core.dispose());
  const headers = core.request(user).headers;
  const text = '\uFEFF' + [jsonlHeader, jsonlCase, { ...jsonlCase, id: 'refund-002' }].map(row => JSON.stringify(row)).join('\r\n') + '\r\n';
  assert.equal((await importDatasetJsonl(text)).status, 401);
  const response = await importDatasetJsonl(text, core.tokens[user], 'refund-import');
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));

  const id = result.dataset.id;
  const replay = await importDatasetJsonl(text, core.tokens[user], 'refund-import');
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).dataset.id, id);
  const changed = await importDatasetJsonl(text.replace('refund-002', 'refund-003'), core.tokens[user], 'refund-import');
  assert.equal(changed.status, 409);
  const { GET } = await import('@/app/api/agent-datasets/[id]/route');
  const datasetResponse = await GET(new Request('http://localhost/api/agent-datasets/'+id+'?user='+encodeURIComponent(user), {headers}), {params: Promise.resolve({id})});
  const data = await datasetResponse.json();
  assert.equal(datasetResponse.status, 200, JSON.stringify(data));
  const dataset = data.dataset ?? data;
  assert.equal(dataset.user, user);
  assert.equal(dataset.name, jsonlHeader.name);
  assert.equal(dataset.description, jsonlHeader.description);
  assert.deepEqual(dataset.tags, jsonlHeader.tags);
  const versionResponse = await route.GET(new Request('http://localhost/api/evaluation-assets?kind=dataset&businessId='+dataset.id, {headers}));
  const asset = await versionResponse.json();
  assert.equal(versionResponse.status, 200, JSON.stringify(asset));
  assert.equal(asset.head.publishedVersion, 1);
  assert.equal(asset.draft, null);
  assert.deepEqual(asset.versions.map((version: { version: number }) => version.version), [1]);
  const { cases } = asset.selectedVersion.content;
  assert.deepEqual(cases.map((item: { id: string }) => item.id), ['refund-001', 'refund-002']);
  assert.equal(cases[0].input, jsonlCase.turns[0].input);
  assert.equal(cases[0].expectedOutput, jsonlCase.turns[1].expectedOutput);
  assert.equal(cases[0].turns[1].expectation.expectedSkill, 'refund-support');
  assert.deepEqual(cases[0].turns[1].expectation.requiredTools, jsonlCase.turns[1].expectation?.requiredTools);
});

test('JSONL 错误指向文件行与字段，前面合法的 Case 不会单独落库', async t => {
  const core = await startIsolatedControlCore([user]);
  t.after(() => core.dispose());
  const { GET } = await import('@/app/api/agent-datasets/route');
  const datasetIds = async () => {
    const url = 'http://localhost/api/agent-datasets?view=summary&user='+encodeURIComponent(user);
    const response = await GET(new Request(url, {headers: core.request(user).headers}));
    const datasets = await response.json();
    assert.equal(response.status, 200, JSON.stringify(datasets));
    return datasets.map((dataset: {id: string}) => dataset.id).sort();
  };
  const before = await datasetIds();
  const trial = [
    { tail: '{broken', field: 'JSON' },
    { tail: JSON.stringify(jsonlCase), field: 'id' },
    { tail: JSON.stringify({ ...jsonlCase, id: 'bad', turns: [{ input: '单轮' }] }), field: 'turns' },
    { tail: JSON.stringify({ ...jsonlCase, id: 'bad', turns: [{ input: '合法' }, { input: ' ' }] }), field: 'turns[2].input' },
  ];
  for (const { tail, field } of trial) {
    const response = await importDatasetJsonl([JSON.stringify(jsonlHeader), JSON.stringify(jsonlCase), '', tail].join('\n'), core.tokens[user]);
    const body = await response.json();
    assert.equal(response.status, 422, JSON.stringify(body));
    assert.equal(body.line, 4);
    assert.equal(body.field, field);
  }
  assert.deepEqual(await datasetIds(), before);
});

test('新版本API不信任user参数或未认证请求',async t=>{
 const core = await startIsolatedControlCore([user]);
 t.after(() => core.dispose());
 const response=await route.GET(new Request('http://localhost/api/evaluation-assets?user='+user+'&kind=dataset&businessId='+datasetId));
 assert.equal(response.status,401);
 const other=await route.GET(request(undefined,'?user=other&kind=dataset&businessId=not-owned',core.tokens[user]));
 assert.equal(other.status,404);
});

test('版本化实验只接受当前 Core 主体拥有的 Trace 和匹配会话', async t => {
 const previous = process.env.AGENT_INSIGHT_STORAGE_CORE_URL;
 process.env.AGENT_INSIGHT_STORAGE_CORE_URL = 'http://127.0.0.1:19000';
 t.after(() => {
  if (previous === undefined) delete process.env.AGENT_INSIGHT_STORAGE_CORE_URL;
  else process.env.AGENT_INSIGHT_STORAGE_CORE_URL = previous;
 });
 const { assertExperimentCaseTraceOwnership } = await import('@/lib/evaluation-assets/experiment-versions');
 const { withCoreExperiments } = await import('@/lib/storage-core/experiments');
 const workspace = 'version-workspace';
 const token = 'api_' + 'V'.repeat(43);
 const fetcher: typeof fetch = async input => {
  const url = new URL(String(input));
  if (url.pathname === '/v1/auth/me') return Response.json({
   username: user, principal_id: 'version-owner', workspace_id: workspace, workspaces: [{workspace_id: workspace}],
  });
  assert.equal(url.pathname, '/v1/compat/observe/evidence');
  assert.equal(url.searchParams.get('view'), 'execution');
  const foreign = (url.searchParams.get('executionId') ?? url.searchParams.get('taskId'))?.startsWith('foreign');
  return Response.json({value: {
   format: 'agent-insight.trace-execution', version: 1, captured_at: new Date().toISOString(), snapshot_hash: 'a'.repeat(64),
   manifest: {workspace_id: workspace, trace_id: 'trace', owner_principal_id: foreign ? 'foreign-owner' : 'version-owner'},
   execution: {id: foreign ? 'foreign-execution' : 'owned-execution', taskId: foreign ? 'foreign-session' : 'owned-session'},
  }});
 };
 const req = new Request('http://localhost/api/experiments', {headers: {authorization: 'Bearer ' + token}});
 const verify = (cases: Array<{executionId?: string; taskId?: string}>) =>
  withCoreExperiments(req, () => assertExperimentCaseTraceOwnership(user, cases), {fetcher});

 await verify([{ executionId: 'owned-execution', taskId: 'owned-session' }, { taskId: 'owned-session' }]);
 await assert.rejects(verify([{ executionId: 'owned-execution', taskId: 'other-session' }]), {status: 422});
 await assert.rejects(verify([{ executionId: 'foreign-execution' }]), {status: 404});
 await assert.rejects(verify([{ taskId: 'foreign-session' }]), {status: 404});
});

test('旧数据首版、单Case草稿发布与历史读取完整闭环',async()=>{
 let response=await route.GET(request(undefined,'?kind=dataset&businessId='+datasetId));
 assert.equal(response.status,200);
 const initial=await response.json();assert.equal(initial.versions.length,1);assert.equal(initial.selectedVersion.version,1);
 response=await route.POST(request({action:'draft-create',kind:'dataset',businessId:datasetId}));assert.equal(response.status,200);
 let {draft}=await response.json();
 response=await route.POST(request({action:'case-save',kind:'dataset',businessId:datasetId,caseId:'one',revision:draft.revision,case:{...draft.content.cases[0],expectedOutput:'new'}}));assert.equal(response.status,200);
 ({draft}=await response.json());
 assert.equal(JSON.parse((await prisma.agentEvalDataset.findUnique({where:{id:datasetId}})).casesJson)[0].expectedOutput,'old');
 response=await route.POST(request({action:'dataset-publish',kind:'dataset',businessId:datasetId,revision:draft.revision,note:'new expected'}));assert.equal(response.status,200);
 const published=await response.json();assert.equal(published.version.version,2);
 const current=await prisma.agentEvalDataset.findUnique({where:{id:datasetId}});assert.equal(JSON.parse(current.casesJson)[0].expectedOutput,'new');
 response=await route.GET(request(undefined,'?kind=dataset&businessId='+datasetId+'&versionId='+initial.selectedVersion.id));
 assert.equal((await response.json()).selectedVersion.content.cases[0].expectedOutput,'old');
});

test('Agent版本登记按平台隔离，相同声明重试不重复增版',async t=>{
 const core = await startIsolatedControlCore([user]);
 t.after(() => core.dispose());
 const publish = (body: Record<string, unknown>) => route.POST(request(body, '', core.tokens[user]));
 const body={action:'agent-publish',kind:'agent',platform:'opencode',agentName:'build',note:'external change',requestId:'fixture-change-one'};
 let response=await publish(body);assert.equal(response.status,200);
 const first=await response.json();response=await publish(body);assert.equal(response.status,200);
 assert.equal((await response.json()).version.id,first.version.id);
 response=await publish({...body,platform:'pi'});assert.equal(response.status,200);
 assert.notEqual((await response.json()).head.id,first.head.id);
});

test('逐轮业务规则通过原实验引擎持久化评分点和轮次证据',async()=>{
 const {normalizeConversationTurns}=await import('@/lib/evaluation-conversation');
 const {executeResultRow}=await import('@/lib/engine/experiment/run-experiment');
 const turns=normalizeConversationTurns({input:'记住',turns:[{input:'记住',expectation:{contains:'ACK'}},{input:'回复内容',expectation:{contains:'CODE'}}]});
 const trace='conversation-engine-trace';
 await prisma.session.create({data:{taskId:trace,user,interactions:JSON.stringify([{role:'user',content:'记住'},{role:'assistant',content:'ACK'},{role:'user',content:'回复内容'},{role:'assistant',content:'CODE'}]),endTime:new Date()}});
 await prisma.execution.create({data:{id:trace,taskId:trace,user,query:'记住',finalResult:'CODE'}});
 const exp=await prisma.experiment.create({data:{user,name:'Native rule engine',status:'running',evaluatorIdsJson:'["preset-conversation-rules"]',cases:{create:{input:'记住',actualOutput:'CODE',executionId:trace,taskId:trace,caseValuesJson:JSON.stringify({turns})}}},include:{cases:true}});
 const result=await prisma.experimentEvalResult.create({data:{experimentId:exp.id,caseId:exp.cases[0].id,evaluatorId:'preset-conversation-rules',status:'pending'}});
 assert.equal(await executeResultRow(user,result.id),'done');
 const saved=await prisma.experimentEvalResult.findUnique({where:{id:result.id}});
 assert.equal(saved.score,100);assert.equal(JSON.parse(saved.pointsJson).length,2);assert.match(saved.evidenceJson,/conversation-rules/);
});

test('草稿导入的工具目录字段与Case在同一新版本发布',async t=>{
 const core = await startIsolatedControlCore([user]);
 t.after(() => core.dispose());
 const key = core.tokens[user];
 const { POST } = await import('@/app/api/agent-datasets/route');
 const created = await POST(new Request('http://localhost/api/agent-datasets', {
  method: 'POST', headers: {'content-type': 'application/json', 'x-witty-api-key': key},
  body: JSON.stringify({user, name:'Catalog draft', cases:[]}),
 }));
 const dataset = await created.json();
 assert.equal(created.status, 200, JSON.stringify(dataset));
 const id = dataset.dataset.id;
 const mutate = (body: Record<string, unknown>) => route.POST(request({...body,businessId:id},'',key));
 let response=await mutate({action:'draft-create'});let {draft}=await response.json();
 assert.equal(response.status,200);
 response=await mutate({action:'case-save',caseId:'with-tools',revision:draft.revision,case:{id:'with-tools',input:'q',expectedOutput:'a',values:{input:'q',reference_output:'a',available_tools:[{name:'lookup'}]}}});
 assert.equal(response.status,200);({draft}=await response.json());
 assert(draft.content.fields.some((field:any)=>field.key==='available_tools'));
 response=await mutate({action:'dataset-publish',revision:draft.revision});assert.equal(response.status,200);
 const published=await response.json();assert(published.version.content.fields.some((field:any)=>field.key==='available_tools'));
 const { GET } = await import('@/app/api/agent-datasets/[id]/route');
 const source = await GET(new Request('http://localhost/api/agent-datasets/'+id+'?user='+encodeURIComponent(user), {headers:{'x-witty-api-key':key}}), {params:Promise.resolve({id})});
 assert.equal(source.status,200);
 const latest = await source.json();
 assert((latest.dataset ?? latest).fields.some((field:{key:string})=>field.key==='available_tools'));
});

test('简化逐轮规则经原实验引擎评分并冻结保存，无模型及业务字段依赖',async()=>{
 const {normalizeConversationTurns}=await import('@/lib/evaluation-conversation');
 const {executeResultRow}=await import('@/lib/engine/experiment/run-experiment');
 const turns=normalizeConversationTurns({input:'记住AB',turns:[
  {input:'记住AB',expectedOutput:'ACK',expectation:{outputMatch:'exact',expectedSkill:'memo',requiredTools:[{name:'lookup',arguments:{key:'AB'}}],forbiddenTools:['pay']}},
  {input:'返回',expectedOutput:'AB',expectation:{outputMatch:'contains',forbiddenTools:['pay']}},
 ]});
 const trace='simple-conversation-engine-trace';
 const messages=[{role:'user',content:'记住AB'},{role:'assistant',content:'',tool_calls:[{id:'s',function:{name:'load_skill',arguments:{skill_name:'memo'}}},{id:'t',function:{name:'lookup',arguments:{key:'AB',extra:true}}}]},{role:'tool',tool_call_id:'s',content:'loaded'},{role:'tool',tool_call_id:'t',content:'AB'},{role:'assistant',content:'ACK',tool_calls:[]},{role:'user',content:'返回'},{role:'assistant',content:'答案 AB',tool_calls:[]}];
 await prisma.session.create({data:{taskId:trace,user,interactions:JSON.stringify(messages),endTime:new Date()}});
 await prisma.execution.create({data:{id:trace,taskId:trace,user,query:'记住AB',finalResult:'答案 AB'}});
 const exp=await prisma.experiment.create({data:{user,name:'Simple round rules',status:'running',evaluatorIdsJson:'["preset-conversation-rules"]',cases:{create:{input:'记住AB',actualOutput:'答案 AB',executionId:trace,taskId:trace,caseValuesJson:JSON.stringify({turns})}}},include:{cases:true}});
 const result=await prisma.experimentEvalResult.create({data:{experimentId:exp.id,caseId:exp.cases[0].id,evaluatorId:'preset-conversation-rules',status:'pending'}});
 assert.equal(await executeResultRow(user,result.id),'done');
 const saved=await prisma.experimentEvalResult.findUnique({where:{id:result.id}});
 assert.equal(saved.score,100);assert.equal(saved.verdict,'pass');assert.equal(JSON.parse(saved.pointsJson).length,2);
 const evidence=JSON.parse(saved.evidenceJson);assert.equal(evidence.json.checks.length,7);
 assert(evidence.json.checks.some((check:any)=>check.name==='输出精确匹配'));
 assert(evidence.json.checks.some((check:any)=>check.name==='Skill使用'));
 assert.deepEqual(JSON.parse((await prisma.experimentCase.findUnique({where:{id:exp.cases[0].id}})).caseValuesJson).turns,turns);
});
