// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict'
import test from 'node:test'
import { freezeReliabilityConfig, loadReliabilityCatalog, reliabilityRunRequest } from '@/lib/benchmark/reliability-catalog'
import { reliabilitySlots } from '@/lib/benchmark/reliability-slots'
import { readBenchmarkReuseConfig } from '@/lib/benchmark/reuse'

const clientId = 'reliability-client'

test('the catalog comes from the client registry with two default subtypes per class', async () => {
  const catalog = await loadReliabilityCatalog()
  assert.match(catalog.version, /^sha256:[0-9a-f]{64}$/)
  assert.deepEqual(Object.fromEntries(catalog.classes.map((item: { key: string; defaults: string[] }) => [item.key, item.defaults])),
    { FAULT: ['tool-timeout', 'empty-result'], STRUCT: ['text-envelope', 'line-numbers'] })
})

test('selecting individual subtypes freezes only those conditions', async () => {
  const catalog = await loadReliabilityCatalog()
  const frozen = freezeReliabilityConfig(catalog, ['FAULT', 'STRUCT'], ['line-numbers', 'tool-timeout'])
  assert.deepEqual(Object.keys(frozen.conditions), ['tool-timeout', 'line-numbers'])
  assert.deepEqual(reliabilitySlots(frozen, Object.keys(frozen.conditions)), [
    { condition: 'normal', repeat: 1 },
    { condition: 'normal', repeat: 2 },
    { condition: 'tool-timeout', repeat: 1 },
    { condition: 'line-numbers', repeat: 1 },
  ])
  assert.throws(() => freezeReliabilityConfig(catalog, ['FAULT', 'STRUCT'], ['tool-timeout']),
    (error: { code?: string }) => error.code === 'RELIABILITY_CONDITION_INVALID')
})

test('dispatch asks the client for the slot condition with the frozen perturbation settings', async () => {
  const frozen = freezeReliabilityConfig(await loadReliabilityCatalog(), ['FAULT'], ['tool-timeout'])
  const { perturbTools, maxInjections } = frozen
  assert.equal(reliabilityRunRequest(undefined, null), null)
  assert.deepEqual(reliabilityRunRequest(frozen, 'tool-timeout'), { condition: 'tool-timeout', perturbTools, maxInjections })
  assert.deepEqual(reliabilityRunRequest(frozen, 'normal'), { condition: 'normal', perturbTools, maxInjections })
  assert.throws(() => reliabilityRunRequest(undefined, 'normal'), (error: { code?: string }) => error.code === 'RELIABILITY_CONFIG_MISSING')
  assert.throws(() => reliabilityRunRequest(frozen, 'json-order'), (error: { code?: string }) => error.code === 'RELIABILITY_CONFIG_MISSING')
})

test('the environment context carries the catalog version and rejects anything else', () => {
  const { validateContext } = require('../packages/benchmark-protocol/environment.cjs')
  const context = {
    protocol: 'execution-environment/v1', clientId, platform: 'opencode', agent: 'build', model: 'provider/model',
    dataset: { id: 'd', adapterKey: 'harbor', revision: 'r', caseIds: ['c'], faultTypes: [] },
    experiment: { mode: 'generate', timeoutSeconds: 60, concurrency: 1, reliability: { catalogVersion: 'sha256:abc' } },
  }
  assert.equal(validateContext(context).experiment.reliability.catalogVersion, 'sha256:abc')
  for (const reliability of [{}, { catalogVersion: '' }, { catalogVersion: 'x', classes: ['FAULT'] }]) {
    assert.throws(() => validateContext({ ...context, experiment: { ...context.experiment, reliability } }),
      (error: { code?: string }) => error.code === 'ENVIRONMENT_CONTEXT_INVALID')
  }
})

test('reusing a reliability experiment restores one dataset case per active set of trials', () => {
  const runConfig = { platform: 'opencode', agent: 'build', model: 'provider/model', harborAgentTimeoutOverrideSeconds: 90 }
  const snapshot = {
    datasetId: 'benchmark-dataset',
    agentEvalDatasetId: 'public-dataset',
    datasetContentHash: `sha256:${'a'.repeat(64)}`,
    clientId,
    caseIds: ['case-1', 'case-2'],
    runConfig: {
      ...runConfig,
      reliability: { classes: ['FAULT'], conditions: { 'tool-timeout': 'FAULT' } },
    },
    coreAssets: { schemaVersion: 1, evaluators: {}, releases: {} },
  }
  const trials = [{ benchmarkDatasetCaseId: 'case-2' }, { benchmarkDatasetCaseId: 'case-2' }]

  const reused = readBenchmarkReuseConfig(snapshot, trials)
  assert.deepEqual(reused.caseIds, ['case-2'])
  assert.deepEqual(reused.runConfig.reliability, { classes: ['FAULT'], conditions: ['tool-timeout'] })
  assert.equal(reused.runConfig.agentTimeoutSeconds, 90)
  assert.throws(() => readBenchmarkReuseConfig({ ...snapshot, runConfig }, trials),
    (error: { code?: string }) => error.code === 'SOURCE_ENVIRONMENT_INCOMPLETE')
})
