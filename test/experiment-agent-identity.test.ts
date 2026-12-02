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
import { canonicalExperimentAgentName } from '@/lib/engine/experiment/agent-identity';
import { withCoreExperiments } from '@/lib/storage-core/experiments';
import { prisma } from '@/lib/storage/prisma';
import { startIsolatedControlCore } from './helpers/isolated-control-core';

function listAgents(core: Awaited<ReturnType<typeof startIsolatedControlCore>>, user: string, framework: string, names: string[]) {
  const request = new Request(`http://localhost/api/experiments/agents?user=${user}`, {
    headers: { authorization: `Bearer ${core.tokens[user]}` },
  });
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    if (url.pathname !== '/v1/compat/observe/data') return fetch(input, init);
    assert.equal(url.searchParams.get('workspace_id'), user);
    assert.equal(url.searchParams.get('ownership'), 'user');
    return Promise.resolve(Response.json({ value: names.map(agentName => ({ agentName, framework })) }));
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
});

test('an online JiuwenSwarm target hides trace-only collector names from the new experiment selector', async (t) => {
  const user = 'experiment-jiuwen';
  const core = await startIsolatedControlCore([user]);
  t.after(core.dispose);
  await core.run(user, () => prisma.reliabilityClient.create({ data: {
    clientId: 'jiuwen-client', user, name: 'jiuwen host', hostname: 'jiuwen-host', status: 'online', serviceHealth: 'healthy', lastSeenAt: new Date(),
    capabilitiesJson: JSON.stringify({
      actions: ['RUN_EXPERIMENT_CASE'],
      platforms: [{ id: 'jiuwenswarm', agents: ['main_agent'], models: [], actions: ['RUN_EXPERIMENT_CASE'],
        runExperimentCase: { version: 2, returnsTraceId: true, ready: true } }],
      components: { 'agent-runtime/jiuwenswarm/v1': { ready: true } },
    }),
  } }));

  const response = await listAgents(core, user, 'jiuwenswarm', ['main_agent', 'jiuwenswarm', 'main_agent_react']);
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.deepEqual(body.agents.filter((agent: { frameworks: string[] }) => agent.frameworks.includes('jiuwenswarm'))
    .map((agent: { name: string }) => agent.name), ['main_agent']);
  assert.equal(body.agents.find((agent: { name: string }) => agent.name === 'main_agent').traces, 1);
});
