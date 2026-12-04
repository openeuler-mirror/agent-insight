// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import test from 'node:test'
import { benchmarkEvaluatorOutcome, parseMetricDefinitions, presentHarborMetrics } from '@/lib/benchmark/metric-presentation'
import { categorySummary } from '@/lib/engine/experiment/detail-agg'

test('Benchmark evaluator presents its own verdict and counts a valid zero but skips a failed score', () => {
  const base = { evaluatorId: 'benchmark:harbor', humanScore: null }
  const passed = { ...base, caseId: 'passed', status: 'done', verdict: 'pass', score: 100 } as const
  const notPassed = { ...base, caseId: 'not-passed', status: 'done', verdict: 'fail', score: 0 } as const
  const errored = { ...notPassed, caseId: 'errored', status: 'failed' } as const
  assert.deepEqual(benchmarkEvaluatorOutcome(passed), { label: '通过', verdict: 'pass', score: 100 })
  assert.deepEqual(benchmarkEvaluatorOutcome(notPassed), { label: '未通过', verdict: 'fail', score: 0 })
  assert.deepEqual(benchmarkEvaluatorOutcome(errored), { label: '评分失败', verdict: null, score: null })
  assert.deepEqual(benchmarkEvaluatorOutcome({ status: 'done', verdict: null, score: 85 }), {
    label: '已评测', verdict: null, score: 85,
  })
  assert.deepEqual(categorySummary([passed, notPassed, errored]), { avg: 50, scored: 2, total: 3, adjusted: 0 })
})

test('metric definitions map binary results without guessing unknown or intermediate values', () => {
  const definitions = parseMetricDefinitions({ reward: { label: '判定结果', format: 'boolean', trueValue: 1, falseValue: 0 } })
  assert.equal(presentHarborMetrics({ reward: 1 }, definitions)[0].text, '通过')
  assert.equal(presentHarborMetrics({ reward: 0 }, definitions)[0].text, '未通过')
  assert.equal(presentHarborMetrics({ reward: 0.5 }, definitions)[0].text, '0.5')
  assert.equal(presentHarborMetrics({ reward: 1 }, undefined)[0].text, '1')
  assert.equal(presentHarborMetrics({ reward: 1 }, undefined)[0].label, 'reward')
  assert.equal(presentHarborMetrics({ reward: null }, definitions)[0].text, '—')
  assert.equal(presentHarborMetrics({ reward: 1 }, definitions)[0].raw, '1')
})

test('multiple metrics preserve zero and apply explicitly configured scales and units', () => {
  const definitions = parseMetricDefinitions({ accuracy: { label: '准确率', format: 'percentage', scale: 100, precision: 1 }, score: { label: '得分', unit: ' 分' } })
  assert.deepEqual(presentHarborMetrics({ accuracy: 0.85, score: 0 }, definitions).map(x => [x.label, x.text]), [['准确率', '85.0%'], ['得分', '0 分']])
  assert.equal(presentHarborMetrics({}, definitions, { primary: { key: 'score', value: 0 } })[0].text, '0 分')
  assert.deepEqual(presentHarborMetrics(undefined, definitions), [])
  assert.throws(() => parseMetricDefinitions({ reward: { label: 'result', format: 'boolean', trueValue: 1, falseValue: 1 } }))
  assert.throws(() => parseMetricDefinitions({ score: { label: 'score', precision: -1 } }))
})

test('Harbor cards omit rewards already shown as a score and list the remaining metrics', () => {
  const definitions = parseMetricDefinitions({ accuracy: { label: '准确率', format: 'percentage', scale: 100, precision: 1 } })
  assert.deepEqual(presentHarborMetrics({ reward: 1 }, undefined, { score: 100 }), [])
  assert.deepEqual(presentHarborMetrics({}, undefined, { primary: { key: 'reward', value: 0 }, score: 0 }), [])
  assert.deepEqual(
    presentHarborMetrics({ reward: 0.8, accuracy: 0.85, auarc: 0.72 }, definitions, { score: 80 })
      .map(({ label, text }) => [label, text]),
    [['准确率', '85.0%'], ['auarc', '0.72']],
  )
  assert.equal(presentHarborMetrics({ accuracy: 0.85 }, definitions, { score: null })[0].text, '85.0%')
  assert.equal(presentHarborMetrics({ reward: 1.25 }, undefined, { score: null })[0].text, '1.25')
})
