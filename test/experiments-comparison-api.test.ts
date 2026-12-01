/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// 对比实验 API 冒烟：POST 创建（type=llm + groups）→ POST 运行（type 分流）→ POST rescan。
// 覆盖：AC-002 分组落库 / AC-008 空组校验 / AC-017 增量补评 / type 缺省走单组（AC-019）。
// 使用临时隔离数据库，避免依赖仓库 data 目录是否已初始化。
import assert from 'node:assert/strict';
import test from 'node:test';

import { createIsolatedDatabase } from './helpers/isolated-database';

const database = createIsolatedDatabase();

import { prisma } from '@/lib/storage/prisma';
import { setJudgeLlmCallerForTest } from '@/lib/engine/experiment/judge-llm';
import { writeUserCustomEvaluators } from '@/server/user_evaluators_storage';
import { POST as createExperiment } from '@/app/api/experiments/route';
import { GET as getExperiment } from '@/app/api/experiments/[id]/route';
import { POST as runExperiment } from '@/app/api/experiments/[id]/run/route';
import { POST as rescanExperiment } from '@/app/api/experiments/[id]/rescan/route';
import { GET as getTraces } from '@/app/api/experiments/traces/route';
import { ensureTestApiUsers, testRequest } from './helpers/api-auth';

const TEST_USER = `cmp-api-${Date.now()}`;
const CUSTOM_LLM_ID = 'custom-cmp-api-judge';

test.before(async () => {
  await ensureTestApiUsers(TEST_USER);
  await writeUserCustomEvaluators(TEST_USER, [{
    id: CUSTOM_LLM_ID, name: 'cmp-api-judge', description: '', evaluatorType: 'LLM',
    source: 'custom', targetTypes: [], objectives: [], scenarios: [], runMode: '', scoreRange: '',
    popularity: 0, mappedMetrics: [], status: 'ready', category: 'res',
    llmConfig: { model: 'test', systemPrompt: '评估 {{output}}', userPrompt: '' },
  }]);
});

test.after(async () => {
  await prisma.experiment.deleteMany({ where: { user: TEST_USER } }).catch(() => {});
  await prisma.customEvaluatorList.deleteMany({ where: { user: TEST_USER } }).catch(() => {});
  setJudgeLlmCallerForTest(null);
  await prisma.$disconnect();
  database.dispose();
});

function postReq(url: string, body: unknown): Request {
  const user = String((body as { user?: unknown } | null)?.user || TEST_USER);
  return testRequest(url, user, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('AC-002: POST /api/experiments type=llm + groups → 创建实验+分组记录落库', async (t) => {
  const agent = `cmp-api-create-${Date.now()}`;
  // 为两组各建一条 trace（autoPairGroups 会查候选）
  const execIds: string[] = [];
  for (const [, model] of [['A', 'glm'], ['B', 'qwen']] as const) {
    const e = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model, query: 'q1', skill: 's', skillVersion: 1 } });
    execIds.push(e.id);
  }
  const res = await createExperiment(postReq('http://localhost/api/experiments', {
    user: TEST_USER, name: '对比实验冒烟', agentName: agent,
    type: 'llm', variableDimension: 'llm',
    groups: [{ key: 'A', value: 'glm' }, { key: 'B', value: 'qwen' }],
    evaluatorIds: [CUSTOM_LLM_ID],
    evaluatorExecutionConfig: { mode: 'uniform', uniform: { attemptTimeoutSeconds: 900, maxRetries: 0 }, overrides: {} },
  }));
  assert.equal(res.status, 200);
  const { id } = await res.json();
  const stored = await prisma.experiment.findUniqueOrThrow({ where: { id } });
  assert.deepEqual(JSON.parse(stored.evaluatorConfigsJson).execution.resolved[CUSTOM_LLM_ID], {
    attemptTimeoutSeconds: 900, maxRetries: 0, source: 'uniform',
  });
  t.after(async () => {
    await prisma.experiment.delete({ where: { id } }).catch(() => {});
    await prisma.execution.deleteMany({ where: { id: { in: execIds } } });
  });

  // 验证落库
  const exp = await prisma.experiment.findUnique({ where: { id }, include: { groups: true, cases: true } });
  assert.ok(exp);
  assert.equal(exp.type, 'llm');
  assert.equal(exp.groups.length, 2);
  // autoPairGroups 已为可比配对创建 case（1 query × 2 sides = 2 cases）
  assert.equal(exp.cases.length, 2);
});

test('企业 Agent 的对比实验在创建、复用、详情和重扫时使用相同的 Trace 范围', async () => {
  const agent = `jiuwen-ee-${'e'.repeat(32)}`;
  const name = 'comparison-template';
  const payload = {
    name: '企业 Agent 对比', agentName: agent, type: 'llm',
    groups: [{ key: 'A', value: 'glm' }, { key: 'B', value: 'qwen' }], evaluatorIds: [CUSTOM_LLM_ID],
  };
  const url = 'http://localhost/api/experiments';
  const create = (body: unknown) => createExperiment(postReq(url, body));
  const catalog = (traceAgentName: string) => JSON.stringify({ platforms: [{
    id: 'jiuwenswarm', agents: [agent], agentCatalog: [{ id: agent, traceAgentName }],
  }] });
  const count = () => prisma.experiment.count({ where: { user: TEST_USER, agentName: agent } });
  const missing = await create(payload);
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).code, 'JIUWEN_TRACE_AGENT_NAME_MISSING');
  assert.equal(await count(), 0);

  await prisma.reliabilityClient.create({ data: {
    user: TEST_USER, clientId: 'cmp-enterprise', name: 'offline client', lastSeenAt: new Date(0), capabilitiesJson: catalog(name),
  } });
  const other = TEST_USER + '-other';
  await ensureTestApiUsers(other);
  for (const model of ['glm', 'qwen']) {
    const base = { user: TEST_USER, agentName: name, model, framework: 'jiuwenswarm' };
    await prisma.execution.createMany({ data: [
      { ...base, query: 'paired', finalResult: model + '-answer' }, { ...base, query: 'other framework', framework: 'opencode' },
      { ...base, query: 'child', isSubagent: true }, { ...base, query: 'other user', user: other },
    ] });
  }
  const created = await create(payload);
  assert.equal(created.status, 200);
  const { id } = await created.json();
  const params = { params: Promise.resolve({ id }) };
  const detail = () => getExperiment(testRequest(`${url}/${id}`, TEST_USER), params);
  const rescan = (user = TEST_USER) => rescanExperiment(testRequest(`${url}/${id}/rescan`, user, { method: 'POST' }), params);
  const clone = () => create({ createMode: 'same-config', sourceExperimentId: id });
  const boundCases = await prisma.experimentCase.findMany({ where: { experimentId: id }, select: { id: true } });
  await prisma.experimentEvalResult.createMany({ data: boundCases.map((item: { id: string }) => ({
    experimentId: id, caseId: item.id, evaluatorId: CUSTOM_LLM_ID, status: 'done', score: 86,
  })) });
  const result = await (await detail()).json();
  assert.equal(result.agentName, agent);
  assert.equal(result.caseTotal, 2);
  assert.deepEqual(result.pairing.items.map((pair: { taskInput: string }) => pair.taskInput), ['paired']);
  assert.equal((await rescan()).status, 200);
  assert.equal((await clone()).status, 201);
  assert.equal(await count(), 2);

  await prisma.reliabilityClient.create({ data: {
    user: TEST_USER, clientId: 'cmp-conflict', name: 'conflicting client', lastSeenAt: new Date(0), capabilitiesJson: catalog('another-name'),
  } });
  await prisma.reliabilityClient.update({ where: { clientId: 'cmp-enterprise' }, data: { lastSeenAt: new Date() } });
  assert.equal((await create(payload)).status, 200);
  assert.equal((await rescan()).status, 200);
  assert.equal((await clone()).status, 201);
  assert.equal(await count(), 4);
  assert.equal((await rescan(other)).status, 404);
  async function checkSavedDetail(warning?: RegExp) {
    const response = await detail();
    assert.equal(response.status, 200);
    const saved = await response.json();
    assert.deepEqual(saved.pairing.items, result.pairing.items);
    assert.equal(saved.pairing.items[0].a.actualOutput, 'glm-answer');
    assert.equal(saved.pairing.items[0].b.actualOutput, 'qwen-answer');
    assert.equal(saved.pairing.items[0].a.scores.overall, 86);
    if (warning) assert.match(saved.pairing.mappingWarning, warning);
    else assert.equal(saved.pairing.mappingWarning, undefined);
  }
  await checkSavedDetail();
  await prisma.reliabilityClient.updateMany({ where: { user: TEST_USER }, data: { unboundAt: new Date() } });
  await checkSavedDetail(/缺少/);
  await prisma.reliabilityClient.update({ where: { clientId: 'cmp-conflict' }, data: { unboundAt: null } });
  await checkSavedDetail();
});

test('AC-008: POST /api/experiments 某组无候选 trace → 400 + 指明哪组', async (t) => {
  const agent = `cmp-api-empty-${Date.now()}`;
  // 只建 A 组 trace，B 组无
  const e = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model: 'glm', query: 'q1' } });
  const res = await createExperiment(postReq('http://localhost/api/experiments', {
    user: TEST_USER, name: '空组实验', agentName: agent,
    type: 'llm', variableDimension: 'llm',
    groups: [{ key: 'A', value: 'glm' }, { key: 'B', value: 'qwen' }],
    evaluatorIds: [CUSTOM_LLM_ID],
  }));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /B.*无.*trace|无.*匹配.*trace/i);
  t.after(async () => { await prisma.execution.delete({ where: { id: e.id } }).catch(() => {}); });
});

test('AC-019: POST /api/experiments 不带 type → 走单组路径（type=single）', async (t) => {
  const res = await createExperiment(postReq('http://localhost/api/experiments', {
    user: TEST_USER, name: '单组回归', agentName: 'single-agent',
    cases: [{ executionId: 'exec-1', taskId: 'task-1', input: 'q1', actualOutput: 'a1' }],
    evaluatorIds: ['preset-agent-trace-quality'],
  }));
  assert.equal(res.status, 200);
  const { id } = await res.json();
  t.after(async () => { await prisma.experiment.delete({ where: { id } }).catch(() => {}); });

  const exp = await prisma.experiment.findUnique({ where: { id } });
  assert.equal(exp!.type, 'single');
});

test('POST /api/experiments A/B 取值相同 → 400', async () => {
  const res = await createExperiment(postReq('http://localhost/api/experiments', {
    user: TEST_USER, name: '同值', agentName: 'same-agent',
    type: 'llm', variableDimension: 'llm',
    groups: [{ key: 'A', value: 'glm' }, { key: 'B', value: 'glm' }],
    evaluatorIds: [CUSTOM_LLM_ID],
  }));
  assert.equal(res.status, 400);
});

test('POST /api/experiments/[id]/run type=llm → 分流 startComparisonRun', async (t) => {
  setJudgeLlmCallerForTest(async () => JSON.stringify({ score: 80, points: [], evidence: { md: 'ok' } }));
  const agent = `cmp-api-run-${Date.now()}`;
  const execIds: string[] = [];
  for (const [, model] of [['A', 'glm'], ['B', 'qwen']] as const) {
    const e = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model, query: 'q1', skill: 's', skillVersion: 1 } });
    execIds.push(e.id);
  }
  const createRes = await createExperiment(postReq('http://localhost/api/experiments', {
    user: TEST_USER, name: '运行分流', agentName: agent,
    type: 'llm', variableDimension: 'llm',
    groups: [{ key: 'A', value: 'glm' }, { key: 'B', value: 'qwen' }],
    evaluatorIds: [CUSTOM_LLM_ID],
  }));
  const { id } = await createRes.json();
  t.after(async () => {
    await prisma.experiment.delete({ where: { id } }).catch(() => {});
    await prisma.execution.deleteMany({ where: { id: { in: execIds } } });
  });

  const runRes = await runExperiment(
    testRequest(`http://localhost/api/experiments/${id}/run?user=${TEST_USER}`, TEST_USER, { method: 'POST' }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(runRes.status, 200);
  const runBody = await runRes.json();
  assert.equal(runBody.status, 'running');
  // 等待后台完成（轮询 experiment.status）
  for (let i = 0; i < 30; i++) {
    const exp = await prisma.experiment.findUnique({ where: { id }, select: { status: true } });
    if (exp!.status === 'done' || exp!.status === 'failed') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const finalExp = await prisma.experiment.findUnique({ where: { id }, select: { status: true } });
  assert.equal(finalExp!.status, 'done');
});

test('AC-017: POST /api/experiments/[id]/rescan 增量补评', async (t) => {
  setJudgeLlmCallerForTest(async () => JSON.stringify({ score: 80, points: [], evidence: { md: 'ok' } }));
  const agent = `cmp-api-rescan-${Date.now()}`;
  // 初始只有 A 组 trace
  const e1 = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model: 'glm', query: 'q1', skill: 's', skillVersion: 1 } });
  // create 会因 B 组无 trace 而抛 400 —— 改为先 create（用单组绕过），再手动改 type？
  // 实际流程：先建对比实验（需要两组 trace），所以这里先建两组
  const e2 = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model: 'qwen', query: 'q1', skill: 's', skillVersion: 1 } });
  const createRes = await createExperiment(postReq('http://localhost/api/experiments', {
    user: TEST_USER, name: '重扫测试', agentName: agent,
    type: 'llm', variableDimension: 'llm',
    groups: [{ key: 'A', value: 'glm' }, { key: 'B', value: 'qwen' }],
    evaluatorIds: [CUSTOM_LLM_ID],
  }));
  const { id } = await createRes.json();
  t.after(async () => {
    await prisma.experiment.delete({ where: { id } }).catch(() => {});
    await prisma.execution.deleteMany({ where: { id: { in: [e1.id, e2.id] } } });
  });

  // 补一条新 query 的 trace（两组都补）→ rescan 应发现新可比配对
  const e3 = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model: 'glm', query: 'q2', skill: 's', skillVersion: 1 } });
  const e4 = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model: 'qwen', query: 'q2', skill: 's', skillVersion: 1 } });
  t.after(async () => { await prisma.execution.deleteMany({ where: { id: { in: [e3.id, e4.id] } } }); });

  const rescanRes = await rescanExperiment(
    postReq(`http://localhost/api/experiments/${id}/rescan`, { user: TEST_USER }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(rescanRes.status, 200);
  const body = await rescanRes.json();
  assert.ok(body.newPairsCount >= 1, `expected >=1 new pair, got ${body.newPairsCount}`);
});

test('POST /api/experiments/[id]/rescan 运行中 → 409', async (t) => {
  setJudgeLlmCallerForTest(async () => JSON.stringify({ score: 80, points: [], evidence: { md: 'ok' } }));
  const agent = `cmp-api-rescan409-${Date.now()}`;
  const execIds: string[] = [];
  for (const [, model] of [['A', 'glm'], ['B', 'qwen']] as const) {
    const e = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model, query: 'q1', skill: 's', skillVersion: 1 } });
    execIds.push(e.id);
  }
  const createRes = await createExperiment(postReq('http://localhost/api/experiments', {
    user: TEST_USER, name: '重扫409', agentName: agent,
    type: 'llm', variableDimension: 'llm',
    groups: [{ key: 'A', value: 'glm' }, { key: 'B', value: 'qwen' }],
    evaluatorIds: [CUSTOM_LLM_ID],
  }));
  const { id } = await createRes.json();
  t.after(async () => {
    await prisma.experiment.delete({ where: { id } }).catch(() => {});
    await prisma.execution.deleteMany({ where: { id: { in: execIds } } });
  });

  // 先启动运行（不 await completion）
  await runExperiment(
    testRequest(`http://localhost/api/experiments/${id}/run?user=${TEST_USER}`, TEST_USER, { method: 'POST' }),
    { params: Promise.resolve({ id }) },
  );
  // 立即 rescan → 409
  const rescanRes = await rescanExperiment(
    postReq(`http://localhost/api/experiments/${id}/rescan`, { user: TEST_USER }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(rescanRes.status, 409);
  // 等运行完成
  for (let i = 0; i < 30; i++) {
    const exp = await prisma.experiment.findUnique({ where: { id }, select: { status: true } });
    if (exp!.status === 'done' || exp!.status === 'failed') break;
    await new Promise((r) => setTimeout(r, 100));
  }
});

// ─── T006: GET /experiments/[id] extend + GET /traces model filter ───────────

test('AC-003: GET /api/experiments/[id] type=llm → 响应含 groups + pairing', async (t) => {
  const agent = `cmp-api-detail-${Date.now()}`;
  const execIds: string[] = [];
  for (const [, model] of [['A', 'glm'], ['B', 'qwen']] as const) {
    const e = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model, query: 'q1', skill: 's', skillVersion: 1 } });
    execIds.push(e.id);
  }
  const createRes = await createExperiment(postReq('http://localhost/api/experiments', {
    user: TEST_USER, name: '详情扩展', agentName: agent,
    type: 'llm', variableDimension: 'llm',
    groups: [{ key: 'A', value: 'glm' }, { key: 'B', value: 'qwen' }],
    evaluatorIds: [CUSTOM_LLM_ID],
  }));
  const { id } = await createRes.json();
  t.after(async () => {
    await prisma.experiment.delete({ where: { id } }).catch(() => {});
    await prisma.execution.deleteMany({ where: { id: { in: execIds } } });
  });

  const detailRes = await getExperiment(
    testRequest(`http://localhost/api/experiments/${id}?user=${TEST_USER}`, TEST_USER),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  assert.equal(detail.type, 'llm');
  assert.ok(Array.isArray(detail.groups));
  assert.equal(detail.groups.length, 2);
  assert.ok(Array.isArray(detail.pairing?.items));
  assert.ok(typeof detail.pairing?.comparableRate === 'number');
});

test('GET /api/experiments/[id] type=single → 响应不含 groups/pairing（AC-019）', async (t) => {
  const createRes = await createExperiment(postReq('http://localhost/api/experiments', {
    user: TEST_USER, name: '单组详情', agentName: 'single-detail-agent',
    cases: [{ executionId: 'exec-s1', taskId: 'task-s1', input: 'q1', actualOutput: 'a1' }],
    evaluatorIds: ['preset-agent-trace-quality'],
  }));
  const { id } = await createRes.json();
  t.after(async () => { await prisma.experiment.delete({ where: { id } }).catch(() => {}); });

  const detailRes = await getExperiment(
    testRequest(`http://localhost/api/experiments/${id}?user=${TEST_USER}`, TEST_USER),
    { params: Promise.resolve({ id }) },
  );
  const detail = await detailRes.json();
  assert.equal(detail.type, 'single');
  assert.equal(detail.groups, undefined);
  assert.equal(detail.pairing, undefined);
});

test('GET /api/experiments/traces 加 model 过滤 + 返回 model/skill/skillVersion', async (t) => {
  const agent = `cmp-api-traces-${Date.now()}`;
  const e1 = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model: 'glm-4.7', query: 'q1', skill: 's1', skillVersion: 1 } });
  const e2 = await prisma.execution.create({ data: { user: TEST_USER, agentName: agent, model: 'qwen3-max', query: 'q2', skill: 's2', skillVersion: 2 } });
  t.after(async () => { await prisma.execution.deleteMany({ where: { id: { in: [e1.id, e2.id] } } }); });

  // 不带 model 过滤：返回全部 + model/skill/skillVersion 字段
  const allRes = await getTraces(
    testRequest(`http://localhost/api/experiments/traces?agent=${agent}&user=${TEST_USER}`, TEST_USER),
  );
  const allBody = await allRes.json();
  assert.ok(allBody.items.length >= 2);
  const first = allBody.items[0];
  assert.ok(typeof first.model === 'string' || first.model === null);
  assert.ok('skillName' in first || 'skill' in first);
  assert.ok('skillVersion' in first);

  // 带 model 过滤：只返回匹配的
  const filteredRes = await getTraces(
    testRequest(`http://localhost/api/experiments/traces?agent=${agent}&model=glm-4.7&user=${TEST_USER}`, TEST_USER),
  );
  const filteredBody = await filteredRes.json();
  assert.ok(filteredBody.items.length >= 1);
  assert.equal(filteredBody.items.every((i: { model?: string }) => i.model === 'glm-4.7'), true);
});


test('LLM对比候选按账号隔离，同名Agent的其他用户Trace不参与配对',async(t)=>{
  const agent=`cmp-api-owner-${Date.now()}`;
  const foreign=await Promise.all(['glm','qwen'].map(model=>prisma.execution.create({data:{user:TEST_USER+'-foreign',agentName:agent,model,query:'q1'}})));
  t.after(async()=>{await prisma.execution.deleteMany({where:{id:{in:foreign.map(item=>item.id)}}});});
  const response=await createExperiment(postReq('http://localhost/api/experiments',{
    user:TEST_USER,name:'隔离对比',agentName:agent,type:'llm',variableDimension:'llm',
    groups:[{key:'A',value:'glm'},{key:'B',value:'qwen'}],evaluatorIds:[CUSTOM_LLM_ID],
  }));
  assert.equal(response.status,400);assert.match((await response.json()).error,/无.*trace/);
});
