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

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { startIsolatedControlCore } from './helpers/isolated-control-core'

test('Harbor wizard freezes the selected OpenCode Case and its shared verifier configuration', async t => {
  const core = await startIsolatedControlCore(['alice'])
  t.after(core.dispose)
  const { installBenchmarkDataset } = await import('@/lib/benchmark/dataset-admin-service')
  const { benchmarkCoreRpc } = await import('@/lib/benchmark/core-store')
  const { withCoreExperiments } = await import('@/lib/storage-core/experiments')
  const { POST } = await import('@/app/api/experiments/route')
  const { prisma } = await import('@/lib/storage/prisma')
  const source = path.join(core.root, 'tasks')
  const config = '[environment]\nworkdir="/work"\n'
  for (const name of ['task-a', 'task-b']) {
    const task = path.join(source, name)
    await mkdir(path.join(task, 'tests'), { recursive: true })
    await writeFile(path.join(task, 'task.toml'), config)
    await writeFile(path.join(task, 'instruction.md'), name)
    await writeFile(path.join(task, 'tests/test.sh'), 'exit 0')
  }
  const imported = await installBenchmarkDataset({ sourcePath: source, platformPreset: true })
  const snapshot = path.join(core.root, 'data/harbor/datasets', imported.datasetVersion)
  assert.equal(await readFile(path.join(snapshot, 'task-b', 'task.toml'), 'utf8'), config)
  await core.run('alice', () => prisma.reliabilityClient.create({ data: {
    clientId: 'wizard-opencode', user: 'alice', name: 'OpenCode fixture',
    status: 'online', serviceHealth: 'healthy', lastSeenAt: new Date(),
    capabilitiesJson: JSON.stringify({
      platforms: [{ id: 'harbor', agents: ['opencode'], actions: ['RUN_BENCHMARK_CASE'] }],
      components: { 'harbor/v1': { ready: true } },
    }),
  } }))
  const auth = core.request('alice')
  const dataset = await withCoreExperiments(auth, async () => {
    await benchmarkCoreRpc('dataset_list')
    return benchmarkCoreRpc<{
      agentEvalDatasetId: string
      agentEvalDataset: { casesJson: string }
    }>('dataset_load', { dataset_id: imported.id })
  })
  const selected = JSON.parse(dataset.agentEvalDataset.casesJson).find((row: { input: string }) => row.input === 'task-b')
  assert.ok(selected)
  const headers = new Headers(auth.headers)
  headers.set('content-type', 'application/json')
  const response = await POST(new Request('http://localhost/api/experiments', {
    method: 'POST', headers,
    body: JSON.stringify({
      user: 'alice', name: 'Selected OpenCode Case', agentName: 'opencode',
      datasetId: dataset.agentEvalDatasetId, datasetCaseIds: [selected.id],
      traceSource: 'generate', evaluatorIds: ['benchmark:harbor'],
      executionTarget: { workerId: 'wizard-opencode', platform: 'harbor', agent: 'opencode', model: 'provider/model' },
    }),
  }))
  assert.equal(response.status, 201, await response.clone().text())
  const { id } = await response.json()
  await withCoreExperiments(auth, async () => {
    const result = await benchmarkCoreRpc<{
      snapshots: Array<{ experiment: { configSnapshotJson: string; cases: Array<{ input: string }> } }>
    }>('read_view', { experiment_id: id })
    const { experiment } = result.snapshots[0]
    const frozen = JSON.parse(experiment.configSnapshotJson)
    assert.equal(frozen.clientId, 'wizard-opencode')
    assert.equal(frozen.runConfig.agent, 'opencode')
    assert.equal(frozen.runConfig.platform, 'harbor')
    assert.equal(frozen.runConfig.model, 'provider/model')
    assert.deepEqual(frozen.caseIds, [selected.id])
    assert.deepEqual(experiment.cases.map(row => row.input), ['task-b'])
  })
})

test('Benchmark detail preserves the frozen enterprise label and original Agent ID', async t => {
  const core = await startIsolatedControlCore(['alice'])
  t.after(core.dispose)
  const { importBenchmarkDataset } = await import('@/lib/benchmark/dataset-service')
  const { createBenchmarkExperiment } = await import('@/lib/benchmark/experiment-service')
  const { requireCoreExperimentContext, withCoreExperiments } = await import('@/lib/storage-core/experiments')
  const { GET } = await import('@/app/api/experiments/[id]/route')
  const { prisma } = await import('@/lib/storage/prisma')
  const clientId = 'enterprise-label-client'
  const agent = 'jiuwen-ee-' + 'a'.repeat(32)
  const label = 'Harbor Workspace Check · JiuwenSwarm Enterprise'

  function capabilities(name: string) {
    return JSON.stringify({
      actions: ['RUN_BENCHMARK_CASE'],
      platforms: [{
        id: 'jiuwenswarm', agents: [agent], agentCatalog: [{ id: agent, label: name, models: ['model'], ready: true }],
      }],
    })
  }

  await core.run('alice', () => prisma.reliabilityClient.create({ data: {
    clientId, user: 'alice', name: 'Enterprise fixture', status: 'online', serviceHealth: 'healthy',
    lastSeenAt: new Date(), capabilitiesJson: capabilities(label),
  } }))
  const auth = core.request('alice')
  const { id } = await withCoreExperiments(auth, async () => {
    const dataset = await importBenchmarkDataset({
      user: 'alice', name: 'Enterprise label fixture',
      cases: [{ taskId: 'label-case', datasetVersion: 'a'.repeat(64), input: 'question' }],
    })
    return createBenchmarkExperiment({
      user: 'alice', name: 'Enterprise label', datasetId: dataset.id, clientId,
      caseSelection: { mode: 'all' }, runConfig: { platform: 'jiuwenswarm', agent, model: 'model' },
    })
  })
  await core.run('alice', () => prisma.reliabilityClient.update({ where: { clientId },
    data: { capabilitiesJson: capabilities('Updated label') },
  }))

  async function assertDetail(expectedLabel: string) {
    const response = await GET(new Request('http://localhost/api/experiments/' + id, { headers: auth.headers }), {
      params: Promise.resolve({ id }),
    })
    assert.equal(response.status, 200, await response.clone().text())
    const result = await response.json()
    assert.equal(result.configSnapshot.agentLabel, expectedLabel)
    assert.equal(result.agentName, agent)
    assert.equal(result.reusableConfig.executionTarget.agent, agent)
  }
  await assertDetail(label)

  await withCoreExperiments(auth, async () => {
    const context = requireCoreExperimentContext()
    const snapshot = await context.rpc('read', { experiment_id: id }) as {
      revision: string; experiment: { configSnapshotJson: string }
    }
    const history = JSON.parse(snapshot.experiment.configSnapshotJson)
    delete history.agentLabel
    await context.rpc('update', {
      experiment_id: id, expected_revision: snapshot.revision,
      changes: { configSnapshotJson: JSON.stringify(history) },
    })
  })
  await assertDetail('Updated label')
})
