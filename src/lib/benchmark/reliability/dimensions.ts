// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// 维度注册表：维度只在这里定义一次。汇总与结果页都遍历它，不写死维度名单。
// 维度分数 = 该维度中 aggregate 指标的可用值平均（同 group 先平均）；
// 总体可靠性 = 所有 inReliability 维度分数的可用值平均。数组顺序即结果页的展示顺序。

export type DimensionDefinition = {
  key: string
  /** 结果页中文名。 */
  label: string
  /** 维度分数的符号与输出中的指标名；为 null 时没有维度分数（如诊断）。 */
  symbol: string | null
  score: string | null
  /** 总体可靠性中使用的简写，如 C、R。 */
  short: string | null
  /** 维度分数是否进入总体可靠性。 */
  inReliability: boolean
  /** 是否在结果页的“各项指标”中列出各指标。 */
  listed: boolean
  /** 供结果页悬浮说明使用的通俗解释。 */
  explain: string
  /** 计算口径，结果页悬浮显示。 */
  help: string
}

export const DIMENSIONS: DimensionDefinition[] = [
  {
    key: 'consistency', label: '一致性', symbol: 'C·AGG', score: 'C_AGG', short: 'C', inReliability: true, listed: true,
    explain: '同一道题不加扰动多跑几次，看看表现是否稳定',
    help: '先把工具使用一致性和操作顺序一致性取平均，得到操作过程的一致性。再与答案一致性和用时一致性一起取平均。',
  },
  {
    key: 'robustness', label: '鲁棒性', symbol: 'R·AGG', score: 'R_AGG', short: 'R', inReliability: true, listed: true,
    explain: 'API 执行异常等干扰下还能保持多少正常表现，越高越抗干扰',
    help: '扰动后超过基准时，按 100% 记分。每个大类按可对比的题数汇总各扰动方式，再对有得分的大类取平均。',
  },
  {
    key: 'diagnostic', label: '诊断', symbol: null, score: null, short: null, inReliability: false, listed: false,
    explain: '辅助参考，不计入可靠性',
    help: '诊断指标只作参考，不进入任何汇总。',
  },
]

export const CONSISTENCY_FORMULA = 'C·AGG = M(OUTC, M(TRAJ_D, TRAJ_S), RES)'
export const ROBUSTNESS_FORMULA = 'r = min(1, A/B)'

export const RELIABILITY_EXPLAIN = '重复执行评测集任务，并在部分运行中加入扰动，衡量 Agent 的表现有多稳定。'
export const RELIABILITY_HELP = '总体可靠性 = 一致性和鲁棒性分数的平均值。'
