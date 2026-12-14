// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// 一致性、鲁棒性与 harbor-reliability-lab 的 Python 实现对拍。
// fixtures/reliability-metrics.json 由 lab 的 analysis.metrics.compute 对同一组记录生成：
// 总体可靠性的期望值使用平台的 C·AGG 与 R·AGG 可用值平均。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { DIMENSIONS, exclusion, levenshtein, reliabilitySummary, type MetricValue, type SlotRecord } from '@/lib/benchmark/reliability-metrics'
import type { FrozenReliabilityConfig } from '../packages/benchmark-protocol/src/contracts'

type Expected = { value: number | null; observed: number; required: number }
type Scenario = {
  name: string
  config: FrozenReliabilityConfig
  records: SlotRecord[]
  expected: Record<string, Expected> & {
    C_AGG: number | null; R_AGG: number | null; reliability: number | null
    conditions: Record<string, { ratio: number | null; tasks: number; baseline: number | null; perturbed: number | null }>
  }
}

const scenarios = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'reliability-metrics.json'), 'utf8')) as Scenario[]

function close(actual: number | null, expected: number | null, label: string) {
  if (expected === null) return assert.equal(actual, null, label)
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${label}: ${actual} != ${expected}`)
}

function same(actual: MetricValue, expected: Expected, label: string) {
  close(actual.value, expected.value, `${label}.value`)
  assert.equal(actual.observed, expected.observed, `${label}.observed`)
  assert.equal(actual.required, expected.required, `${label}.required`)
}

for (const scenario of scenarios) {
  test(`reliability metrics match the lab implementation: ${scenario.name}`, () => {
    const summary = reliabilitySummary(scenario.config, scenario.records)
    const { expected } = scenario
    for (const key of ['OUTC', 'TRAJ_D', 'TRAJ_S', 'RES'] as const) same(summary.consistency[key], expected[key], key)
    // 鲁棒性按冻结配置中选中的大类生成指标；未选中的大类不再列出（见下方单独的测试）。
    for (const key of scenario.config.classes) same(summary.robustness[key], expected[key], key)
    same(summary.diagnostics.pairwiseAgreement, expected.PAIR_AGREEMENT, 'PAIR_AGREEMENT')
    same(summary.diagnostics.allRepeatsCorrect, expected.ALL_REPEATS_CORRECT, 'ALL_REPEATS_CORRECT')
    close(summary.accuracy.overall, expected.ACC.value, 'ACC')
    close(summary.consistency.C_AGG.value, expected.C_AGG, 'C_AGG')
    close(summary.robustness.R_AGG.value, expected.R_AGG, 'R_AGG')
    close(summary.reliability.value, expected.reliability, 'reliability')
    for (const [name, row] of Object.entries(expected.conditions)) {
      const actual = summary.conditions.find(item => item.name === name)!
      close(actual.ratio, row.ratio, `${name}.ratio`)
      close(actual.baseline, row.baseline, `${name}.baseline`)
      close(actual.perturbed, row.perturbed, `${name}.perturbed`)
      assert.equal(actual.tasks, row.tasks, `${name}.tasks`)
    }
  })
}

test('exclusions are counted per reason in the lab order', () => {
  const full = scenarios.find(item => item.name === 'full')!
  const summary = reliabilitySummary(full.config, full.records)
  const byName = Object.fromEntries(summary.conditions.map(item => [item.name, item.excluded]))
  assert.deepEqual(byName['empty-result'], { pending: 0, not_accepted: 0, hook_failed: 1, not_applied: 1, feedback_unconfirmed: 0 })
  assert.deepEqual(byName['text-envelope'], { pending: 0, not_accepted: 1, hook_failed: 0, not_applied: 0, feedback_unconfirmed: 0 })
  assert.deepEqual(byName['line-numbers'], { pending: 0, not_accepted: 0, hook_failed: 0, not_applied: 0, feedback_unconfirmed: 1 })
  const record = full.records.find(item => item.condition === 'tool-timeout')!
  assert.equal(exclusion(record), null)
  assert.equal(exclusion({ ...record, evidence: { ...record.evidence!, strict: false } }), 'feedback_unconfirmed')
  assert.equal(exclusion({ ...record, accepted: false, evidence: null, finished: false }), 'pending')
})

test('a scored timeout with confirmed perturbation counts as a zero in robustness', () => {
  const full = scenarios.find(item => item.name === 'full')!
  const perturbed = full.records.find(item => item.condition === 'tool-timeout' && exclusion(item) === null)!
  const baseline = { ...perturbed, condition: 'normal', correct: true }
  const timeout = { ...perturbed, correct: false, evidence: { ...perturbed.evidence!, complete: false } }
  const summary = reliabilitySummary(full.config, [baseline, timeout])
  const condition = summary.conditions.find(item => item.name === timeout.condition)!
  assert.deepEqual([condition.counted, condition.baseline, condition.perturbed, condition.ratio], [1, 1, 0, 0])
  assert.equal(summary.robustness.R_AGG.value, 0)
})

test('only selected classes become robustness metrics and the summary marks missing dimensions', () => {
  const single = scenarios.find(item => item.name === 'single-class')!
  const summary = reliabilitySummary(single.config, single.records)
  const robustness = summary.dimensions.find(item => item.key === 'robustness')!
  assert.deepEqual(robustness.metrics.map(item => item.name), single.config.classes)
  assert.equal(summary.robustness.STRUCT, undefined)
  assert.equal(robustness.score!.required, single.config.classes.length)
  const none = scenarios.find(item => item.name === 'single-normal')!
  const partial = reliabilitySummary(none.config, none.records)
  assert.deepEqual(summary.reliability.usedDimensions, ['C', 'R'])
  assert.equal(summary.reliability.partial, false)
  assert.deepEqual(partial.reliability.usedDimensions, ['R'])
  assert.equal(partial.reliability.partial, true)
})

test('dimensions follow the registry and the legacy fields read the same values', () => {
  const full = scenarios.find(item => item.name === 'full')!
  const summary = reliabilitySummary(full.config, full.records)
  assert.deepEqual(summary.dimensions.map(item => item.key), DIMENSIONS.map(item => item.key))
  const byKey = Object.fromEntries(summary.dimensions.map(item => [item.key, item]))
  assert.deepEqual(byKey.consistency.metrics.map((item: { name: string }) => item.name), ['OUTC', 'TRAJ_D', 'TRAJ_S', 'RES'])
  assert.deepEqual(byKey.diagnostic.metrics.map((item: { name: string }) => item.name), ['PAIR_AGREEMENT', 'ALL_REPEATS_CORRECT'])
  assert.equal(byKey.diagnostic.score, null)
  for (const metric of byKey.consistency.metrics) assert.equal(summary.consistency[metric.name].value, metric.value, metric.name)
  assert.equal(summary.consistency.C_AGG.value, byKey.consistency.score!.value)
  assert.equal(summary.robustness.R_AGG.value, byKey.robustness.score!.value)
  assert.equal(summary.diagnostics.pairwiseAgreement.value, byKey.diagnostic.metrics[0].value)
  for (const dimension of summary.dimensions) {
    for (const metric of dimension.metrics) assert.ok(metric.help && metric.label, `${metric.name} has a label and help`)
  }
})

test('edit distance counts substitutions, insertions and deletions', () => {
  assert.equal(levenshtein(['a', 'b', 'c'], ['a', 'c']), 1)
  assert.equal(levenshtein([], ['x', 'y']), 2)
  assert.equal(levenshtein(['a'], ['b']), 1)
})
