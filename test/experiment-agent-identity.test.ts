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

import assert from 'node:assert/strict';
import test from 'node:test';

import { createIsolatedDatabase } from './helpers/isolated-database';

const database = createIsolatedDatabase();

import { GET as listExperimentAgents } from '@/app/api/experiments/agents/route';
import { GET as listExperimentTraces } from '@/app/api/experiments/traces/route';
import { canonicalExperimentAgentName } from '@/lib/engine/experiment/agent-identity';
import { aggregateJiuwenOtlpFromSpans } from '@/lib/ingest/otel/jiuwen/aggregate';
import { prisma } from '@/lib/storage/prisma';
import { ensureTestApiUsers, testRequest } from './helpers/api-auth';

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const TEST_USER = `experiment-xiaoo-${RUN_ID}`;
const CLIENT_ID = `xiaoo-client-${RUN_ID}`;

test.after(async () => { await prisma.$disconnect(); database.dispose(); });

test('xiaoo display identity keeps the native CLI agent id on executable targets', async (t) => {
  await ensureTestApiUsers(TEST_USER);
  assert.equal(canonicalExperimentAgentName('xiaoo', 'defaultagent'), 'xiaoo');
  assert.equal(canonicalExperimentAgentName('opencode', 'build'), 'build');

  const execution = await prisma.execution.create({
    data: {
      taskId: `xiaoo-task-${RUN_ID}`,
      framework: 'xiaoo',
      agentName: 'xiaoo',
      user: TEST_USER,
    },
  });
  await prisma.reliabilityClient.create({
    data: {
      clientId: CLIENT_ID,
      user: TEST_USER,
      name: 'xiaoo test host',
      hostname: 'xiaoo-host',
      status: 'online',
      serviceHealth: 'healthy',
      lastSeenAt: new Date(),
      capabilitiesJson: JSON.stringify({
        actions: ['RUN_EXPERIMENT_CASE'],
        platforms: [{
          id: 'xiaoo',
          agents: ['defaultagent'],
          models: ['provider/model'],
          actions: ['RUN_EXPERIMENT_CASE'],
          runExperimentCase: { version: 2, returnsTraceId: true },
        }],
      }),
    },
  });

  t.after(async () => {
    await prisma.reliabilityClient.deleteMany({ where: { clientId: CLIENT_ID } });
    await prisma.execution.deleteMany({ where: { id: execution.id } });
  });

  const response = await listExperimentAgents(
    testRequest(`http://localhost/api/experiments/agents?user=${encodeURIComponent(TEST_USER)}`, TEST_USER),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.agents.some((agent: { name: string }) => agent.name === 'defaultagent'), false);
  const xiaoo = body.agents.find((agent: { name: string }) => agent.name === 'xiaoo');
  assert.ok(xiaoo);
  assert.equal(xiaoo.traces, 1);
  assert.deepEqual(xiaoo.frameworks, ['xiaoo']);
  assert.equal(xiaoo.executable, true);
  assert.equal(xiaoo.targets.length, 1);
  assert.equal(xiaoo.targets[0].platform, 'xiaoo');
  assert.equal(xiaoo.targets[0].agent, 'defaultagent');
  assert.equal(xiaoo.targets[0].supportsGenericTrace, true);
});

function enterpriseCapabilities(agents: Array<{ id: string; traceAgentName?: string }>, ready = true) {
  return JSON.stringify({ actions: ['RUN_EXPERIMENT_CASE'], platforms: [{
    id: 'jiuwenswarm', agents: agents.map(a => a.id), actions: ['RUN_EXPERIMENT_CASE'],
    runExperimentCase: { version: 2, returnsTraceId: true, ready },
    agentCatalog: agents.map(a => ({ ...a, label: '显示标签不参与匹配 · instance · group', models: ['model-a'], ready })),
  }] });
}

test('enterprise Trace queries map gen_ai.agent.name while preserving execution identities and all filters', async () => {
  const user = `enterprise-traces-${RUN_ID}`;
  const other = `${user}-other`;
  await ensureTestApiUsers(user, other);
  const a = `jiuwen-ee-${'a'.repeat(32)}`;
  const b = `jiuwen-ee-${'b'.repeat(32)}`;
  const name = '授权 · 中文 Agent';
  const record = aggregateJiuwenOtlpFromSpans([{ name: 'llm.call', traceId: 'fixture', spanId: 'llm',
    attrs: { 'gen_ai.agent.name': name, 'gen_ai.completion.0.content': 'answer' }, startNs: 1e9, endNs: 2e9 }], { user });
  assert.equal(record!.agentName, name);
  for (const [suffix, owner, unboundAt, traceName] of [
    ['one', user, null, name], ['two', user, null, name], ['other', other, null, 'wrong-name'],
    ['unbound', user, new Date(), 'wrong-name'],
  ] as const) {
    await prisma.reliabilityClient.create({ data: { clientId: `${user}-${suffix}`, user: owner, unboundAt,
      name: 'fixture', status: 'online', serviceHealth: 'healthy', lastSeenAt: new Date(),
      capabilitiesJson: enterpriseCapabilities([{ id: a, traceAgentName: traceName }, { id: b, traceAgentName: traceName }]) } });
  }
  const systemAgent = await prisma.registeredAgent.create({ data: {
    platform: 'jiuwenswarm', name: `internal-${RUN_ID}`, agentOwnership: 'system',
  } });
  const definitions = [
    { id: 'one', timestamp: new Date('2026-11-02T01:00:00Z') },
    { id: 'two', timestamp: new Date('2026-11-02T02:00:00Z') },
    { id: 'old', timestamp: new Date('2025-01-01') },
    { id: 'framework', framework: 'opencode' }, { id: 'other-user', user: other },
    { id: 'child', isSubagent: true }, { id: 'other-agent', agentName: 'other-name' },
    { id: 'system', agentId: systemAgent.id },
  ];
  for (const definition of definitions) {
    await prisma.execution.create({ data: { user, framework: 'jiuwenswarm', agentName: record!.agentName,
      query: 'needle input', model: 'model-a', timestamp: new Date('2026-11-02T03:00:00Z'),
      ...definition, id: `${user}-${definition.id}`, taskId: `${user}-${definition.id}` } });
  }
  const candidates = await (await listExperimentAgents(testRequest(`http://localhost/api/experiments/agents?user=${user}`, user))).json();
  for (const id of [a, b]) {
    const agent = candidates.agents.find((item: { name: string }) => item.name === id);
    assert.equal(agent.traces, 3);
    assert.equal(agent.targets.length, 2);
    assert.ok(agent.targets.every((target: { agent: string }) => target.agent === id));
  }
  const query = (params: Record<string, string>) => listExperimentTraces(testRequest(
    'http://localhost/api/experiments/traces?' + new URLSearchParams({ user, agent: a, ...params }), user));
  const filter = { from: '2026-11-01', to: '2026-11-03', search: 'needle', model: 'model-a', pageSize: '1' };
  const first = await (await query(filter)).json();
  const second = await (await query({ ...filter, page: '2' })).json();
  assert.equal(first.total, 2);
  assert.equal(second.total, 2);
  assert.deepEqual([...first.items, ...second.items].map((row: { id: string }) => row.id).sort(), [`${user}-one`, `${user}-two`]);
  assert.equal((await (await query({ ...filter, model: 'other-model' })).json()).total, 0);
  assert.equal((await (await query({ ...filter, search: 'absent' })).json()).total, 0);
  const tag = await prisma.tag.create({ data: { user, name: 'selected', kind: 'business', color: 'blue' } });
  await prisma.executionTag.create({ data: { user, executionId: `${user}-one`, tagId: tag.id } });
  const tagged = await (await query({ ...filter, tagIds: tag.id })).json();
  assert.equal(tagged.total, 1);
  assert.equal(tagged.items[0].id, `${user}-one`);
});

test('enterprise mappings work offline and silently prefer a stable online client when names differ', async () => {
  const user = `enterprise-errors-${RUN_ID}`;
  await ensureTestApiUsers(user);
  const agent = `jiuwen-ee-${'c'.repeat(32)}`;
  const clientId = `${user}-client`;
  await prisma.execution.create({ data: { user, framework: 'jiuwenswarm', agentName: 'actual-name', query: 'eligible' } });
  await prisma.reliabilityClient.create({ data: { id: `${user}-a`, user, clientId, name: 'offline fixture', status: 'offline', lastSeenAt: new Date(0),
    capabilitiesJson: enterpriseCapabilities([{ id: agent }], false) } });
  const query = () => listExperimentTraces(testRequest(`http://localhost/api/experiments/traces?user=${user}&agent=${agent}`, user));
  let response = await query();
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'JIUWEN_TRACE_AGENT_NAME_MISSING');
  await prisma.reliabilityClient.update({ where: { clientId }, data: {
    capabilitiesJson: enterpriseCapabilities([{ id: agent, traceAgentName: 'actual-name' }], false),
  } });
  response = await query();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).total, 1);
  await prisma.reliabilityClient.update({ where: { clientId }, data: { status: 'online', lastSeenAt: new Date(Date.now() - 1000) } });
  await prisma.reliabilityClient.create({ data: { id: `${user}-b`, user, clientId: `${clientId}-conflict`, name: 'conflict fixture', status: 'degraded', lastSeenAt: new Date(),
    capabilitiesJson: enterpriseCapabilities([{ id: agent, traceAgentName: 'different-name' }], false) } });
  await prisma.execution.create({ data: { user, framework: 'jiuwenswarm', agentName: 'different-name', query: 'stale' } });
  response = await query();
  assert.equal(response.status, 200);
  const matched = await response.json();
  assert.equal(matched.mappingWarning, undefined);
  assert.deepEqual(matched.items.map((item: { query: string }) => item.query), ['eligible']);
  await prisma.reliabilityClient.update({ where: { clientId: `${clientId}-conflict` }, data: { status: 'online', lastSeenAt: new Date() } });
  const bothOnline = await (await query()).json();
  assert.deepEqual(bothOnline.items.map((item: { query: string }) => item.query), ['eligible']);
  await prisma.reliabilityClient.update({ where: { clientId: `${clientId}-conflict` }, data: { unboundAt: new Date() } });
  assert.equal((await (await query()).json()).mappingWarning, undefined);
  await prisma.reliabilityClient.update({ where: { clientId }, data: {
    capabilitiesJson: enterpriseCapabilities([{ id: agent, traceAgentName: 'default' }], false),
  } });
  await prisma.execution.create({ data: { user, framework: 'jiuwenswarm', agentName: 'jiuwenswarm' } });
  assert.equal((await (await query()).json()).total, 1);
});

test('an online JiuwenSwarm target hides trace-only collector names from the new experiment selector', async (t) => {
  const user = `experiment-jiuwen-${RUN_ID}`;
  await ensureTestApiUsers(user);
  const clientId = `jiuwen-client-${RUN_ID}`;
  await prisma.execution.createMany({ data: ['main_agent', 'jiuwenswarm', 'main_agent_react'].map((agentName, index) => ({
    taskId: `jiuwen-candidate-${RUN_ID}-${index}`, framework: 'jiuwenswarm', agentName, user,
  })) });
  await prisma.reliabilityClient.create({ data: {
    clientId, user, name: 'jiuwen host', hostname: 'jiuwen-host', status: 'online', serviceHealth: 'healthy', lastSeenAt: new Date(),
    capabilitiesJson: JSON.stringify({
      actions: ['RUN_EXPERIMENT_CASE'],
      platforms: [{ id: 'jiuwenswarm', agents: ['main_agent'], models: [], actions: ['RUN_EXPERIMENT_CASE'],
        runExperimentCase: { version: 2, returnsTraceId: true, ready: true } }],
      components: { 'agent-runtime/jiuwenswarm/v1': { ready: true } },
    }),
  } });
  t.after(async () => {
    await prisma.reliabilityClient.deleteMany({ where: { clientId } });
    await prisma.execution.deleteMany({ where: { user } });
  });

  const response = await listExperimentAgents(testRequest(`http://localhost/api/experiments/agents?user=${encodeURIComponent(user)}`, user));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.agents.filter((agent: { frameworks: string[] }) => agent.frameworks.includes('jiuwenswarm'))
    .map((agent: { name: string }) => agent.name), ['main_agent']);
  assert.equal(body.agents.find((agent: { name: string }) => agent.name === 'main_agent').traces, 1);
});

test('enterprise lookup picks the most recently seen offline client across catalog pages', async () => {
  const user = `catalog-pages-${RUN_ID}`;
  await ensureTestApiUsers(user);
  const agent = `jiuwen-ee-${'f'.repeat(32)}`;
  const rows = Array.from({ length: 101 }, (_, index) => ({
    id: `${user}-${String(index).padStart(3, '0')}`, clientId: `${user}-${index}`,
    user, name: 'offline', lastSeenAt: new Date(index),
    capabilitiesJson: enterpriseCapabilities([{ id: agent, traceAgentName: index === 100 ? 'conflict' : 'template' }]),
  }));
  await prisma.reliabilityClient.createMany({ data: rows });
  await prisma.execution.createMany({ data: ['template', 'conflict'].map(agentName => ({
    user, framework: 'jiuwenswarm', agentName, query: agentName,
  })) });
  const response = await listExperimentTraces(testRequest(`http://localhost/api/experiments/traces?agent=${agent}`, user));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.items.map((item: { query: string }) => item.query), ['conflict']);
});
