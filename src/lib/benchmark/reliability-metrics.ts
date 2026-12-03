// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// Harbor 可靠性评测的指标，读取时计算，不落库。实现按注册表组织在 ./reliability/：
//
//   base.ts         输入记录、指标值、指标定义与计算上下文
//   dimensions.ts   维度注册表（键、中文名、分数符号、是否进入总体可靠性）
//   consistency.ts  一致性：OUTC、TRAJ_D、TRAJ_S、RES        C·AGG = M(OUTC, M(TRAJ_D, TRAJ_S), RES)
//   robustness.ts   鲁棒性：冻结配置中每个扰动大类一个指标      R·AGG = 各大类的可用值平均
//   diagnostics.ts  诊断指标，不进入汇总
//   conditions.ts   按条件明细与不计入原因
//   summary.ts      通用汇总：同组先平均 → 维度分数 → 总体可靠性 = M(各维度分数)
//
// M 为可用值平均：缺失不补 0，真实的 0 参与；正确率单独展示。
export { availableMean, type ConditionSummary, type ExclusionReason, type MetricDefinition, type MetricValue,
  type SlotRecord } from './reliability/base'
export { exclusion } from './reliability/conditions'
export { ROBUSTNESS_CLASS_CALCULATION } from './reliability/robustness'
export { jensenShannon, levenshtein } from './reliability/consistency'
export { CONSISTENCY_FORMULA, DIMENSIONS, RELIABILITY_EXPLAIN, RELIABILITY_HELP, ROBUSTNESS_FORMULA, type DimensionDefinition } from './reliability/dimensions'
export { reliabilitySummary, type DimensionSummary, type MetricSummary, type ReliabilitySummary } from './reliability/summary'
