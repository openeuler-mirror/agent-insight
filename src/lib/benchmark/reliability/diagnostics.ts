// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// 诊断指标：只作参考，不进入任何汇总。
import { mean, pairs, result, type MetricContext, type MetricDefinition } from './base'

const repeatedTasks = (context: MetricContext) => [...context.normalByTask.values()].filter(runs => runs.length >= 2)

export const METRICS: MetricDefinition[] = [
  {
    name: 'PAIR_AGREEMENT', dimension: 'diagnostic', label: '正常重复结果一致率', aggregate: false,
    title: '正常重复结果一致率', explain: '同一道题的正常运行两两比较，对错相同的比例。',
    help: '同题正常重复两两之间对错相同的比例，按题平均。',
    compute(context) {
      const repeated = repeatedTasks(context)
      return repeated.length
        ? result(mean(repeated.map(runs => mean(pairs(runs).map(([a, b]) => (a.correct === b.correct ? 1 : 0))))),
          repeated.length, context.taskCount)
        : result(null, 0, context.taskCount, '同一道题有效的正常运行不到两次，无法比较')
    },
  },
  {
    name: 'ALL_REPEATS_CORRECT', dimension: 'diagnostic', label: '正常重复全部答对', aggregate: false,
    title: '正常重复全部答对', explain: '正常运行每次都答对的题目比例。',
    help: '正常重复全部答对的题目比例。',
    compute(context) {
      const repeated = repeatedTasks(context)
      return repeated.length
        ? result(mean(repeated.map(runs => (runs.every(run => run.correct) ? 1 : 0))), repeated.length, context.taskCount)
        : result(null, 0, context.taskCount, '同一道题有效的正常运行不到两次，无法比较')
    },
  },
]

export const metrics = () => METRICS
