/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { benchmarkDiagnostic } from '../../../packages/benchmark-protocol/failure.cjs'
import { benchmarkCaseProgressLabel, benchmarkEvaluationProgressLabel } from './detail-status'
import type { HarborTraceStatus } from '../../../packages/benchmark-protocol/src/executor-contracts'

type TraceDisplayStatus = HarborTraceStatus | 'awaiting_jiuwen'

export type BenchmarkProgressDetails = {
  createdAt: string
  finishedAt: string | null
  execution: { lastProgressAt: string | null; startedAt: string | null; stageStartedAt: string | null; harborTrialStartedAt?: string | null }
  evaluation: {
    stage: string | null
    createdAt: string
    startedAt: string | null
    finishedAt: string | null
    lastProgressAt: string | null
    failureMessage: string | null
  } | null
}

export type BenchmarkProgressInput = {
  runStatus: string
  progressStage: string | null
  workspaceProvider?: string | null
  submissionSource?: string
  evaluationStatus: string | null
  evaluationWaitCode?: string | null
  failure?: { code: string; message: string | null } | null
  progressDetails?: BenchmarkProgressDetails
  harborTraceStatus?: TraceDisplayStatus | null
}

export const harborTraceStatusLabel: Record<TraceDisplayStatus, string> = {
  awaiting_jiuwen: '等待 JiuwenSwarm 会话的原生链路入库',
  queued: '正在准备或上传执行链路',
  accepted: '执行链路已接收，正在入库',
  missing_atif: '该次作答未生成 ATIF 轨迹',
  missing_trace: '该次作答未生成原生链路',
  missing_key: '客户端未配置 Insight 链路上传密钥',
  queue_failed: '客户端未能保存待上传的执行链路',
  conversion_failed: '执行链路转换失败',
  upload_failed: '执行链路上传失败',
}

export function isHarborTracePending(input: { harborTraceStatus?: TraceDisplayStatus | null; progressDetails?: BenchmarkProgressDetails; executionId?: string | null }) {
  const finishedAt = input.progressDetails?.finishedAt
  return !input.executionId && (input.harborTraceStatus === 'awaiting_jiuwen' || input.harborTraceStatus === 'queued' || input.harborTraceStatus === 'accepted')
    && (!finishedAt || Date.now() - Date.parse(finishedAt) < 120_000)
}

export type ProgressStepState = 'done' | 'running' | 'pending' | 'failed' | 'cancelled' | 'skipped' | 'unreached'

const STEPS = ['等待调度', '准备执行环境', '客户端作答与评分', '上传 Trial 结果', '接收结果', '核对结果', '汇总结果']
const EXECUTION_STAGE: Record<string, number> = { preparing: 1, agent_running: 2, collecting: 3, uploading: 3, cleaning: 3 }
const EVALUATION_STAGE: Record<string, number> = {
  downloading_artifacts: 4, preparing_runtime: 4, resolving_image: 4,
  running_harness: 5, collecting_evidence: 5, uploading_evidence: 5, cleaning: 5,
}
const EVALUATION_LABEL: Record<string, string> = {
  downloading_artifacts: '正在下载提交物', preparing_runtime: '正在准备评测环境', resolving_image: '正在准备评测镜像',
  running_harness: '正在运行评测', collecting_evidence: '正在收集评测证据', uploading_evidence: '正在上传评测证据', cleaning: '正在清理评测环境',
}
const ACTIVE_EVALUATION = new Set(['queued', 'dispatch_unknown', 'running_evaluator', 'normalizing'])
const FAILED_EXECUTION = new Set(['execution_failed', 'dispatch_failed', 'blocked'])
const FAILED_EVALUATION = new Set(['failed', 'normalization_failed', 'submission_invalid'])

function timestamp(value: string | null | undefined): number | null {
  const parsed = value ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : null
}

export function progressDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  if (seconds < 60) return `${seconds}秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}分${seconds % 60}秒`
  return `${Math.floor(minutes / 60)}小时${minutes % 60}分`
}

export function benchmarkFailureDisplayMessage(message: string, stage: 'prepare' | 'execution' | 'evaluation' | 'submission'): string {
  const diagnostic = benchmarkDiagnostic(message, stage, null)
  if (diagnostic) return diagnostic.message
  if (!/\bharbor\b|\bHARBOR_[A-Z_]+|Traceback \(most recent call last\)|[\r\n]|(?:^|\s)(?:\/[^\s/]+\/|https?:\/\/)|(?:Authorization|api[_-]?key|password|token)\s*[:=]/i.test(message)) return message
  return {
    prepare: '准备执行环境失败，未收到可展示的具体原因。',
    execution: '作答执行未完成。可重跑本题。',
    evaluation: '评测未完成，可重新运行本题。',
    submission: '提交物无效，无法评分。',
  }[stage]
}

export function benchmarkExecutionProgress(input: BenchmarkProgressInput, now: number) {
  const details = input.progressDetails
  const evaluation = details?.evaluation
  const evaluationStatus = input.evaluationStatus || ''
  const activeEvaluation = ACTIVE_EVALUATION.has(evaluationStatus)
  const inEvaluation = Boolean(evaluationStatus) || ['submitted', 'evaluated', 'evaluation_failed', 'submission_invalid'].includes(input.runStatus)
  const cancelled = input.runStatus === 'cancelled' || evaluationStatus === 'cancelled'
  const submissionInvalid = input.runStatus === 'submission_invalid' || evaluationStatus === 'submission_invalid'
  const failed = !cancelled && !activeEvaluation && (
    FAILED_EXECUTION.has(input.runStatus) || FAILED_EVALUATION.has(evaluationStatus)
    || input.runStatus === 'evaluation_failed' || submissionInvalid
  )
  const completed = !cancelled && !failed && !activeEvaluation
    && (evaluationStatus === 'completed' || input.runStatus === 'evaluated')
  const terminal = cancelled || failed || completed
  const trialStartedAt = details?.execution.harborTrialStartedAt
  let index = 0
  let label = benchmarkCaseProgressLabel(input).replace(/…$/, '')
  if (inEvaluation) {
    index = evaluationStatus === 'normalizing' || evaluationStatus === 'normalization_failed'
      ? 6 : EVALUATION_STAGE[evaluation?.stage || ''] ?? (evaluationStatus === 'running_evaluator' ? 5 : 4)
    label = evaluationStatus === 'running_evaluator'
      ? EVALUATION_LABEL[evaluation?.stage || ''] || '正在核对客户端结果'
      : benchmarkEvaluationProgressLabel(input).replace(/…$/, '')
    if (!evaluationStatus) label = '等待接收客户端结果'
  } else if (input.runStatus === 'running_agent' || FAILED_EXECUTION.has(input.runStatus) || cancelled) {
    index = EXECUTION_STAGE[input.progressStage || ''] ?? 0
  } else {
    index = EXECUTION_STAGE[input.runStatus] ?? 0
    if (input.runStatus === 'preparing') index = 0
  }
  const waitingForHarbor = !terminal && !inEvaluation && trialStartedAt === null && index <= EXECUTION_STAGE.agent_running
  if (waitingForHarbor) { index = 0; label = '等待执行' }
  const harborTrialRunning = !terminal && !inEvaluation && Boolean(trialStartedAt) && index <= EXECUTION_STAGE.agent_running
  if (harborTrialRunning) {
    index = EXECUTION_STAGE.agent_running
    label = 'Trial 执行中'
  }
  if (completed) { index = 6; label = '已完成' }
  if (cancelled) label = '已取消'
  if (failed) label = submissionInvalid ? '提交物无效' : inEvaluation ? '评分失败' : '处理失败'
  const known = terminal || inEvaluation || ['pending', 'preparing', 'dispatching', 'dispatch_unknown', 'running_agent', 'collecting', 'uploading', 'cleaning'].includes(input.runStatus)
  if (!known) label = '进度暂不可用'
  const active = !terminal && known
  const waiting = active && (waitingForHarbor || input.runStatus === 'pending' && !inEvaluation || inEvaluation && (!evaluationStatus || evaluationStatus === 'queued'))
  const lastReportAt = timestamp(inEvaluation ? evaluation?.lastProgressAt : details?.execution.lastProgressAt)
  const reportAge = lastReportAt === null ? null : Math.max(0, now - lastReportAt)
  // 阶段回调不是心跳；延迟只提示观测缺口，不改变任务状态。
  const activityAt = lastReportAt ?? timestamp(inEvaluation ? evaluation?.startedAt || evaluation?.createdAt : details?.execution.startedAt || details?.createdAt)
  const delayed = active && !waiting && !harborTrialRunning && activityAt !== null && now - activityAt >= 5 * 60_000
  const startedAt = timestamp(details?.createdAt)
  const finishedAt = terminal ? timestamp(evaluation?.finishedAt || details?.finishedAt) : null
  const elapsed = startedAt === null || terminal && finishedAt === null ? null : Math.max(0, (finishedAt ?? now) - startedAt)
  const stageStartedAt = !inEvaluation && active && !waitingForHarbor
    ? timestamp(index === EXECUTION_STAGE.agent_running && trialStartedAt ? trialStartedAt : details?.execution.stageStartedAt)
    : null
  const steps = STEPS.map((title, stepIndex) => {
    let state: ProgressStepState = stepIndex < index || completed ? 'done' : 'pending'
    if (stepIndex === index && !completed) state = failed ? 'failed' : cancelled ? 'cancelled' : active ? 'running' : 'pending'
    if (stepIndex > index && (failed || cancelled)) state = 'unreached'
    if (input.submissionSource === 'imported' && stepIndex < 4) state = 'skipped'
    return { title, state, showsAgentTrace: stepIndex === EXECUTION_STAGE.agent_running && state !== 'skipped' && state !== 'unreached', detail: stepIndex === index && active ? label : null }
  })
  const failureStage = submissionInvalid ? 'submission' : inEvaluation ? 'evaluation' : input.progressStage === 'preparing' ? 'prepare' : 'execution'
  return {
    label, active, waiting, failed, cancelled, completed, delayed, elapsed, reportAge, steps,
    stageElapsed: stageStartedAt === null ? null : Math.max(0, now - stageStartedAt),
    failureMessage: failed ? benchmarkFailureDisplayMessage(
      evaluation?.failureMessage || input.failure?.message || input.failure?.code || '未收到详细失败原因',
      failureStage,
    ) : null,
  }
}

export type BenchmarkProgressSnapshot = BenchmarkProgressInput & {
  runId?: string; runAttemptNo?: number; generation?: number; revision?: number; evaluationAttemptNo?: number
  traceId?: string | null; traceTaskId?: string | null; executionId?: string | null
}

export function acceptBenchmarkProgress<T extends BenchmarkProgressSnapshot>(previous: T, next: T): T {
  if (previous.runId !== next.runId && previous.runAttemptNo && next.runAttemptNo) return next.runAttemptNo > previous.runAttemptNo ? next : previous
  if (previous.runId !== next.runId) return (next.generation || 0) < (previous.generation || 0) ? previous : next
  if ((next.revision || 0) < (previous.revision || 0) || (next.evaluationAttemptNo || 0) < (previous.evaluationAttemptNo || 0)) return previous
  const reevaluating = (next.evaluationAttemptNo || 0) > (previous.evaluationAttemptNo || 0)
  const before = benchmarkExecutionProgress(previous, 0)
  const after = benchmarkExecutionProgress(next, 0)
  const reached = (value: ReturnType<typeof benchmarkExecutionProgress>) => value.steps.reduce((index, step, i) => ['running', 'failed', 'cancelled', 'done'].includes(step.state) ? i : index, 0)
  const previousTrialStart = previous.progressDetails?.execution.harborTrialStartedAt
  const nextTrialStart = next.progressDetails?.execution.harborTrialStartedAt
  if (previousTrialStart !== undefined && nextTrialStart === undefined && after.active) return previous
  const beforeStep = reached(before)
  const waitingForFirstTrial = previousTrialStart === undefined && nextTrialStart === null
    && beforeStep <= EXECUTION_STAGE.agent_running && reached(after) === 0
  if (!reevaluating && (!waitingForFirstTrial && reached(after) < beforeStep || (before.failed || before.cancelled || before.completed) && after.active)) return previous
  if (previous.traceId && next.traceId && previous.traceId !== next.traceId) return previous
  if (previous.traceId && !next.traceId || previous.executionId && !next.executionId) return { ...next, traceId: next.traceId || previous.traceId, traceTaskId: next.traceTaskId || previous.traceTaskId, executionId: next.executionId || previous.executionId }
  return next
}
