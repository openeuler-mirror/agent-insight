// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// 一致性：只用已接纳的基准运行，每题至少 2 次；先按题计算，再在题目之间等权平均。
//   C·AGG = M(OUTC, M(TRAJ_D, TRAJ_S), RES)
import { byTask, mean, pairs, correct, result, type MetricContext, type MetricDefinition, type SlotRecord } from './base'

const NO_ACTION = '<no-action>'

/** JSD(P, Q)，以 2 为底，取值 [0, 1]。 */
export function jensenShannon(p: Map<string, number>, q: Map<string, number>): number {
  const keys = new Set([...p.keys(), ...q.keys()])
  const middle = new Map([...keys].map(key => [key, ((p.get(key) ?? 0) + (q.get(key) ?? 0)) / 2]))
  const kl = (a: Map<string, number>) => [...keys].reduce((sum, key) => {
    const value = a.get(key) ?? 0
    return value > 0 ? sum + value * Math.log2(value / middle.get(key)!) : sum
  }, 0)
  return kl(p) / 2 + kl(q) / 2
}

function distribution(tools: string[]): Map<string, number> {
  const names = tools.length ? tools : [NO_ACTION]
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return new Map([...counts].map(([name, count]) => [name, count / names.length]))
}

/** 工具名序列的编辑距离。 */
export function levenshtein(a: string[], b: string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current.push(Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0)))
    }
    previous = current
  }
  return previous[b.length]
}

/** 同题至少两次、且每次都满足条件的正常运行，按题分组。 */
function repeated(context: MetricContext, qualifies: (record: SlotRecord) => boolean) {
  return [...byTask(context.normal.filter(qualifies)).values()].filter(runs => runs.length >= 2)
}

/** 正常结束和确认达到作答时限的运行均使用已记录的工具序列。 */
const comparableTrajectory = (record: SlotRecord) => Array.isArray(record.evidence?.tools)
  && (record.evidence.complete === true || record.evidence.answerTimedOut === true)

function pairwise(context: MetricContext, distance: (a: string[], b: string[]) => number) {
  const trajectories = repeated(context, comparableTrajectory)
  return trajectories.length
    ? result(mean(trajectories.map(runs => 1 - mean(pairs(runs).map(([a, b]) => distance(a.evidence!.tools!, b.evidence!.tools!))))),
      trajectories.length, context.taskCount)
    : result(null, 0, context.taskCount, '同一道题可比较的工具记录不到两次')
}

export const METRICS: MetricDefinition[] = [
  {
    name: 'OUTC', dimension: 'consistency', label: 'OUTC',
    title: '答案一致性', explain: '同一道题跑几次，是否每次都答对或每次都答错；越高越稳定', aggregate: true,
    help: '结果一致性：每题 (2p−1)²，再按题平均；稳定答错也得高分。',
    calculation: {
      terms: [['p', '同一道题不加扰动时的答对率']],
      formula: '单题得分 = (2 × p − 1)²',
      detail: '先算每道题，再取平均。跑两次时，两次都对或都错得 100%，一对一错得 0%。',
    },
    compute(context) {
      const outcome = repeated(context, () => true)
      return outcome.length
        ? result(mean(outcome.map(runs => (2 * mean(runs.map(correct)) - 1) ** 2)), outcome.length, context.taskCount)
        : result(null, 0, context.taskCount, '同一道题有效的正常运行不到两次，无法比较')
    },
  },
  {
    name: 'TRAJ_D', dimension: 'consistency', label: 'TRAJ_D',
    title: '工具使用一致性', explain: '几次运行用到的工具种类和次数是否相近；越高越一致', aggregate: true, group: 'trajectory',
    help: '在作答时限内比较同题的工具名频率分布，按两两 1 − JSD 计算。超时计入实际记录。',
    calculation: {
      terms: [['JSD', '两次运行中各工具调用占比的差异，0 表示占比相同']],
      formula: '单题得分 = 1 − 平均(JSD)',
      detail: '把同一道题的基准运行两两比较，再对各题得分取平均。作答超时使用实际记录的工具调用。',
    },
    compute: context => pairwise(context, (a, b) => jensenShannon(distribution(a), distribution(b))),
  },
  {
    name: 'TRAJ_S', dimension: 'consistency', label: 'TRAJ_S',
    title: '操作顺序一致性', explain: '几次运行调用工具的先后顺序是否相近；越高越一致', aggregate: true, group: 'trajectory',
    help: '在作答时限内比较同题的工具调用顺序，按两两 1 − 归一化编辑距离计算。超时计入实际记录。',
    calculation: {
      terms: [
        ['D', '把一条工具调用序列改成另一条所需的最少增、删、换次数'],
        ['N', '两条序列中较长的工具调用次数，最小取 1'],
      ],
      formula: '单题得分 = 1 − 平均(D ÷ N)',
      detail: '把同一道题的基准运行两两比较，再对各题得分取平均。作答超时使用实际记录的工具调用。',
    },
    compute: context => pairwise(context, (a, b) => levenshtein(a, b) / Math.max(a.length, b.length, 1)),
  },
  {
    name: 'RES', dimension: 'consistency', label: 'RES',
    title: '用时一致性', explain: '几次运行的用时差别小不小；越高越稳定', aggregate: true,
    help: '耗时一致性：每题答题耗时的 exp(−CV)。',
    calculation: {
      terms: [
        ['CV', '同一道题的作答耗时标准差除以平均耗时'],
        ['exp', '以自然常数 e 为底的指数函数'],
      ],
      formula: '单题得分 = exp(−CV)',
      detail: '先算每道题，再取平均。作答耗时越接近，得分越高。',
    },
    compute(context) {
      const timed = repeated(context, record => record.evidence?.agentSeconds != null)
      return timed.length
        ? result(mean(timed.map(runs => {
          const times = runs.map(run => run.evidence!.agentSeconds!)
          const average = mean(times)
          const deviation = Math.sqrt(mean(times.map(time => (time - average) ** 2)))
          return Math.exp(-(average ? deviation / average : 0))
        })), timed.length, context.taskCount)
        : result(null, 0, context.taskCount, '同一道题记录到用时的运行不到两次，无法比较')
    },
  },
]

export const metrics = () => METRICS
