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
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { createIsolatedDatabase } from './helpers/isolated-database'

const database = createIsolatedDatabase()
const { prisma } = require('@/lib/storage/prisma') as typeof import('@/lib/storage/prisma')
const { stopBenchmarkBackgroundWorkForTest } = require('@/lib/benchmark/scheduler') as typeof import('@/lib/benchmark/scheduler')

test.after(async () => {
  await stopBenchmarkBackgroundWorkForTest()
  await prisma.$disconnect()
  database.dispose()
})

test('Benchmark result retry cannot schedule another verification', async () => {
  const user = await prisma.user.create({data: {username: 'retry-user', apiKey: randomUUID()}})
  const experiment = await prisma.experiment.create({data: {user: user.username, name: 'original trial', scope: 'benchmark'}})
  const c = await prisma.experimentCase.create({data: {experimentId: experiment.id, input: 'test'}})
  const result = await prisma.experimentEvalResult.create({data: {experimentId: experiment.id, caseId: c.id, evaluatorId:'benchmark:harbor',status:'done'}})
  const {POST} = await import('@/app/api/experiments/[id]/results/[resultId]/retry/route')
  const response = await POST(new Request('http://localhost/retry', {method:'POST', headers:{'x-witty-api-key':user.apiKey!}}), {
    params: Promise.resolve({id:experiment.id, resultId:result.id}),
  })
  assert.equal(response.status, 409)
  assert.equal(await prisma.benchmarkEvaluation.count(), 0)
})
