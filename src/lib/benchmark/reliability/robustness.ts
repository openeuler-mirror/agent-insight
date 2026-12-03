// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// 鲁棒性：不手写指标。冻结配置中的每个扰动大类自动成为一个指标，值为该类各有效小类的 r 按有效题数加权；
// 新增扰动大类只需在客户端扰动注册表中登记，平台不需要改代码。
import type { FrozenReliabilityConfig } from '../../../../packages/benchmark-protocol/src/contracts'
import { result, type MetricDefinition } from './base'
import { ROBUSTNESS_FORMULA } from './dimensions'

/** 选中和未选中的扰动大类共用同一份得分说明。 */
export const ROBUSTNESS_CLASS_CALCULATION: NonNullable<MetricDefinition['calculation']> = {
  terms: [
    ['A', '同一组可比较题在该小类扰动下的平均答对率'],
    ['B', '这组题不加扰动时的平均答对率'],
    ['r', '该小类扰动下保留的正常表现比例'],
    ['n', '该小类可比较的题数'],
  ],
  formula: `小类：${ROBUSTNESS_FORMULA}\n大类得分 = 合计(r × n) ÷ 合计(n)`,
  detail: '只纳入确认扰动已生效且评分有效的运行。基准答对率为 0 的小类无法比较。',
}

function classMetric(klass: string): MetricDefinition {
  return {
    name: klass, dimension: 'robustness', label: klass, aggregate: true,
    title: klass, explain: '受到这类干扰后，还能保持多少正常表现；越高越不受影响',
    help: `${klass} 大类扰动的严格保留率：该类各小类的 r = min(1, A/B)，按合格题数加权。`,
    calculation: ROBUSTNESS_CLASS_CALCULATION,
    compute(context) {
      const mine = context.conditions.filter(item => item.class === klass)
      const candidates = new Set(context.records.filter(record => context.config.conditions[record.condition] === klass)
        .map(record => record.datasetCaseId)).size
      const valid = mine.filter(item => item.ratio !== null)
      if (!valid.length) {
        const reasons = [...new Set(mine.map(item => item.reason).filter(Boolean))].sort()
        return result(null, 0, candidates, reasons.length ? reasons.join('；') : '未运行该类扰动')
      }
      const weight = valid.reduce((sum, item) => sum + item.tasks, 0)
      return result(valid.reduce((sum, item) => sum + item.tasks * item.ratio!, 0) / weight, weight, candidates)
    },
  }
}

/** 按冻结配置中选中的大类生成指标，顺序与配置一致。 */
export const metrics = (config: FrozenReliabilityConfig) => config.classes.map(classMetric)
