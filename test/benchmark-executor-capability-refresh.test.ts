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
import { assertBenchmarkExecutionTarget, inspectBenchmarkExecutionTargets } from '@/lib/benchmark/execution-targets'
import type { ReliabilityClient } from '@prisma/client'

const client = (ready: boolean, seen: Date = new Date()) => ({
  status: 'online', serviceHealth: 'healthy', lastSeenAt: seen, unboundAt: null,
  capabilitiesJson: JSON.stringify({
    actions: ['PREPARE_EXECUTION_ENVIRONMENT', 'RUN_EXPERIMENT_CASE'],
    platforms: [
      { id: 'opencode', agents: ['build', 'plan'], models: ['provider/model'],
        runExperimentCase: { version: 2, returnsTraceId: true } },
      { id: 'harbor', agents: ['opencode-host.build', 'opencode-v2'] },
    ],
    components: { 'harbor/v1': { ready }, 'opencode-tools/v1': { ready } },
  }),
} as ReliabilityClient)

test('Benchmark targets reuse the ordinary inventory regardless of sandbox component readiness', () => {
  const targets = inspectBenchmarkExecutionTargets(client(false))
  assert.equal(targets.length, 1)
  assert.equal(targets[0].platform, 'opencode')
  assert.deepEqual(targets[0].agents, ['build', 'plan'])
  assert.deepEqual(targets[0].models, ['provider/model'])
  assert.equal(targets[0].canPrepare, true)
  assert.equal(assertBenchmarkExecutionTarget(client(false), { platform: 'opencode', agent: 'build' }).ready, true)
})

test('Benchmark target validation still rejects missing Agents and offline clients', () => {
  assert.throws(() => assertBenchmarkExecutionTarget(client(true), { platform: 'opencode', agent: 'removed' }),
    { code: 'EXECUTION_TARGET_UNAVAILABLE' })
  assert.throws(() => assertBenchmarkExecutionTarget(client(true, new Date(0)), { platform: 'opencode', agent: 'build' }),
    { code: 'EXECUTOR_NOT_READY' })
})
