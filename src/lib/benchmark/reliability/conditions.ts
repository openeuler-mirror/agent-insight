// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// 每个扰动条件的明细，以及扰动运行不计入鲁棒性的原因。鲁棒性维度在此基础上汇总。
import { byTask, correct, mean, type ConditionSummary, type ExclusionReason, type SlotRecord } from './base'

const HOOK_SERVICE_CHECK = 'bridge never lost the hook service'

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

/** 单个条件 k：T_k 为既有基准运行又有合格扰动运行的题；B、A 为 T_k 上的宏平均正确率，r = min(1, A/B)。 */
export function conditionSummary(name: string, klass: string | null, runs: SlotRecord[],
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
    countedCorrect: [...strict.values()].reduce((sum, items) => sum + items.filter(record => correct(record) === 1).length, 0),
    excluded, tasks: tasks.length, baseline: null, perturbed: null, ratio: null, reason: null,
  }
  if (!tasks.length) return { ...out, reason: '没有一道题同时有可用的正常运行和扰动运行，无法对比' }
  const baseline = mean(tasks.map(task => mean(normal.get(task)!.map(correct))))
  const perturbed = mean(tasks.map(task => mean(strict.get(task)!.map(correct))))
  return baseline > 0
    ? { ...out, baseline, perturbed, ratio: Math.min(1, perturbed / baseline) }
    : { ...out, baseline, perturbed, reason: '基准运行就没答对，看不出扰动的影响' }
}
