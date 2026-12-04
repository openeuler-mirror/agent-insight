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

import { GET as listExperimentAgents } from '@/app/api/experiments/agents/route';
import { GET as listExperimentTraces } from '@/app/api/experiments/traces/route';
import { canonicalExperimentAgentName } from '@/lib/engine/experiment/agent-identity';
import { LLM_DIMENSION } from '@/lib/engine/experiment/variable-dimension';
import { withCoreExperiments } from '@/lib/storage-core/experiments';
import { prisma } from '@/lib/storage/prisma';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

function listAgents(core: Awaited<ReturnType<typeof startIsolatedControlCore>>, user: string, framework: string, names: string[] | null) {
  const request = new Request(`http://localhost/api/experiments/agents?user=${user}`, {
    headers: { authorization: `Bearer ${core.tokens[user]}` },
  });
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    if (url.pathname !== '/v1/compat/observe/data') return fetch(input, init);
    assert.equal(url.searchParams.get('workspace_id'), user);
    assert.equal(url.searchParams.get('ownership'), 'user');
    assert.equal(url.searchParams.get('summary'), 'agentGroups');
    if (names === null) throw new Error('Historical Trace query timed out');
    const agentGroups = [...new Set(names)].map(agentName => ({ agentName, framework, traces: names.filter(name => name === agentName).length }));
    return Promise.resolve(Response.json({ value: { agentGroups } }));
  };
  return withCoreExperiments(request, () => listExperimentAgents(request), { fetcher });
}

test('xiaoo display identity keeps the native CLI agent id on executable targets', async (t) => {
  const user = 'experiment-xiaoo';
  const core = await startIsolatedControlCore([user]);
  t.after(core.dispose);
  assert.equal(canonicalExperimentAgentName('xiaoo', 'defaultagent'), 'xiaoo');
  assert.equal(canonicalExperimentAgentName('opencode', 'build'), 'build');

  await core.run(user, () => prisma.reliabilityClient.create({
    data: {
      clientId: 'xiaoo-client',
      user,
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
  }));

  const response = await listAgents(core, user, 'xiaoo', ['xiaoo']);
  assert.equal(response.status, 200, await response.clone().text());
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

  const degraded = await listAgents(core, user, 'xiaoo', null);
  assert.equal(degraded.status, 200, await degraded.clone().text());
  const fallback = await degraded.json();
  assert.deepEqual(fallback.agents.map(({ name, traces, executable }: typeof xiaoo) => ({ name, traces, executable })),
    [{ name: 'xiaoo', traces: 0, executable: true }]);
  assert.ok(fallback.traceGenerationDiagnostics.some((item: { code: string }) => item.code === 'HISTORICAL_TRACE_UNAVAILABLE'));
});

test('an online JiuwenSwarm target hides trace-only collector names from the new experiment selector', async (t) => {
  const user = 'experiment-jiuwen';
  const core = await startIsolatedControlCore([user]);
  t.after(core.dispose);
  await core.run(user, () => prisma.reliabilityClient.create({ data: {
    clientId: 'jiuwen-client', user, name: 'jiuwen host', hostname: 'jiuwen-host', status: 'online', serviceHealth: 'healthy', lastSeenAt: new Date(),
    capabilitiesJson: JSON.stringify({
      actions: ['RUN_EXPERIMENT_CASE'],
      platforms: [
        { id: 'jiuwenswarm', agents: ['main_agent'], models: [], actions: ['RUN_EXPERIMENT_CASE'],
          runExperimentCase: { version: 2, returnsTraceId: true, ready: true } },
        { id: 'harbor', agents: ['jiuwenswarm'], models: ['provider/model'] },
      ],
      components: { 'agent-runtime/jiuwenswarm/v1': { ready: true }, 'harbor/v1': { ready: true } },
    }),
  } }));

  const response = await listAgents(core, user, 'jiuwenswarm', ['main_agent', 'jiuwenswarm', 'main_agent_react']);
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.deepEqual(body.agents.filter((agent: { frameworks: string[] }) => agent.frameworks.includes('jiuwenswarm'))
    .map((agent: { name: string }) => agent.name), ['jiuwenswarm']);
  assert.equal(body.agents.some((agent: { name: string }) => agent.name === 'main_agent'), false);
  const [jiuwen] = body.agents;
  assert.equal(jiuwen.traces, 2);
  assert.equal(jiuwen.label, undefined);
  assert.deepEqual(jiuwen.targets.map((target: { platform: string; agent: string }) => [target.platform, target.agent]), [
    ['jiuwenswarm', 'main_agent'],
  ]);

  const model = 'jiuwen-model';
  const traceRows = ['candidate-0', 'candidate-1'].map(upload_id => ({
    upload_id, task_id: upload_id, timestamp: '2026-11-15T12:00:00Z', agentName: 'jiuwenswarm', framework: 'jiuwenswarm', model,
  }));
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    if (url.pathname !== '/v1/compat/observe/data') return fetch(input, init);
    assert.equal(url.searchParams.get('agentName'), 'jiuwenswarm');
    if (url.searchParams.has('filters')) {
      assert.deepEqual(JSON.parse(url.searchParams.get('filters')!), [{ column: 'model', operator: '=', value: model }]);
    } else {
      assert.equal(url.searchParams.get('query'), 'candidate-');
    }
    return Promise.resolve(Response.json({ value: traceRows }));
  };
  const traceRequest = new Request(`http://localhost/api/experiments/traces?user=${user}&agent=jiuwenswarm&search=candidate-`, {
    headers: { authorization: `Bearer ${core.tokens[user]}` },
  });
  const traces = await withCoreExperiments(traceRequest, () => listExperimentTraces(traceRequest), { fetcher });
  assert.equal(traces.status, 200, await traces.clone().text());
  assert.equal((await traces.json()).total, 2);
  const candidates = await withCoreExperiments(core.request(user),
    () => LLM_DIMENSION.queryCandidateTraces('jiuwenswarm', model), { fetcher });
  assert.deepEqual(candidates.map(candidate => candidate.agentName), ['jiuwenswarm', 'jiuwenswarm']);
});
