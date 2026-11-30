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
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createIsolatedDatabase } from './helpers/isolated-database'

const database = createIsolatedDatabase()
const { stopBenchmarkBackgroundWorkForTest } = require('@/lib/benchmark/scheduler') as typeof import('@/lib/benchmark/scheduler')
const { prisma } = require('@/lib/storage/prisma') as typeof import('@/lib/storage/prisma')
const scheduler = require('@/lib/benchmark/evaluation-scheduler') as typeof import('@/lib/benchmark/evaluation-scheduler')
test.after(async () => { await stopBenchmarkBackgroundWorkForTest(); await prisma.$disconnect(); database.dispose() })

test('initial evaluations and reevaluations share service capacity and per-user quota across experiments', async () => {
  const previousConfigDir = process.env.AGENT_INSIGHT_CONFIG_DIR
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-quota-config-'))
  process.env.AGENT_INSIGHT_CONFIG_DIR = configDir
  fs.writeFileSync(path.join(configDir, 'platform.local.yaml'), JSON.stringify({ benchmarks: { scheduling: { maxEvaluationConcurrencyPerUser: 1 } } }))
  fs.writeFileSync(path.join(configDir, 'evaluator.local.yaml'), 'maxConcurrency: 2\n')
  const ids: string[] = []
  try {
    for (let i = 0; i < 4; i++) {
      const experiment = await prisma.experiment.create({ data: { user: i < 2 ? 'user-a' : 'user-b', name: `quota-${i}`, scope: 'benchmark', status: 'running', cases: { create: { input: 'case' } } }, include: { cases: true } })
      const run = await prisma.benchmarkCaseRun.create({ data: { id: `quota-run-${i}`, experimentId: experiment.id, experimentCaseId: experiment.cases[0].id, ordinal: 0, adapterKey: 'harbor', clientId: 'test-client', status: 'submitted' } })
      const id = `quota-evaluation-${i}`
      const request = JSON.stringify({ runId: id, requestDigest: `digest-${i}` })
      await prisma.benchmarkEvaluation.create({ data: { id, caseRunId: run.id, attemptNo: i % 2 + 1, adapterKey: 'harbor', evaluatorKey: 'harbor', requestJson: request, requestDigest: `digest-${i}`, callbackBaseUrl: 'http://platform.test', timeoutSeconds: 60,
        dispatch: { create: { requestJson: request, requestDigest: `digest-${i}` } } } })
      ids.push(id)
    }
    const accepted = await Promise.all(ids.map(id => scheduler.claimHarborEvaluation(id)))
    assert.equal(accepted.filter(Boolean).length, 2)
    const active = await prisma.benchmarkEvaluation.findMany({ where: { status: 'running_evaluator' }, include: { caseRun: { include: { experiment: true } } } })
    assert.equal(active.length, 2)
    assert.deepEqual(active.map((row: any) => row.caseRun.experiment.user).sort(), ['user-a', 'user-b'])
    assert.equal(await prisma.benchmarkEvaluation.count({ where: { status: 'queued' } }), 2)
    assert.ok((await Promise.all(ids.map(id => scheduler.claimHarborEvaluation(id)))).every(value => !value))
    await prisma.benchmarkEvaluation.update({ where: { id: active[0].id }, data: { status: 'completed' } })
    assert.equal((await Promise.all(ids.map(id => scheduler.claimHarborEvaluation(id)))).filter(Boolean).length, 1)
  } finally {
    await prisma.experiment.deleteMany({ where: { name: { startsWith: 'quota-' } } })
    if (previousConfigDir === undefined) delete process.env.AGENT_INSIGHT_CONFIG_DIR
    else process.env.AGENT_INSIGHT_CONFIG_DIR = previousConfigDir
    fs.rmSync(configDir, { recursive: true, force: true })
  }
})
