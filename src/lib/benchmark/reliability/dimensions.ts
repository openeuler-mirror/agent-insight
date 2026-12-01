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
  /** 一句话的通俗说明，结果页一直显示。 */
  explain: string
  /** 计算口径，结果页悬浮显示。 */
  help: string
}

export const DIMENSIONS: DimensionDefinition[] = [
  {
    key: 'consistency', label: '一致性', symbol: 'C·AGG', score: 'C_AGG', short: 'C', inReliability: true, listed: true,
    explain: '同一道题重复跑几次，答案、做法和用时是否稳定。越高越稳定。',
    help: '一致性 C·AGG = M(OUTC, M(TRAJ_D, TRAJ_S), RES)：同题正常重复是否稳定。',
  },
  {
    key: 'robustness', label: '鲁棒性', symbol: 'R·AGG', score: 'R_AGG', short: 'R', inReliability: true, listed: true,
    explain: '工具出错或结果换了格式时，Agent 还能保住多少正常水平。越高越不受干扰。',
    help: '鲁棒性 R·AGG = 各扰动大类分数的可用值平均：只计严格证据的扰动运行，每个小类 r = min(1, A/B)。',
  },
  {
    key: 'diagnostic', label: '诊断', symbol: null, score: null, short: null, inReliability: false, listed: false,
    explain: '辅助参考的统计，不计入可靠性。',
    help: '诊断指标只作参考，不进入任何汇总。',
  },
]

export const RELIABILITY_EXPLAIN = '一致性和鲁棒性的平均分，越高说明 Agent 越可靠。'
export const ACCURACY_EXPLAIN = '所有有效运行中答对的比例。它单独展示，不计入可靠性。'
export const RELIABILITY_HELP = '总体可靠性 = 各维度分数（一致性、鲁棒性）的可用值平均；缺少的维度不补 0，只用有数据的维度计算。'
export const ACCURACY_HELP = '正确率 = 答对的已接纳运行 / 已接纳运行（正常与扰动），单独展示，不计入可靠性。'
