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

export type BenchmarkTraceStatus = 'pending' | 'ready' | 'failed' | null

export function benchmarkCaseProgressLabel(input: {
  runStatus: string | null | undefined
  progressStage?: string | null
  workspaceProvider?: string | null
}): string {
  switch (input.runStatus) {
    case 'pending': return '等待开始'
    case 'preparing': return '正在准备任务…'
    case 'dispatching': return '正在下发任务…'
    case 'dispatch_unknown': return '正在确认任务下发…'
    case 'running_agent':
      if (input.progressStage === 'preparing') {
        return input.workspaceProvider === 'git' ? '正在准备 Git 工作区…' : '正在准备执行环境…'
      }
      return input.progressStage === 'agent_running' ? '客户端作答与评分中…' : '等待执行器启动…'
    case 'collecting': return '正在收集 Trial 结果…'
    case 'uploading': return '正在上传 Trial 结果…'
    case 'cleaning': return '正在清理执行环境…'
    case 'submitted': return '等待接收客户端结果…'
    case 'evaluated': return '已完成'
    default: return '正在处理 Case…'
  }
}

const AGENT_ACTIVE_RUN_STATUSES = new Set([
  'pending',
  'preparing',
  'dispatching',
  'dispatch_unknown',
  'running_agent',
  'collecting',
  'uploading',
  'cleaning',
])

const AGENT_FAILED_RUN_STATUSES = new Set([
  'execution_failed',
  'dispatch_failed',
  'blocked',
])

const ACTIVE_EVALUATION_STATUSES = new Set([
  'queued',
  'dispatch_unknown',
  'running_evaluator',
  'normalizing',
])

export function deriveBenchmarkTraceStatus(input: {
  runStatus: string | null
  hasSubmission: boolean
  hasExecution: boolean
  hasTask: boolean
}): BenchmarkTraceStatus {
  if (input.hasSubmission) return 'ready'
  if (!input.runStatus) return null
  if (AGENT_ACTIVE_RUN_STATUSES.has(input.runStatus)) return 'pending'
  if (AGENT_FAILED_RUN_STATUSES.has(input.runStatus)) return 'failed'
  return input.hasSubmission || input.hasExecution || input.hasTask ? 'ready' : 'failed'
}

export function isBenchmarkSubmissionAwaitingCompletion(input: {
  runStatus: string | null | undefined
  hasSubmission: boolean
}): boolean {
  return input.hasSubmission && [
    'running_agent',
    'collecting',
    'uploading',
    'cleaning',
  ].includes(input.runStatus || '')
}

export function isBenchmarkEvaluationInProgress(input: {
  runStatus: string | null | undefined
  evaluationStatus: string | null | undefined
}): boolean {
  return input.runStatus === 'submitted'
    || ACTIVE_EVALUATION_STATUSES.has(input.evaluationStatus || '')
}

export function benchmarkEvaluationProgressLabel(input: {
  evaluationStatus?: string | null
  evaluationWaitCode?: string | null
}): string {
  if (input.evaluationStatus === 'dispatch_unknown') return '正在确认评测下发…'
  if (input.evaluationStatus === 'queued') {
    if (input.evaluationWaitCode === 'EVALUATOR_ASSETS_DOWNLOADING') return '正在下载评测资产…'
    if (input.evaluationWaitCode === 'EVALUATOR_ASSETS_VERIFYING') return '正在校验评测资产…'
    if (input.evaluationWaitCode === 'EVALUATOR_ASSETS_PREPARING') return '正在准备评测资产…'
    if (input.evaluationWaitCode === 'IMAGE_POOL_SPACE_LOW') return '等待镜像空间…'
    if (input.evaluationWaitCode === 'IMAGE_POOL_PREPARING') return '等待镜像准备…'
    return '等待接收客户端结果…'
  }
  if (input.evaluationStatus === 'normalizing') return '正在处理评测结果…'
  return '正在核对客户端结果…'
}
