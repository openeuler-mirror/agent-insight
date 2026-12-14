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
import { withCoreExperiments } from '@/lib/storage-core/experiments'
import { startIsolatedControlCore } from './helpers/isolated-control-core'

test('benchmark result counts only the latest run after a Case retry', async t => {
  const user = 'test-user'
  const experimentId = 'experiment-1'
  const core = await startIsolatedControlCore([user])
  t.after(core.dispose)
  const { getBenchmarkExperimentResult } = await import('@/lib/benchmark/experiment-result-service')
  const sharedResult = {
    evaluatorId: 'benchmark:swe-bench',
    status: 'done',
    verdict: 'pass',
    summary: 'retry passed',
    score: 100,
    errorMessage: null,
  }
  const normalizedResultJson = JSON.stringify({
    status: 'done',
    verdict: 'pass',
    summary: 'retry passed',
    score: 100,
    primaryMetric: { key: 'resolved', value: true, aggregation: 'boolean-rate' },
    points: [],
    evidence: { artifactIds: [], cleanup: {} },
    nativeMetrics: { resolved: true },
  })
  const activeCase = { id: 'case-1', experimentId, deletedAt: null as string | null, results: [sharedResult] }
  const deletedCase = { ...activeCase, id: 'case-deleted', deletedAt: new Date().toISOString() }
  const run = (id: string, evaluationId: string, retryOfRunId: string | null, experimentCase = activeCase) => ({
    id,
    experimentId,
    retryOfRunId,
    createdAt: retryOfRunId ? '2026-11-01T00:00:01.000Z' : '2026-11-01T00:00:00.000Z',
    ordinal: 0,
    status: 'evaluated',
    submissionSource: 'agent',
    runFactsJson: JSON.stringify({ traceId: `trace_${id}` }),
    failureCode: null,
    failureMessage: null,
    datasetCase: { externalCaseId: 'fixture__case-1' },
    artifacts: [
      {
        id: `submission-answer-${id}`,
        name: 'answer.txt',
        mediaType: 'text/plain',
        sha256: `sha256:${'a'.repeat(64)}`,
        sizeBytes: 6,
        createdAt: '2026-11-01T00:00:02.000Z',
      },
      {
        id: `submission-trace-${id}`,
        name: 'trace.json',
        mediaType: 'application/json',
        sha256: `sha256:${'b'.repeat(64)}`,
        sizeBytes: 12,
        createdAt: '2026-11-01T00:00:03.000Z',
      },
    ],
    experimentCase,
    evaluations: [{
      id: evaluationId,
      attemptNo: 1,
      status: 'completed',
      normalizedResultJson,
      runtimeFactsJson: null,
      artifacts: [],
    }],
  })
  const snapshot = {
    coverage: 'complete',
    experiment: {
      id: experimentId, status: 'done', user, scope: 'benchmark', deletedAt: null,
      evaluatorIdsJson: '["benchmark:swe-bench"]',
      benchmarkBinding: { adapterKey: 'swe-bench', expectedCaseCount: 500, dataset: { name: 'SWE-bench' } },
      cases: [activeCase, deletedCase],
    },
    benchmark_runs: [
      run('historical-run', 'historical-evaluation', null),
      run('retry-run', 'retry-evaluation', 'historical-run'),
      run('deleted-run', 'deleted-evaluation', null, deletedCase),
    ],
  }
  const result = await withCoreExperiments(core.request(user), () => getBenchmarkExperimentResult({
    experimentId, user, page: 1, pageSize: 20,
  }), {
    fetcher: (input, init) => {
      const url = new URL(String(input))
      if (url.pathname === '/v1/auth/me') return fetch(input, init)
      assert.equal(url.pathname, '/v1/compat/benchmarks')
      assert.deepEqual(JSON.parse(String(init?.body)), { action: 'read_view', experiment_id: experimentId })
      return Promise.resolve(Response.json({ value: { coverage: 'complete', snapshots: [snapshot] } }))
    },
  })
  assert.deepEqual(result.progress, { total: 1, completed: 1, pending: 0, coverageRate: 100 })
  assert.deepEqual(result.outcomes, { pass: 1, warn: 0, fail: 0, unknown: 0 })
  assert.deepEqual(result.metrics.primary, {
    key: 'resolvedRate', value: 100, numerator: 1, denominator: 1,
  })
  assert.deepEqual(result.metrics.averageScore, { value: 100, count: 1 })
  assert.deepEqual(result.pagination, { page: 1, pageSize: 20, total: 1 })
  assert.equal(result.cases.length, 1)
  assert.equal(result.cases[0].execution.runId, 'retry-run')
  assert.equal('patchArtifactId' in result.cases[0].execution, false)
  assert.deepEqual(
    result.cases[0].submissions.map((artifact) => artifact.name),
    ['answer.txt', 'trace.json'],
  )
  assert.equal(result.cases[0].evaluation?.evaluationId, 'retry-evaluation')
})
