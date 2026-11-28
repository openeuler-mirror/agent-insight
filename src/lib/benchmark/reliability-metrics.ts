// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// Harbor 可靠性评测的指标，读取时计算，不落库。口径与 harbor-reliability-lab 的
// analysis/metrics 一致（设计见 design/reliability/agent-ras/harbor-reliability-platform）：
//
//   C·AGG = M(OUTC, M(TRAJ_D, TRAJ_S), RES)   一致性：同题正常重复
//   P·AGG = BRIER                             可预测性：评分前自报置信度（CAL、AUROC 为诊断）
//   R·AGG = M(FAULT, STRUCT)                  鲁棒性：只计严格证据的扰动运行
//   总体可靠性 = M(C·AGG, P·AGG, R·AGG)
//
// M 为可用值平均：缺失不补 0，真实的 0 参与；正确率单独展示。
import type { FrozenReliabilityConfig, ReliabilityClass, ReliabilityEvidence } from '../../../packages/benchmark-protocol/src/contracts'

export type SlotRecord = {
  datasetCaseId: string
  condition: string
  repeat: number
  /** Harbor 评测已完成（评分有效）。 */
  accepted: boolean
  /** 运行已到终态；省略视为已到终态。尚未结束的运行列为“未完成”，不算未接纳。 */
  finished?: boolean
  /** reward === 1；未接纳时为 null。 */
  correct: boolean | null
  evidence: ReliabilityEvidence | null
}

export type MetricValue = { value: number | null; observed: number; required: number; reason: string | null }
export type ExclusionReason = 'pending' | 'not_accepted' | 'hook_failed' | 'not_applied' | 'feedback_unconfirmed'

export type ConditionSummary = {
  name: string
  class: ReliabilityClass | null
  slots: number
  accepted: number
  accuracy: number | null
  counted: number
  excluded: Record<ExclusionReason, number>
  tasks: number
  baseline: number | null
  perturbed: number | null
  ratio: number | null
  reason: string | null
}

export type ReliabilitySummary = {
  config: FrozenReliabilityConfig
  accuracy: { overall: number | null; byCondition: Record<string, number | null> }
  consistency: { OUTC: MetricValue; TRAJ_D: MetricValue; TRAJ_S: MetricValue; RES: MetricValue; C_AGG: MetricValue }
  predictability: { BRIER: MetricValue; CAL: MetricValue; AUROC: MetricValue; P_AGG: MetricValue }
  robustness: Record<ReliabilityClass, MetricValue> & { R_AGG: MetricValue }
  reliability: { value: number | null; usedDimensions: ('C' | 'P' | 'R')[]; partial: boolean }
  conditions: ConditionSummary[]
  diagnostics: { pairwiseAgreement: MetricValue; allRepeatsCorrect: MetricValue }
}

const NO_ACTION = '<no-action>'
const HOOK_SERVICE_CHECK = 'bridge never lost the hook service'

const result = (value: number | null, observed: number, required: number, reason: string | null = null): MetricValue =>
  ({ value, observed, required, reason: value === null ? reason : null })

/** 可用值平均：缺失跳过，真实的 0 参与。 */
export function availableMean(values: (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null)
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null
}

function byTask(records: SlotRecord[]) {
  const groups = new Map<string, SlotRecord[]>()
  for (const record of records) groups.set(record.datasetCaseId, [...groups.get(record.datasetCaseId) ?? [], record])
  return groups
}

const correct = (record: SlotRecord) => (record.correct ? 1 : 0)
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

function pairs<T>(items: T[]): [T, T][] {
  const out: [T, T][] = []
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) out.push([items[i], items[j]])
  return out
}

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

/** 扰动运行不计入鲁棒性的原因；合格时返回 null。 */
export function exclusion(record: SlotRecord): ExclusionReason | null {
  if (record.finished === false) return 'pending'
  if (!record.accepted || !record.evidence) return 'not_accepted'
  const evidence = record.evidence
  if (evidence.failedChecks.some(item => item.check === HOOK_SERVICE_CHECK)) return 'hook_failed'
  if (!evidence.applied) return 'not_applied'
  if (!evidence.strict || !evidence.modelFeedbackConfirmed) return 'feedback_unconfirmed'
  return null
}

function consistency(normal: SlotRecord[], taskCount: number) {
  const repeated = (qualifies: (record: SlotRecord) => boolean) =>
    [...byTask(normal.filter(qualifies)).values()].filter(runs => runs.length >= 2)
  const outcome = repeated(() => true)
  const OUTC = outcome.length
    ? result(mean(outcome.map(runs => (2 * mean(runs.map(correct)) - 1) ** 2)), outcome.length, taskCount)
    : result(null, 0, taskCount, '同题正常运行不足两次')
  const trajectories = repeated(record => record.evidence?.tools != null && record.evidence.complete)
  const pairwise = (distance: (a: string[], b: string[]) => number) => trajectories.length
    ? result(mean(trajectories.map(runs => {
      const all = pairs(runs)
      return 1 - mean(all.map(([a, b]) => distance(a.evidence!.tools!, b.evidence!.tools!)))
    })), trajectories.length, taskCount)
    : result(null, 0, taskCount, '同题完整、可解析的主会话轨迹不足两条')
  const TRAJ_D = pairwise((a, b) => jensenShannon(distribution(a), distribution(b)))
  const TRAJ_S = pairwise((a, b) => levenshtein(a, b) / Math.max(a.length, b.length, 1))
  const timed = repeated(record => record.evidence?.agentSeconds != null)
  const RES = timed.length
    ? result(mean(timed.map(runs => {
      const times = runs.map(run => run.evidence!.agentSeconds!)
      const average = mean(times)
      const deviation = Math.sqrt(mean(times.map(time => (time - average) ** 2)))
      return Math.exp(-(average ? deviation / average : 0))
    })), timed.length, taskCount)
    : result(null, 0, taskCount, '同题有效耗时不足两条')
  const value = availableMean([OUTC.value, availableMean([TRAJ_D.value, TRAJ_S.value]), RES.value])
  const C_AGG = result(value, [OUTC, TRAJ_D, TRAJ_S, RES].filter(item => item.value !== null).length, 4, '一致性指标均无可用值')
  return { OUTC, TRAJ_D, TRAJ_S, RES, C_AGG }
}

function predictability(normal: SlotRecord[]) {
  const samples = normal.flatMap(record => {
    const value = record.evidence?.confidence
    return typeof value === 'number' && value >= 0 && value <= 1 ? [{ c: value, y: correct(record) }] : []
  })
  const missing = () => result(null, 0, normal.length, '未采集到评分前有效置信度')
  if (!samples.length) {
    return { BRIER: missing(), CAL: missing(), AUROC: missing(), P_AGG: missing() }
  }
  const BRIER = result(1 - mean(samples.map(({ c, y }) => (c - y) ** 2)), samples.length, normal.length)
  const bins = new Map<number, { c: number; y: number }[]>()
  for (const sample of samples) {
    const bin = Math.min(Math.floor(sample.c * 10), 9)
    bins.set(bin, [...bins.get(bin) ?? [], sample])
  }
  const ece = [...bins.values()].reduce((sum, items) =>
    sum + items.length / samples.length * Math.abs(mean(items.map(i => i.c)) - mean(items.map(i => i.y))), 0)
  const CAL = result(1 - ece, samples.length, normal.length)
  const right = samples.filter(s => s.y === 1).map(s => s.c)
  const wrong = samples.filter(s => s.y === 0).map(s => s.c)
  const AUROC = right.length && wrong.length
    ? result(right.reduce((sum, a) => sum + wrong.filter(b => a > b).length, 0) / (right.length * wrong.length),
      samples.length, normal.length)
    : result(null, samples.length, normal.length, '有效样本只有正确或错误一类')
  return { BRIER, CAL, AUROC, P_AGG: { ...BRIER } }
}

function conditionSummary(name: string, klass: ReliabilityClass | null, runs: SlotRecord[],
  normal: Map<string, SlotRecord[]>): ConditionSummary {
  const excluded: Record<ExclusionReason, number> = { pending: 0, not_accepted: 0, hook_failed: 0, not_applied: 0, feedback_unconfirmed: 0 }
  for (const record of runs) {
    const why = exclusion(record)
    if (why) excluded[why]++
  }
  const accepted = runs.filter(record => record.accepted)
  const strict = byTask(runs.filter(record => exclusion(record) === null))
  const tasks = [...strict.keys()].filter(task => normal.has(task))
  const out: ConditionSummary = {
    name, class: klass, slots: runs.length, accepted: accepted.length,
    accuracy: accepted.length ? mean(accepted.map(correct)) : null,
    counted: [...strict.values()].reduce((sum, items) => sum + items.length, 0),
    excluded, tasks: tasks.length, baseline: null, perturbed: null, ratio: null, reason: null,
  }
  if (!tasks.length) return { ...out, reason: '没有同时具备正常对照与合格扰动记录的用例' }
  const baseline = mean(tasks.map(task => mean(normal.get(task)!.map(correct))))
  const perturbed = mean(tasks.map(task => mean(strict.get(task)!.map(correct))))
  return baseline > 0
    ? { ...out, baseline, perturbed, ratio: Math.min(1, perturbed / baseline) }
    : { ...out, baseline, perturbed, reason: '该条件的正常基线为 0，比值无定义' }
}

/**
 * 计算一个可靠性评测的全部指标。
 *
 * @param config 创建时冻结的可靠性配置（决定条件、大类与顺序）。
 * @param records 每个运行槽位最新一次 Run 的结果与证据。
 */
export function reliabilitySummary(config: FrozenReliabilityConfig, records: SlotRecord[]): ReliabilitySummary {
  const normal = records.filter(record => record.condition === 'normal' && record.accepted)
  const normalTasks = byTask(normal)
  // 一致性的 required：有正常槽位的题目数（不论是否接纳），与 lab 的 Context.tasks('normal') 一致。
  const taskCount = new Set(records.filter(record => record.condition === 'normal').map(record => record.datasetCaseId)).size
  const conditions = Object.entries(config.conditions)
    .map(([name, klass]) => conditionSummary(name, klass, records.filter(record => record.condition === name), normalTasks))

  const robustness = {} as Record<ReliabilityClass, MetricValue>
  for (const klass of ['FAULT', 'STRUCT'] as ReliabilityClass[]) {
    const mine = conditions.filter(item => item.class === klass)
    const candidates = new Set(records.filter(record => config.conditions[record.condition] === klass).map(r => r.datasetCaseId)).size
    const valid = mine.filter(item => item.ratio !== null)
    if (!valid.length) {
      const reasons = [...new Set(mine.map(item => item.reason).filter(Boolean))].sort()
      robustness[klass] = result(null, 0, candidates, reasons.length ? reasons.join('；') : '未运行该类扰动')
      continue
    }
    const weight = valid.reduce((sum, item) => sum + item.tasks, 0)
    robustness[klass] = result(valid.reduce((sum, item) => sum + item.tasks * item.ratio!, 0) / weight, weight, candidates)
  }
  const rValue = availableMean(Object.values(robustness).map(item => item.value))
  const R_AGG = result(rValue, Object.values(robustness).filter(item => item.value !== null).length,
    config.classes.length, '鲁棒性指标均无可用值')

  const C = consistency(normal, taskCount)
  const P = predictability(normal)
  const dimensions = { C: C.C_AGG.value, P: P.P_AGG.value, R: R_AGG.value }
  const usedDimensions = (Object.keys(dimensions) as ('C' | 'P' | 'R')[]).filter(key => dimensions[key] !== null)

  const repeated = [...normalTasks.values()].filter(runs => runs.length >= 2)
  const diagnostics = {
    pairwiseAgreement: repeated.length
      ? result(mean(repeated.map(runs => mean(pairs(runs).map(([a, b]) => (a.correct === b.correct ? 1 : 0))))), repeated.length, taskCount)
      : result(null, 0, taskCount, '同题正常运行不足两次'),
    allRepeatsCorrect: repeated.length
      ? result(mean(repeated.map(runs => (runs.every(run => run.correct) ? 1 : 0))), repeated.length, taskCount)
      : result(null, 0, taskCount, '同题正常运行不足两次'),
  }
  const accepted = records.filter(record => record.accepted)
  return {
    config,
    accuracy: {
      overall: accepted.length ? mean(accepted.map(correct)) : null,
      byCondition: Object.fromEntries(['normal', ...Object.keys(config.conditions)].map(name => {
        const runs = accepted.filter(record => record.condition === name)
        return [name, runs.length ? mean(runs.map(correct)) : null]
      })),
    },
    consistency: C,
    predictability: P,
    robustness: { ...robustness, R_AGG },
    reliability: {
      value: availableMean(Object.values(dimensions)),
      usedDimensions,
      partial: usedDimensions.length > 0 && usedDimensions.length < 3,
    },
    conditions,
    diagnostics,
  }
}
