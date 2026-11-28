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
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import test from 'node:test'
import { createIsolatedDatabase } from './helpers/isolated-database'
import { ensureTestApiUsers, testRequest } from './helpers/api-auth'
const database = createIsolatedDatabase()
const { prisma } = require('@/lib/storage/prisma')
const { installBenchmarkDataset } = require('@/lib/benchmark/dataset-admin-service')
const { importBenchmarkDataset } = require('@/lib/benchmark/dataset-service')
const { reapStaleBenchmarkRuns: reapStaleRuns, stopBenchmarkBackgroundWorkForTest } = require('@/lib/benchmark/scheduler')
const { POST: createExperiment } = require('@/app/api/experiments/route')
const user = 'harbor-scheduler-test'
const clientId = 'scheduler-client'
const authRequest = (url: string, init: RequestInit) => testRequest(url, user, init)
test.before(async () => { await ensureTestApiUsers(user) })
test.after(async () => { await stopBenchmarkBackgroundWorkForTest(); await prisma.$disconnect(); database.dispose() })

for (const absoluteDeadline of [false, true]) test(absoluteDeadline
  ? 'watchdog enforces a frozen phase deadline despite a fresh heartbeat'
  : 'watchdog settles a stale running Agent task once', async () => {
  const suffix = `${Date.now()}_${process.pid}_${absoluteDeadline}`
  const experimentId = `exp_stale_${suffix}`
  const caseId = `case_stale_${suffix}`
  const runId = `erun_stale_${suffix}`
  const fixture = { taskId: "case-a", datasetVersion: "a".repeat(64), input: "question" }
  const dataset = await importBenchmarkDataset({
    user,
    name: `stale watchdog dataset ${suffix}`,
    source: { kind: 'synthetic-test-fixture' },
    cases: [fixture],
  })
  const now = new Date('2026-09-10T03:00:00.000Z')
  const staleAt = new Date(now.getTime() - 61_000)

  await prisma.experiment.create({
    data: {
      id: experimentId,
      user,
      name: 'stale watchdog fixture',
      scope: 'benchmark',
      status: 'running',
      evaluatorIdsJson: '[]',
    },
  })
  await prisma.experimentCase.create({
    data: { id: caseId, experimentId, input: 'stale task' },
  })
  await prisma.benchmarkExperimentBinding.create({
    data: {
      experimentId,
      datasetId: dataset.id,
      datasetContentHash: dataset.contentHash,
      adapterKey: 'harbor',
      selectionJson: '{}',
      runConfigJson: '{"timeoutSeconds":60}',
      schedulerStatus: 'running',
      expectedCaseCount: 1,
      callbackOrigin: 'http://insight.test',
    },
  })
  await prisma.benchmarkCaseRun.create({
    data: {
      id: runId,
      experimentId,
      experimentCaseId: caseId,
      ordinal: 0,
      status: 'running_agent',
      adapterKey: 'harbor',
      clientId,
      startedAt: staleAt,
      lastProgressAt: absoluteDeadline ? now : staleAt,
      progressJson: JSON.stringify({ kind: 'execution', stage: 'preparing', ...(absoluteDeadline ? { progress: { stageDeadlineAt: new Date(now.getTime() + 1_000).toISOString() } } : {}) }),
    },
  })
  await prisma.benchmarkDispatchOutbox.create({
    data: {
      runId,
      requestJson: JSON.stringify({ timeoutSeconds: 60, ...(absoluteDeadline ? { task: { execution: {} } } : {}) }),
      requestDigest: `sha256:${'e'.repeat(64)}`,
      status: 'accepted',
    },
  })

  await prisma.experimentEvalResult.create({ data: { experimentId, caseId, evaluatorId: 'benchmark:harbor', status: 'pending' } })

  assert.equal(await reapStaleRuns({ now, graceMs: 0, experimentId }), 0)
  await prisma.benchmarkCaseRun.update({
    where: { id: runId },
    data: { progressJson: JSON.stringify({ kind: 'execution', stage: 'agent_running', ...(absoluteDeadline ? { progress: { stageDeadlineAt: staleAt.toISOString() } } : {}) }) },
  })
  assert.equal(await reapStaleRuns({ now, graceMs: 0, experimentId }), 1)
  assert.equal(await reapStaleRuns({ now, graceMs: 0, experimentId }), 0)
  const [run, experiment, binding] = await Promise.all([
    prisma.benchmarkCaseRun.findUnique({ where: { id: runId } }),
    prisma.experiment.findUnique({ where: { id: experimentId } }),
    prisma.benchmarkExperimentBinding.findUnique({ where: { experimentId } }),
  ])
  assert.equal(run?.status, 'execution_failed')
  assert.equal(run?.failureCode, 'BENCHMARK_RUN_STALE_TIMEOUT')
  assert.equal(experiment?.status, 'failed')
  assert.equal(binding?.schedulerStatus, 'failed')
})

test('parallel Case claims use project limits and restore default budgets when omitted', async (t) => {
  const previousConfigDir = process.env.AGENT_INSIGHT_CONFIG_DIR
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-budgets-config-'))
  process.env.AGENT_INSIGHT_CONFIG_DIR = configDir
  const configure = (scheduling: Record<string, number>) => fs.writeFileSync(path.join(configDir, 'platform.local.yaml'), JSON.stringify({ benchmarks: { scheduling } }))
  t.after(() => {
    if (previousConfigDir === undefined) delete process.env.AGENT_INSIGHT_CONFIG_DIR
    else process.env.AGENT_INSIGHT_CONFIG_DIR = previousConfigDir
    fs.rmSync(configDir, { recursive: true, force: true })
  })
  const { prepareNextBenchmarkCaseRun } = await import('@/lib/benchmark/orchestrator')
  const sourcePath = path.join(database.home, 'parallel')
  for (const name of ['task1', 'task2', 'task3']) {
    const dir = path.join(sourcePath, name)
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'instruction.md'), `/review ${name}`)
    fs.writeFileSync(path.join(dir, 'task.toml'), '[verifier]\nenvironment_mode = "separate"\n')
    fs.writeFileSync(path.join(dir, 'tests/test.sh'), 'exit 0')
  }
  const dataset = await installBenchmarkDataset({ sourcePath })
  const clientId = 'parallel-client'
  const capabilities = { platforms: [{ id: 'opencode', agents: ['build'], models: ['provider/model'],
    actions: ['RUN_EXPERIMENT_CASE'], runExperimentCase: { version: 2, returnsTraceId: true } }],
    components: { 'concurrent-execution/v1': { ready: true } } }
  await prisma.reliabilityClient.create({ data: { clientId, user, name: 'parallel', status: 'online', serviceHealth: 'healthy', capabilitiesJson: JSON.stringify(capabilities), lastSeenAt: new Date() } })
  const response = await createExperiment(authRequest('http://insight.test/api/experiments', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, scope: 'benchmark', name: 'parallel claims',
      benchmark: { datasetId: dataset.id, executionTarget: { clientId }, caseSelection: { mode: 'all' },
        runConfig: { platform: 'opencode', agent: 'build', model: 'provider/model', executionConcurrency: 2 } } }) }))
  assert.equal(response.status, 201)
  const experiment = await response.json()
  await prisma.experiment.update({ where: { id: experiment.id }, data: { status: 'running' } })
  const claim = () => prepareNextBenchmarkCaseRun({ experimentId: experiment.id, callbackOrigin: 'http://platform.test' })
  const claimed = (await Promise.all([claim(), claim(), claim()])).filter((row) => row !== null)
  assert.equal(claimed.length, 2)
  assert.equal(new Set(claimed.map((row) => row.runId)).size, 2)
  const binding = await prisma.benchmarkExperimentBinding.findUniqueOrThrow({ where: { experimentId: experiment.id } })
  assert.equal(JSON.parse(binding.runConfigJson).agent, 'build')
  const dispatch = await prisma.benchmarkDispatchOutbox.findUniqueOrThrow({ where: { runId: claimed[0].runId } })
  assert.equal(JSON.parse(dispatch.requestJson).task.agentConfig.agent, 'opencode-host.build')
  assert.equal(JSON.parse(dispatch.requestJson).task.task.instruction, '/review')

  await prisma.benchmarkCaseRun.update({ where: { id: claimed[0].runId }, data: { status: 'submitted' } })
  configure({ maxPendingEvaluations: 2 })
  assert.equal(await claim(), null)
  configure({ maxPendingEvaluationsPerUser: 2 })
  assert.equal(await claim(), null)
  configure({})
  assert.ok(await claim())
  assert.equal(await claim(), null)
})

test('a shared-state task remains indexed and can run with its original shared verifier', async () => {
  const sourcePath = path.join(database.home, 'shared-state-task')
  fs.mkdirSync(path.join(sourcePath, 'tests'), { recursive: true })
  fs.writeFileSync(path.join(sourcePath, 'tests/test.sh'), 'exit 0')
  fs.writeFileSync(path.join(sourcePath, 'instruction.md'), 'query the running service')
  fs.writeFileSync(path.join(sourcePath, 'task.toml'), '[environment]\nworkdir="/work"\n')
  const imported = await installBenchmarkDataset({ sourcePath })
  assert.equal(imported.caseCount, 1)
  const clientId = 'shared-state-client'
  const capabilities = { platforms: [{ id: 'harbor', agents: ['codex'], actions: ['RUN_BENCHMARK_CASE'] }],
    components: { 'harbor/v1': { ready: true } } }
  await prisma.reliabilityClient.create({ data: { clientId, user, name: clientId, status: 'online',
    serviceHealth: 'healthy', capabilitiesJson: JSON.stringify(capabilities), lastSeenAt: new Date() } })
  const { createBenchmarkExperiment } = await import('@/lib/benchmark/experiment-service')
  await createBenchmarkExperiment({
    user, name: 'shared-state execution', datasetId: imported.id, caseSelection: { mode: 'all' },
    clientId, runConfig: { platform: 'harbor', agent: 'codex', model: 'provider/model' },
  })
  assert.equal(await prisma.benchmarkExperimentBinding.count({ where: { datasetId: imported.id } }), 1)
})

test('wizard creates one Harbor OpenCode Case from the selected public dataset row', async () => {
  const imported = await importBenchmarkDataset({
    user, name: 'SWE-bench wizard fixture', source: { kind: 'synthetic-test-fixture' },
    cases: ['task-a', 'task-b'].map(taskId => ({ taskId, datasetVersion: 'a'.repeat(64), input: taskId })),
  })
  const dataset = await prisma.benchmarkDataset.findUniqueOrThrow({
    where: { id: imported.id }, include: { agentEvalDataset: true },
  })
  const [, selected] = JSON.parse(dataset.agentEvalDataset.casesJson)
  const workerId = 'wizard-opencode'
  await prisma.reliabilityClient.create({ data: {
    clientId: workerId, user, name: workerId, status: 'online', serviceHealth: 'healthy', lastSeenAt: new Date(),
    capabilitiesJson: JSON.stringify({ platforms: [{ id: 'harbor', agents: ['opencode'] }], components: { 'harbor/v1': { ready: true } } }),
  } })
  const response = await createExperiment(authRequest('http://insight.test/api/experiments', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      user, name: 'OpenCode single Case', agentName: 'opencode', datasetId: dataset.agentEvalDatasetId,
      datasetCaseIds: [selected.id], traceSource: 'generate', evaluatorIds: ['benchmark:harbor'],
      executionTarget: { workerId, platform: 'harbor', agent: 'opencode', model: 'provider/model' },
    }),
  }))
  const body = await response.json()
  assert.equal(response.status, 201, JSON.stringify(body))
  const binding = await prisma.benchmarkExperimentBinding.findUniqueOrThrow({ where: { experimentId: body.id } })
  assert.equal(binding.expectedCaseCount, 1)
  assert.deepEqual(JSON.parse(binding.selectionJson).caseIds, [selected.id])
  const config = JSON.parse(binding.runConfigJson)
  assert.equal(config.agent, 'opencode')
  assert.equal(config.platform, 'harbor')
  assert.equal(config.model, 'provider/model')
  const run = await prisma.benchmarkCaseRun.findFirstOrThrow({ where: { experimentId: body.id } })
  assert.equal(run.clientId, workerId)
})


test('Benchmark detail shows the enterprise catalog label with the original execution ID', async () => {
  const imported = await importBenchmarkDataset({
    user, name: 'Enterprise label fixture', source: { kind: 'synthetic-test-fixture' },
    cases: [{ taskId: 'label-case', datasetVersion: 'a'.repeat(64), input: 'question' }],
  })
  const clientId = 'enterprise-label-client'
  const agent = 'jiuwen-ee-' + 'a'.repeat(32)
  const label = 'Harbor Workspace Check · JiuwenSwarm Enterprise'
  const capabilitiesJson = (name: string) => JSON.stringify({ platforms: [{
    id: 'jiuwenswarm', agents: [agent],
    agentCatalog: [{ id: agent, label: name, models: ['model'], ready: true }],
  }] })
  await prisma.reliabilityClient.create({ data: {
    clientId, user, name: clientId, status: 'online', serviceHealth: 'healthy', lastSeenAt: new Date(),
    capabilitiesJson: capabilitiesJson(label),
  } })
  const { createBenchmarkExperiment } = await import('@/lib/benchmark/experiment-service')
  const { id } = await createBenchmarkExperiment({
    user, name: 'Enterprise label', datasetId: imported.id, clientId, caseSelection: { mode: 'all' },
    runConfig: { platform: 'jiuwenswarm', agent, model: 'model' },
  })
  const stored = await prisma.experiment.findUniqueOrThrow({ where: { id } })
  const { agentLabel, ...legacySnapshot } = JSON.parse(stored.configSnapshotJson)
  assert.equal(agentLabel, label)
  const { GET } = await import('@/app/api/experiments/[id]/route')
  const readDetail = async () => {
    const response = await GET(authRequest(`http://insight.test/api/experiments/${id}`, {}),
      { params: Promise.resolve({ id }) })
    assert.equal(response.status, 200)
    return response.json()
  }

  await prisma.reliabilityClient.update({ where: { clientId }, data: { capabilitiesJson: capabilitiesJson('Updated label') } })
  let detail = await readDetail()
  assert.deepEqual(detail.configSnapshot, { agentLabel: label })
  assert.equal(detail.agentName, agent)
  assert.equal(detail.reusableConfig.executionTarget.agent, agent)

  await prisma.experiment.update({ where: { id }, data: { configSnapshotJson: JSON.stringify(legacySnapshot) } })
  detail = await readDetail()
  assert.deepEqual(detail.configSnapshot, { agentLabel: 'Updated label' })
  assert.equal(detail.reusableConfig.executionTarget.agent, agent)
})
