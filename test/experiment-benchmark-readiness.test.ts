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
import { ensureTestApiUsers, testRequest } from './helpers/api-auth';

const database = createIsolatedDatabase();
const { prisma } = require('@/lib/storage/prisma') as typeof import('@/lib/storage/prisma');
const { GET: listAgents } = require('@/app/api/experiments/agents/route') as typeof import('@/app/api/experiments/agents/route');

test.after(async () => { await prisma.$disconnect(); database.dispose(); });

async function fixture(t: import('node:test').TestContext, { offline = false, harborReady = false } = {}) {
  const clientId = `readiness-${t.name}`;
  await ensureTestApiUsers(clientId);
  await prisma.reliabilityClient.create({ data: {
    clientId, user: clientId, name: 'readiness host', hostname: 'benchmark-host',
    status: 'online', serviceHealth: 'healthy',
    lastSeenAt: new Date(offline ? Date.now() - 86_400_000 : Date.now()),
    capabilitiesJson: JSON.stringify({
      actions: ['RUN_EXPERIMENT_CASE', 'PREPARE_EXECUTION_ENVIRONMENT'],
      platforms: [
        { id: 'opencode', agents: ['build', 'plan'], models: ['provider/model'],
          runExperimentCase: { version: 2, returnsTraceId: true } },
        { id: 'codex', agents: ['codex'], models: ['provider/model'] },
        { id: 'harbor', agents: ['opencode-v2', 'opencode-host.build'] },
      ],
      components: { 'harbor/v1': { ready: harborReady } },
    }),
  } });
  t.after(async () => { await prisma.reliabilityClient.deleteMany({ where: { clientId } }); });
  const response = await listAgents(testRequest(`http://localhost/api/experiments/agents?user=${encodeURIComponent(clientId)}`, clientId));
  assert.equal(response.status, 200);
  return response.json();
}

test('experiment candidates use host identities and models before Benchmark preparation', async t => {
  const { agents } = await fixture(t);
  assert.deepEqual(agents.map((agent: { name: string }) => agent.name), ['build', 'codex', 'plan']);
  for (const agent of agents) {
    assert.equal(agent.executable, agent.name !== 'codex');
    assert.equal(agent.targets.length, 1);
    const [target] = agent.targets;
    assert.equal(target.platform, agent.name === 'codex' ? 'codex' : 'opencode');
    assert.equal(target.reportedByClient, true);
    assert.equal(target.agent, agent.name);
    assert.deepEqual(target.models.map((model: { id: string }) => model.id), ['', 'provider/model']);
    assert.equal(target.supportsEnvironmentPreparation, true);
  }
});

test('a ready Benchmark component does not surface an offline Agent', async t => {
  const { agents } = await fixture(t, { offline: true, harborReady: true });
  assert.deepEqual(agents, []);
});
