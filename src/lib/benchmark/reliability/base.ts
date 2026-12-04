// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// 可靠性指标的公共部分：输入记录、指标值、指标定义与计算上下文，以及各维度共用的小工具。
import type { FrozenReliabilityConfig, ReliabilityEvidence } from '../../../../packages/benchmark-protocol/src/contracts'

/** 一个运行槽位最新一次 Run 的结果与证据。 */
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

/** 一个指标的值：不可计算时 value 为 null 并写明原因；observed / required 为实际与本可用到的单位数。 */
export type MetricValue = { value: number | null; observed: number; required: number; reason: string | null }

export type ExclusionReason = 'pending' | 'not_accepted' | 'hook_failed' | 'not_applied' | 'feedback_unconfirmed'

/** 一个扰动条件的明细：计入数、正确率、正常基线 B、扰动后 A 与保留率 r。 */
export type ConditionSummary = {
  name: string
  class: string | null
  slots: number
  accepted: number
  accuracy: number | null
  counted: number
  /** 计入的扰动运行中答对的次数。 */
  countedCorrect: number
  excluded: Record<ExclusionReason, number>
  tasks: number
  baseline: number | null
  perturbed: number | null
  ratio: number | null
  reason: string | null
}

/** 计算指标时可用的数据，每个实验构造一次。 */
export type MetricContext = {
  config: FrozenReliabilityConfig
  /** 全部槽位。 */
  records: SlotRecord[]
  /** 已接纳的全部槽位。 */
  accepted: SlotRecord[]
  /** 已接纳的基准运行槽位。 */
  normal: SlotRecord[]
  /** 已接纳的基准运行，按题分组。 */
  normalByTask: Map<string, SlotRecord[]>
  /** 有正常槽位的题目数（不论是否接纳），一致性与诊断指标的 required。 */
  taskCount: number
  /** 每个扰动条件的明细。 */
  conditions: ConditionSummary[]
}

/** 表格悬浮提示依次显示符号的中文含义、公式和补充说明。 */
type MetricCalculation = {
  terms: readonly (readonly [symbol: string, meaning: string])[]
  formula: string
  detail: string
}

/**
 * 一个指标的登记项。
 *
 * - `dimension`：所属维度，`dimensions.ts` 中的 key；
 * - `aggregate`：是否进入维度分数；为 false 时仅作参考；
 * - `group`：同组指标先取可用值平均，再作为一项进入维度分数（如 TRAJ_D、TRAJ_S）；
 * - `title`、`explain`：结果页给非专业读者看的名称和一句话说明；
 * - `help`：结果页悬浮说明的计算口径。
 */
export type MetricDefinition = {
  name: string
  dimension: string
  label: string
  /** 结果页显示的通俗名称，如"答案一致性"。 */
  title: string
  /** 一句话的通俗说明，结果页一直显示。 */
  explain: string
  /** 计算口径，结果页悬浮显示。 */
  help: string
  calculation?: MetricCalculation
  aggregate: boolean
  group?: string
  compute: (context: MetricContext) => MetricValue
}

/** 一个维度文件提供的指标；鲁棒性等维度按冻结配置生成。 */
export type MetricProvider = (config: FrozenReliabilityConfig) => MetricDefinition[]

export const result = (value: number | null, observed: number, required: number, reason: string | null = null): MetricValue =>
  ({ value, observed, required, reason: value === null ? reason : null })

/** 可用值平均：缺失跳过，真实的 0 参与。 */
export function availableMean(values: (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null)
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null
}

export function byTask(records: SlotRecord[]) {
  const groups = new Map<string, SlotRecord[]>()
  for (const record of records) groups.set(record.datasetCaseId, [...groups.get(record.datasetCaseId) ?? [], record])
  return groups
}

export const correct = (record: SlotRecord) => (record.correct ? 1 : 0)
export const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

export function pairs<T>(items: T[]): [T, T][] {
  const out: [T, T][] = []
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) out.push([items[i], items[j]])
  return out
}
