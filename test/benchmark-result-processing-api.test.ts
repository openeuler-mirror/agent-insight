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

test('benchmark result counts only the latest run after a Case retry', async () => {
  const storage = await import('@/lib/storage/prisma')
  const { getBenchmarkExperimentResult } = await import('@/lib/benchmark/experiment-result-service')
  const experimentDelegate = storage.prisma.experiment as object
  const runDelegate = storage.prisma.benchmarkCaseRun as object
  const caseDelegate = storage.prisma.experimentCase as object
  const originalFindExperiment = Reflect.get(experimentDelegate, 'findFirst')
  const originalFindRuns = Reflect.get(runDelegate, 'findMany')
  const originalCountCases = Reflect.get(caseDelegate, 'count')
  const sharedResult = {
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
  const run = (id: string, evaluationId: string, retryOfRunId: string | null) => ({
    id,
    retryOfRunId,
    ordinal: 0,
    status: 'evaluated',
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
      },
      {
        id: `submission-trace-${id}`,
        name: 'trace.json',
        mediaType: 'application/json',
        sha256: `sha256:${'b'.repeat(64)}`,
        sizeBytes: 12,
      },
    ],
    experimentCase: { id: 'case-1', results: [sharedResult] },
    evaluations: [{
      id: evaluationId,
      status: 'completed',
      normalizedResultJson,
      artifacts: [],
    }],
  })
  let observedOrderBy: unknown
  let observedCaseFilter: unknown

  Reflect.set(experimentDelegate, 'findFirst', async () => ({
    id: 'experiment-1',
    status: 'done',
    evaluatorIdsJson: '["benchmark:swe-bench"]', benchmarkBinding: { dataset: { name: 'SWE-bench' }, adapterKey: 'swe-bench', expectedCaseCount: 500 },
  }))
  Reflect.set(caseDelegate, 'count', async (args: { where?: unknown }) => {
    observedCaseFilter = args.where
    return 1
  })
  Reflect.set(runDelegate, 'findMany', async (args: { orderBy?: unknown }) => {
    observedOrderBy = args.orderBy
    return [
      run('historical-run', 'historical-evaluation', null),
      run('retry-run', 'retry-evaluation', 'historical-run'),
    ]
  })

  try {
    const result = await getBenchmarkExperimentResult({
      experimentId: 'experiment-1',
      user: 'test-user',
      page: 1,
      pageSize: 20,
    })
    assert.deepEqual(observedOrderBy, [{ createdAt: 'desc' }, { id: 'desc' }])
    assert.deepEqual(observedCaseFilter, { experimentId: 'experiment-1', deletedAt: null })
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
  } finally {
    Reflect.set(experimentDelegate, 'findFirst', originalFindExperiment)
    Reflect.set(runDelegate, 'findMany', originalFindRuns)
    Reflect.set(caseDelegate, 'count', originalCountCases)
  }
})
