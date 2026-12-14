// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { BenchmarkExecutionProgress } from '../packages/benchmark-protocol/src/executor-contracts'
import { execFileSync } from 'child_process'

test('Harbor imports a real task, runs one complete client trial and receives its verifier result', {
  skip: !process.env.HARBOR_TEST_TASK_DIR && 'set HARBOR_TEST_TASK_DIR to one Harbor task with report.json evidence',
  timeout: 45 * 60_000,
}, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'harbor-real-'))
  process.env.AGENT_INSIGHT_HOME = home
  const database = path.join(home, 'test.db')
  await fs.writeFile(database, '')
  process.env.DATABASE_URL = 'file:' + database
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'db', 'push', '--skip-generate'])
  const { prisma } = await import('@/lib/storage/prisma')
  t.after(async () => { await prisma.$disconnect(); await fs.rm(home, { recursive: true, force: true }) })
  const { installBenchmarkDataset } = await import('@/lib/benchmark/dataset-admin-service')
  const { createBenchmarkExperiment } = await import('@/lib/benchmark/experiment-service')
  const { prepareNextBenchmarkCaseRun } = await import('@/lib/benchmark/orchestrator')
  const { completeBenchmarkRun, recordBenchmarkRunProgress, storeBenchmarkArtifact } = await import('@/lib/benchmark/run-callback-service')
  const { getBenchmarkExperimentResult, readBenchmarkEvaluationArtifact } = await import('@/lib/benchmark/experiment-result-service')
  const { createBenchmarkExecutor } = require('../services/executor/src/index.cjs')
  const user = 'harbor-test'
  const clientId = randomUUID()
  const agent = process.env.HARBOR_TEST_AGENT || 'claude-code'
  const model = process.env.HARBOR_TEST_MODEL
  assert.ok(model, 'set HARBOR_TEST_MODEL to the provider/model used by the harness')
  const imported = await installBenchmarkDataset({ sourcePath: process.env.HARBOR_TEST_TASK_DIR! })
  assert.equal(imported.caseCount, 1)
  const dataset = await prisma.benchmarkDataset.findUniqueOrThrow({ where: { id: imported.id } })
  const capabilities = {
    actions: ['RUN_BENCHMARK_CASE'], components: { 'harbor/v1': { ready: true } },
    platforms: [{ id: 'harbor', agents: [agent], actions: ['RUN_BENCHMARK_CASE'] }],
  }
  await prisma.reliabilityClient.create({ data: { user, name: 'Test client', clientId, status: 'online',
    serviceHealth: 'healthy', capabilitiesJson: JSON.stringify(capabilities), lastSeenAt: new Date() } })
  const experiment = await createBenchmarkExperiment({ user, name: 'Real Harbor task', datasetId: dataset.id,
    agentEvalDatasetId: dataset.agentEvalDatasetId, caseSelection: { mode: 'all' }, clientId,
    runConfig: { platform: 'harbor', agent, model } })
  const experimentId = experiment.id
  await prisma.experiment.update({ where: { id: experimentId }, data: { status: 'running' } })
  const dispatch = await prepareNextBenchmarkCaseRun({ experimentId, callbackOrigin: 'http://localhost:3000' })
  assert.ok(dispatch)
  const { runId } = dispatch
  const outbox = await prisma.benchmarkDispatchOutbox.findUniqueOrThrow({ where: { runId } })
  const traceApiKey = agent === 'xiaoo' ? randomUUID() : undefined
  const ingestTrace = traceApiKey ? (await import('@/app/api/ingest/otel/v1/traces/route')).POST : undefined
  if (traceApiKey) await prisma.user.create({ data: { username: user, apiKey: traceApiKey } })
  const executor = createBenchmarkExecutor({
    baseDir: path.join(home, 'client'), clientId, deviceCredential: randomUUID(), insightBaseUrl: 'http://localhost:3000',
    ...(ingestTrace ? {
      getHarborTraceApiKey: () => traceApiKey,
      fetchImpl: (url: string, request: RequestInit) => ingestTrace(new Request(url, request)),
    } : {}),
    callback: {
      progress: (_: unknown, stage: BenchmarkExecutionProgress['stage'], progress: BenchmarkExecutionProgress['progress']) =>
        recordBenchmarkRunProgress({ runId, clientId, progress: { kind: 'execution', stage, progress, occurredAt: new Date().toISOString() } }),
      uploadArtifact: (_: unknown, a: { name: string; mediaType: string; sha256: string; bytes: Buffer }) =>
        storeBenchmarkArtifact({ runId, clientId, expectedSha256: a.sha256, ...a }),
      complete: (_: unknown, completion: Parameters<typeof completeBenchmarkRun>[0]['completion']) =>
        completeBenchmarkRun({ runId, clientId, completion }),
    },
  })
  try {
    await executor.accept(JSON.parse(outbox.requestJson))
    async function waitForGrade(attemptNo: number) {
      const deadline = Date.now() + 20 * 60_000
      while (Date.now() < deadline) {
        const run = await prisma.benchmarkCaseRun.findUniqueOrThrow({ where: { id: runId } })
        assert.doesNotMatch(run.status, /failed|blocked/, run.failureMessage || run.status)
        const grade = await prisma.benchmarkEvaluation.findUnique({ where: { caseRunId_attemptNo: { caseRunId: runId, attemptNo } } })
        if (run.status === 'evaluated' && grade?.status === 'completed' && grade.continuationStatus === 'completed') return grade
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      throw Error('Timed out waiting for Harbor verification')
    }
    const first = await waitForGrade(1)
    const result = await prisma.experimentEvalResult.findFirstOrThrow({ where: { experimentId, evaluatorId: 'benchmark:harbor' } })
    if (traceApiKey) {
      const deadline = Date.now() + 15_000
      while (true) {
        const run = await prisma.benchmarkCaseRun.findUniqueOrThrow({ where: { id: runId } })
        const facts = JSON.parse(run.runFactsJson || '{}')
        if (facts.harborTraceStatus === 'accepted') {
          assert.equal(facts.traceId, `harbor:${runId}`)
          break
        }
        assert.ok(Date.now() < deadline && [undefined, 'queued'].includes(facts.harborTraceStatus),
          `Expected xiaoO Trace ingestion, got ${facts.harborTraceStatus}`)
        await new Promise(resolve => setTimeout(resolve, 250))
      }
    }
    assert.equal(result.status, 'done')
    const report = await prisma.benchmarkEvaluationArtifact.findFirstOrThrow({ where: { evaluationId: first.id, name: 'report.json' } })
    assert.ok(JSON.parse((await readBenchmarkEvaluationArtifact({ user, evaluationId: first.id, artifactId: report.id })).bytes.toString()))
    const view = await getBenchmarkExperimentResult({ experimentId, user, page: 1, pageSize: 10 })
    assert.equal(view.progress.completed, 1)
    assert.equal(view.metrics.primary?.denominator, 1)
  } finally {
    await executor.close()
  }
})
