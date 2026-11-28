// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// Harbor 可靠性评测的扰动目录。唯一来源是客户端包里的 Python 注册表
// （services/harbor/reliability），经 `benchmark.py reliability-catalog` 读取；
// 平台只负责展示、按大类展开默认小类和冻结，不另维护一份条件列表。
import type { FrozenReliabilityConfig, ReliabilityClass } from '../../../packages/benchmark-protocol/src/contracts'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { harborCommand } from './harbor-command'

export type ReliabilityCatalog = {
  version: string
  classes: { key: ReliabilityClass; label: string; defaults: string[] }[]
  conditions: { name: string; class: ReliabilityClass; hook: string; summary: string }[]
  defaults: { baselineRepeats: number; perturbedRepeats: number; perturbTools: string[]; maxInjections: number }
}

let cached: Promise<ReliabilityCatalog> | null = null

/** 读取（并在进程内缓存）客户端包的扰动目录。 */
export function loadReliabilityCatalog(read: () => Promise<unknown> = () => harborCommand(['reliability-catalog'])) {
  cached ??= read().then(value => {
    const catalog = value as ReliabilityCatalog
    if (typeof catalog?.version !== 'string' || !Array.isArray(catalog.classes) || !catalog.classes.length) {
      throw new Error('可靠性扰动目录格式不正确')
    }
    return catalog
  }).catch((error: unknown) => {
    cached = null
    throw new BenchmarkProtocolError('RELIABILITY_CATALOG_UNAVAILABLE',
      `无法读取可靠性扰动目录：${error instanceof Error ? error.message : String(error)}`, 503)
  })
  return cached
}

/** 测试用：清空进程内缓存。 */
export function resetReliabilityCatalogCache() {
  cached = null
}

/**
 * 冻结所选扰动小类与运行参数。只传大类的旧请求沿用目录中的默认小类。
 */
export function freezeReliabilityConfig(catalog: ReliabilityCatalog, classes: unknown, subtypes?: unknown): FrozenReliabilityConfig {
  const keys = Array.isArray(classes) ? classes.map(String) : []
  const known = new Map(catalog.classes.map(item => [item.key, item]))
  if (!keys.length || new Set(keys).size !== keys.length || keys.some(key => !known.has(key as ReliabilityClass))) {
    throw new BenchmarkProtocolError('RELIABILITY_CLASS_INVALID', '请至少选择一个有效的扰动大类', 400)
  }
  // 按目录顺序冻结，保证同样的选择得到同样的配置与槽位顺序。
  const selected = catalog.classes.filter(item => keys.includes(item.key))
  const conditions: Record<string, ReliabilityClass> = {}
  if (subtypes === undefined) {
    for (const item of selected) for (const name of item.defaults) conditions[name] = item.key
  } else {
    const available = new Map(catalog.conditions.map(item => [item.name, item.class]))
    if (!Array.isArray(subtypes) || new Set(subtypes).size !== subtypes.length
      || subtypes.some(name => typeof name !== 'string' || !keys.includes(available.get(name) ?? ''))) {
      throw new BenchmarkProtocolError('RELIABILITY_CONDITION_INVALID', '请选择已启用大类中的有效扰动小类', 400)
    }
    const chosen = new Set(subtypes)
    for (const item of selected) {
      const names = [...new Set([...item.defaults, ...available.keys()])]
        .filter(name => chosen.has(name) && available.get(name) === item.key)
      if (!names.length) {
        throw new BenchmarkProtocolError('RELIABILITY_CONDITION_INVALID', '每个已启用的扰动大类至少选择一个小类', 400)
      }
      for (const name of names) conditions[name] = item.key
    }
  }
  return {
    catalogVersion: catalog.version,
    classes: selected.map(item => item.key),
    conditions,
    baselineRepeats: catalog.defaults.baselineRepeats,
    perturbedRepeats: catalog.defaults.perturbedRepeats,
    perturbTools: [...catalog.defaults.perturbTools],
    maxInjections: catalog.defaults.maxInjections,
  }
}

/**
 * 一个可靠性用例派题时交给客户端的请求（`dispatch-bundle --reliability`）。
 * 非可靠性用例返回 null；有条件却缺少冻结配置时抛出 RELIABILITY_CONFIG_MISSING。
 */
export function reliabilityRunRequest(frozen: FrozenReliabilityConfig | undefined, condition: string | null) {
  if (!condition) return null
  if (!frozen) throw new BenchmarkProtocolError('RELIABILITY_CONFIG_MISSING', '可靠性用例缺少冻结的扰动配置')
  if (condition !== 'normal' && !(condition in frozen.conditions)) {
    throw new BenchmarkProtocolError('RELIABILITY_CONFIG_MISSING', `条件 ${condition} 不在冻结的扰动配置中`)
  }
  return { condition, perturbTools: frozen.perturbTools, maxInjections: frozen.maxInjections }
}

/** 平台单次运行上限里，为准备容器与 Agent 预留的时间（秒）。 */
export const RELIABILITY_PREPARATION_SECONDS = 120

export type TaskBudget = { agent: number | null; verifier: number }

/** 读取题目 task.toml 声明的作答与评分预算（客户端包 `benchmark.py task-budgets`）。 */
export function readTaskBudgets(datasetVersion: string, tasks: string[]): Promise<Record<string, TaskBudget>> {
  return harborCommand(['task-budgets', '--dataset-version', datasetVersion, ...tasks.flatMap(task => ['--task', task])])
}

/**
 * 平台单次运行上限的最小值：上限掐断的是整个 Harbor trial（准备、作答、评分），
 * 至少要容纳最大的“作答预算 + 评分预算”再加准备时间，否则 Agent 尚未超时、评分尚未完成就被平台作废。
 * 未声明作答预算的题目只计评分预算（Harbor 不为其计时）。
 */
export function reliabilityMinimumTimeout(budgets: Record<string, TaskBudget>): number {
  const longest = Math.max(0, ...Object.values(budgets).map(budget => (budget.agent ?? 0) + budget.verifier))
  return Math.ceil(longest + RELIABILITY_PREPARATION_SECONDS)
}

/** 一个运行槽位：数据集用例 × 条件 × 第几次重复。 */
export type ReliabilitySlot = { condition: string; repeat: number }

/** 每道题的槽位，顺序为：正常各次，再按冻结的大类与小类顺序。 */
export function reliabilitySlots(config: FrozenReliabilityConfig): ReliabilitySlot[] {
  const slots: ReliabilitySlot[] = []
  for (let repeat = 1; repeat <= config.baselineRepeats; repeat++) slots.push({ condition: 'normal', repeat })
  for (const condition of Object.keys(config.conditions)) {
    for (let repeat = 1; repeat <= config.perturbedRepeats; repeat++) slots.push({ condition, repeat })
  }
  return slots
}
