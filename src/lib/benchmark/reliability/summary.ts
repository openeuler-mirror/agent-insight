// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// 按注册表汇总：指标 → 维度分数 → 总体可靠性，全部使用可用值平均。
//
// 新增指标：在对应维度文件的 METRICS 中加一项；新增维度：在 dimensions.ts 中登记，再把新维度文件加入 PROVIDERS。
// 汇总、结果页和接口的通用结构都从注册表生成，不需要改动这里的逻辑。
import type { FrozenReliabilityConfig } from '../../../../packages/benchmark-protocol/src/contracts'
import { availableMean, byTask, correct, mean, result, type ConditionSummary, type MetricContext, type MetricDefinition,
  type MetricProvider, type MetricValue, type SlotRecord } from './base'
import { conditionSummary } from './conditions'
import * as consistency from './consistency'
import { DIMENSIONS, type DimensionDefinition } from './dimensions'
import * as diagnostics from './diagnostics'
import * as robustness from './robustness'

/** 各维度文件提供的指标，顺序即结果页的展示顺序。 */
const PROVIDERS: MetricProvider[] = [consistency.metrics, robustness.metrics, diagnostics.metrics]

export type MetricSummary = MetricValue
  & Pick<MetricDefinition, 'name' | 'label' | 'title' | 'explain' | 'help' | 'calculation' | 'aggregate'>
  & { group: string | null }

export type DimensionSummary = Pick<DimensionDefinition, 'key' | 'label' | 'symbol' | 'explain' | 'help' | 'inReliability' | 'listed'> & {
  /** 维度分数，指标名为 DimensionDefinition.score；没有维度分数时为 null。 */
  score: (MetricValue & { name: string }) | null
  metrics: MetricSummary[]
}

export type ReliabilitySummary = {
  config: FrozenReliabilityConfig
  /** byCondition 为各条件的正确率；runs 为各条件有效运行中答对的次数与总次数，结果页按条件显示“是否答对”。 */
  accuracy: {
    overall: number | null; byCondition: Record<string, number | null>; runs: Record<string, { correct: number; total: number }>
    /** 基准运行按第几次拆开：第 1 次为基准运行，第 2 次起为基准复测。 */
    baselineRuns: { repeat: number; correct: number; total: number }[]
  }
  /** 按维度注册表生成的全部指标，结果页与新接入方读取这里。 */
  dimensions: DimensionSummary[]
  reliability: { value: number | null; usedDimensions: string[]; partial: boolean }
  conditions: ConditionSummary[]
  /** @deprecated 兼容旧接口：一致性各指标与 C_AGG，按名称索引。改读 dimensions。 */
  consistency: Record<string, MetricValue>
  /** @deprecated 兼容旧接口：各扰动大类与 R_AGG，按名称索引。改读 dimensions。 */
  robustness: Record<string, MetricValue>
  /** @deprecated 兼容旧接口：诊断指标。改读 dimensions。 */
  diagnostics: { pairwiseAgreement: MetricValue; allRepeatsCorrect: MetricValue }
}

function context(config: FrozenReliabilityConfig, records: SlotRecord[]): MetricContext {
  const normal = records.filter(record => record.condition === 'normal' && record.accepted)
  const normalByTask = byTask(normal)
  return {
    config, records, normal, normalByTask,
    accepted: records.filter(record => record.accepted),
    taskCount: new Set(records.filter(record => record.condition === 'normal').map(record => record.datasetCaseId)).size,
    conditions: Object.entries(config.conditions)
      .map(([name, klass]) => conditionSummary(name, klass, records.filter(record => record.condition === name), normalByTask)),
  }
}

/** 维度分数：aggregate 指标中同 group 的先取可用值平均，再对各项取可用值平均。 */
function dimensionScore(dimension: DimensionDefinition, metrics: MetricSummary[]): DimensionSummary['score'] {
  if (!dimension.score) return null
  const counted = metrics.filter(metric => metric.aggregate)
  const groups = new Map<string, (number | null)[]>()
  for (const metric of counted) {
    const key = metric.group ?? metric.name
    groups.set(key, [...groups.get(key) ?? [], metric.value])
  }
  const value = availableMean([...groups.values()].map(availableMean))
  const observed = counted.filter(metric => metric.value !== null).length
  return { name: dimension.score, ...result(value, observed, counted.length, `${dimension.label}指标均无可用值`) }
}

/**
 * 计算一个可靠性评测的全部指标。
 *
 * @param config 创建时冻结的可靠性配置（决定条件、大类与顺序）。
 * @param records 每个运行槽位最新一次 Run 的结果与证据。
 */
export function reliabilitySummary(config: FrozenReliabilityConfig, records: SlotRecord[]): ReliabilitySummary {
  const data = context(config, records)
  const definitions: MetricDefinition[] = PROVIDERS.flatMap(provider => provider(config))
  const unknown = definitions.filter(metric => !DIMENSIONS.some(dimension => dimension.key === metric.dimension))
  if (unknown.length) throw new Error(`Reliability metric in an unregistered dimension: ${unknown.map(item => item.name).join(', ')}`)

  const dimensions: DimensionSummary[] = DIMENSIONS.map(dimension => {
    const metrics = definitions.filter(metric => metric.dimension === dimension.key).map(metric => ({
      name: metric.name, label: metric.label, title: metric.title, explain: metric.explain, help: metric.help,
      calculation: metric.calculation, aggregate: metric.aggregate, group: metric.group ?? null,
      ...metric.compute(data),
    }))
    const { key, label, symbol, explain, help, inReliability, listed } = dimension
    return { key, label, symbol, explain, help, inReliability, listed, score: dimensionScore(dimension, metrics), metrics }
  })

  const counted = dimensions.filter(dimension => dimension.inReliability && dimension.score)
  const usedDimensions = counted.filter(dimension => dimension.score!.value !== null)
    .map(dimension => DIMENSIONS.find(item => item.key === dimension.key)!.short ?? dimension.key)
  const byName = (key: string) => {
    const dimension = dimensions.find(item => item.key === key)
    return Object.fromEntries([...dimension?.metrics ?? [], ...(dimension?.score ? [dimension.score] : [])]
      .map(({ name, value, observed, required, reason }) => [name, { value, observed, required, reason }]))
  }
  const diagnosticValues = byName('diagnostic')
  const displayConfig = { ...config } as FrozenReliabilityConfig & { confidenceInstruction?: string }
  delete displayConfig.confidenceInstruction
  return {
    config: displayConfig,
    accuracy: {
      overall: data.accepted.length ? mean(data.accepted.map(correct)) : null,
      byCondition: Object.fromEntries(['normal', ...Object.keys(config.conditions)].map(name => {
        const runs = data.accepted.filter(record => record.condition === name)
        return [name, runs.length ? mean(runs.map(correct)) : null]
      })),
      runs: Object.fromEntries(['normal', ...Object.keys(config.conditions)].map(name => {
        const runs = data.accepted.filter(record => record.condition === name)
        return [name, { correct: runs.filter(record => correct(record) === 1).length, total: runs.length }]
      })),
      baselineRuns: [...new Set(records.filter(record => record.condition === 'normal').map(record => record.repeat))].sort((a, b) => a - b)
        .map(repeat => {
          const runs = data.normal.filter(record => record.repeat === repeat)
          return { repeat, correct: runs.filter(record => correct(record) === 1).length, total: runs.length }
        }),
    },
    dimensions,
    reliability: {
      value: availableMean(counted.map(dimension => dimension.score!.value)),
      usedDimensions,
      partial: usedDimensions.length > 0 && usedDimensions.length < counted.length,
    },
    conditions: data.conditions,
    consistency: byName('consistency'),
    robustness: byName('robustness'),
    diagnostics: { pairwiseAgreement: diagnosticValues.PAIR_AGREEMENT, allRepeatsCorrect: diagnosticValues.ALL_REPEATS_CORRECT },
  }
}
