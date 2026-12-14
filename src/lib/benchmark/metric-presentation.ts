// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import { benchmarkPresentationText } from './presentation'
import { VERDICT_LABELS, type EvalVerdict } from '@/lib/evaluators/eval-output'

const BENCHMARK_EVALUATION_STATUS_LABELS: Record<string, string> = {
  done: '已评测', pending: '待评测', running: '评测中…', failed: '评分失败', skipped: '已跳过', cancelled: '已取消',
}

export function benchmarkEvaluatorOutcome(row: { status: string; verdict: EvalVerdict | null; score: number | null }) {
  const completed = row.status === 'done'
  const verdict = completed ? row.verdict : null
  const label = verdict === 'pass' ? '通过' : verdict === 'fail' ? '未通过'
    : verdict ? VERDICT_LABELS[verdict] : BENCHMARK_EVALUATION_STATUS_LABELS[row.status] || '状态暂不可用'
  return { label, verdict, score: completed ? row.score : null }
}

export type MetricDefinition = {
  label: string
  format?: 'number' | 'boolean' | 'percentage'
  trueValue?: number | boolean
  falseValue?: number | boolean
  trueLabel?: string
  falseLabel?: string
  unit?: string
  scale?: number
  precision?: number
}
export type MetricDefinitions = Record<string, MetricDefinition>

export function parseMetricDefinitions(value: unknown): MetricDefinitions {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('metrics 必须是指标定义表')
  const allowed = new Set(['label', 'format', 'trueValue', 'falseValue', 'trueLabel', 'falseLabel', 'unit', 'scale', 'precision'])
  for (const definition of Object.values(value)) {
    if (!definition || typeof definition !== 'object' || Array.isArray(definition)) throw new Error('指标定义必须是表')
    const d = definition as MetricDefinition
    if (Object.keys(d).some(key => !allowed.has(key)) || typeof d.label !== 'string' || !d.label.trim()) throw new Error('指标定义需要 label，且只能包含支持的显示字段')
    if (d.format !== undefined && !['number', 'boolean', 'percentage'].includes(d.format)) throw new Error('不支持的指标显示格式')
    for (const key of ['trueLabel', 'falseLabel', 'unit'] as const) {
      if (d[key] !== undefined && typeof d[key] !== 'string') throw new Error('指标标签和单位必须为字符串')
    }
    for (const key of ['trueValue', 'falseValue'] as const) {
      if (d[key] !== undefined && !(typeof d[key] === 'boolean' || typeof d[key] === 'number' && Number.isFinite(d[key]))) throw new Error('判定值必须为有限数值或布尔值')
    }
    if (d.format === 'boolean' && (d.trueValue === undefined || d.falseValue === undefined || d.trueValue === d.falseValue)) throw new Error('判定指标需要不同的 trueValue 和 falseValue')
    if (d.scale !== undefined && (typeof d.scale !== 'number' || !Number.isFinite(d.scale))) throw new Error('scale 必须为有限数值')
    if (d.precision !== undefined && (!Number.isInteger(d.precision) || d.precision < 0 || d.precision > 20)) throw new Error('precision 必须在 0 到 20 之间')
  }
  return value as MetricDefinitions
}

export function presentHarborMetrics(
  metrics: Record<string, unknown> | undefined,
  definitions: MetricDefinitions | undefined,
  options: { primary?: { key: string; value: unknown } | null; score?: number | null } = {},
) {
  const entries = Object.entries(metrics || {})
  if (!entries.length && options.primary) entries.push([options.primary.key, options.primary.value])
  return entries.filter(([key]) => key !== 'reward' || options.score == null).map(([key, raw]) => {
    const d = definitions?.[key]
    let text: string
    if (d?.format === 'boolean' && raw === d.trueValue) text = d.trueLabel || '通过'
    else if (d?.format === 'boolean' && raw === d.falseValue) text = d.falseLabel || '未通过'
    else text = benchmarkPresentationText(typeof raw === 'number' ? raw * (d?.scale ?? 1) : raw, {
      format: d?.format === 'percentage' ? 'percentage' : 'plain', unit: d?.unit, precision: d?.precision,
    })
    return { key, label: d?.label || key, text, raw: typeof raw === 'string' ? raw : JSON.stringify(raw) ?? '—' }
  })
}
