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

import type { Prisma } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { AgentTaskEnvelope, JsonValue } from '../../../packages/benchmark-protocol/src/contracts'
import { canonicalJson, fingerprintJson } from '../../../packages/benchmark-protocol/src/contracts'
import type {
  BenchmarkExecutionCompletion,
  BenchmarkExecutionProgress,
  HarborTraceStatus,
} from '../../../packages/benchmark-protocol/src/executor-contracts'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { resolveAgentInsightDataPath } from '@/lib/env'
import { prisma } from '@/lib/storage/prisma'
import { mergeTraceFacts, traceIdFromFacts } from '@/lib/trace-reference'

import { dispatchBenchmarkEvaluation } from './evaluation-scheduler'
import { prepareBenchmarkEvaluation } from './evaluation-preparation-service'
import { failBenchmarkCaseResults } from './experiment-lifecycle'

const ACTIVE_STATUSES = new Set([
  'dispatching',
  'dispatch_unknown',
  'running_agent',
  'collecting',
  'uploading',
  'cleaning',
])

function sha256(bytes: Uint8Array): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

async function ownedRun(runId: string, clientId: string) {
  const run = await prisma.benchmarkCaseRun.findUnique({
    where: { id: runId },
    include: { artifacts: true },
  })
  if (!run) throw new BenchmarkProtocolError('RUN_NOT_FOUND', 'Benchmark Run 不存在', 404)
  if (run.clientId !== clientId) {
    throw new BenchmarkProtocolError('RUN_CLIENT_MISMATCH', 'Run 不属于当前执行器', 403)
  }
  const { assertExperimentActive } = await import('@/lib/engine/experiment/cancellation-context');
  await assertExperimentActive(run.experimentId, run.experimentCaseId);
  return run
}

function taskContract(run: { taskEnvelopeJson: string | null }) {
  if (!run.taskEnvelopeJson) {
    throw new BenchmarkProtocolError('RUN_TASK_MISSING', 'Run 缺少已冻结任务', 409)
  }
  let task: AgentTaskEnvelope
  try {
    task = JSON.parse(run.taskEnvelopeJson) as AgentTaskEnvelope
  } catch {
    throw new BenchmarkProtocolError('RUN_TASK_INVALID', 'Run 任务快照损坏', 500)
  }
  return task.submission.requiredArtifacts
}

const harborTraceStatuses = new Set<HarborTraceStatus>([
  'queued', 'accepted', 'missing_atif', 'missing_trace', 'missing_key', 'queue_failed', 'conversion_failed', 'upload_failed',
])

async function bindRunTrace(runId: string, incoming: Record<string, unknown>) {
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const initial = await tx.benchmarkCaseRun.findUniqueOrThrow({ where: { id: runId } })
    await tx.experimentCase.updateMany({ where: { id: initial.experimentCaseId }, data: { id: initial.experimentCaseId } })
    const run = await tx.benchmarkCaseRun.findUniqueOrThrow({ where: { id: runId } })
    const previous = run.runFactsJson ? JSON.parse(run.runFactsJson) : {}
    const facts = mergeTraceFacts(previous, incoming, (code, message) => new BenchmarkProtocolError(code, message, 409))
    const nativeSessionId = `ses_ih_${runId.slice(5)}`
    const reservedOpenCode = typeof incoming.traceId === 'string' && incoming.traceId.startsWith('ses_ih_')
    if (reservedOpenCode) {
      const task = JSON.parse(run.taskEnvelopeJson || '{}') as Partial<AgentTaskEnvelope>
      if (incoming.traceId !== nativeSessionId || !/^erun_[0-9a-f]{32}$/.test(runId)
        || task.agentConfig?.platform !== 'harbor' || !task.agentConfig.agent?.startsWith('opencode-host.')
        || (incoming.harborTraceStatus === 'accepted' && previous.traceId !== nativeSessionId)) {
        throw new BenchmarkProtocolError('TRACE_ID_INVALID', 'OpenCode 会话与本次 Harbor Run 不匹配', 400)
      }
    }
    if (incoming.harborTraceStatus !== undefined && !harborTraceStatuses.has(incoming.harborTraceStatus as HarborTraceStatus)) {
      throw new BenchmarkProtocolError('TRACE_STATUS_INVALID', 'Harbor Trace 状态不合法', 400)
    }
    if (incoming.harborTraceStatus !== undefined) {
      const task = JSON.parse(run.taskEnvelopeJson || '{}') as Partial<AgentTaskEnvelope>
      const isJiuwen = task.agentConfig?.platform === 'harbor' && task.agentConfig.agent === 'jiuwenswarm'
      const acceptedId = isJiuwen
        ? typeof incoming.traceId === 'string' && /^jiuwen-[0-9a-f]{32}$/.test(incoming.traceId)
        : reservedOpenCode || incoming.traceId === `harbor:${runId}`
      if (incoming.harborTraceStatus === 'accepted' ? !acceptedId : incoming.traceId !== undefined) {
        throw new BenchmarkProtocolError('TRACE_ID_INVALID', 'Harbor Trace ID 与本次运行或上报状态不匹配', 400)
      }
    }
    if (previous.harborTraceStatus === 'accepted' || (previous.harborTraceStatus && incoming.harborTraceStatus === 'queued')) {
      facts.harborTraceStatus = previous.harborTraceStatus
    }
    if (incoming.jiuwenSessionId !== undefined || incoming.jiuwenRequestId !== undefined) {
      const task = JSON.parse(run.taskEnvelopeJson || '{}') as Partial<AgentTaskEnvelope>
      const sessionId = incoming.jiuwenSessionId
      const requestId = incoming.jiuwenRequestId
      const agent = task.agentConfig?.agent
      const personal = agent === 'jiuwenswarm' && requestId === undefined
        && typeof sessionId === 'string' && /^process_cli_[A-Za-z0-9_-]{1,116}$/.test(sessionId)
      const enterprise = agent === 'jiuwenswarm-enterprise'
        && typeof sessionId === 'string' && /^web_[A-Za-z0-9_-]{1,124}$/.test(sessionId)
        && typeof requestId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId)
      if (task.agentConfig?.platform !== 'harbor' || !(personal || enterprise)
        || incoming.traceId !== undefined || incoming.harborTraceStatus !== undefined) {
        throw new BenchmarkProtocolError('JIUWEN_SESSION_INVALID', 'JiuwenSwarm 会话与本次派发不匹配', 400)
      }
      if ((previous.jiuwenSessionId && previous.jiuwenSessionId !== sessionId)
        || (previous.jiuwenRequestId && previous.jiuwenRequestId !== requestId)) {
        throw new BenchmarkProtocolError('JIUWEN_SESSION_CONFLICT', '本次运行已关联其他 JiuwenSwarm 会话', 409)
      }
      const siblings = await tx.benchmarkCaseRun.findMany({
        where: { experimentCaseId: run.experimentCaseId, id: { not: run.id } }, select: { runFactsJson: true },
      })
      if (siblings.some(other => JSON.parse(other.runFactsJson || '{}').jiuwenSessionId === sessionId)) {
        throw new BenchmarkProtocolError('JIUWEN_SESSION_REUSED', '重跑必须创建新的 JiuwenSwarm 会话', 409)
      }
    }
    const traceId = traceIdFromFacts(facts)
    if (traceId) {
      const others = await tx.benchmarkCaseRun.findMany({ where: { experimentCaseId: run.experimentCaseId, id: { not: run.id } }, select: { runFactsJson: true } })
      if (others.some(other => other.runFactsJson && traceIdFromFacts(JSON.parse(other.runFactsJson)) === traceId)) {
        throw new BenchmarkProtocolError('TRACE_ID_REUSED', '客户端返回了其他执行的主链路 ID', 409)
      }
    }
    const changed = traceId !== traceIdFromFacts(previous) || facts.harborTraceStatus !== previous.harborTraceStatus
      || facts.jiuwenSessionId !== previous.jiuwenSessionId || facts.jiuwenRequestId !== previous.jiuwenRequestId
    if (!changed) return { facts, runFactsJson: run.runFactsJson }
    const runFactsJson = canonicalJson({
      ...previous,
      ...(facts.jiuwenSessionId ? { jiuwenSessionId: facts.jiuwenSessionId } : {}),
      ...(facts.jiuwenRequestId ? { jiuwenRequestId: facts.jiuwenRequestId } : {}),
      ...(traceId ? { traceId } : {}),
      ...(facts.harborTraceStatus ? { harborTraceStatus: facts.harborTraceStatus } : {}),
    } as JsonValue)
    await tx.benchmarkCaseRun.update({ where: { id: runId }, data: { runFactsJson } })
    return { facts, runFactsJson }
  })
}

export async function recordBenchmarkRunProgress(input: {
  runId: string
  clientId: string
  progress: BenchmarkExecutionProgress
}): Promise<{ accepted: true; desiredState: 'continue' }> {
  const run = await ownedRun(input.runId, input.clientId)
  const allowedStages = new Set(['preparing', 'agent_running', 'collecting', 'uploading', 'cleaning'])
  if (
    !input.progress
    || typeof input.progress !== 'object'
    || input.progress.kind !== 'execution'
    || !allowedStages.has(input.progress.stage)
    || !Number.isFinite(Date.parse(input.progress.occurredAt))
  ) {
    throw new BenchmarkProtocolError('PROGRESS_INVALID', '执行进度格式不合法', 400)
  }
  const harborTraceStatus = input.progress.progress?.harborTraceStatus
  if (harborTraceStatus !== undefined) {
    await bindRunTrace(run.id, { harborTraceStatus, traceId: input.progress.progress?.traceId })
    return { accepted: true, desiredState: 'continue' }
  }
  if (!ACTIVE_STATUSES.has(run.status)) {
    if (input.progress.progress?.traceId) await bindRunTrace(run.id, { traceId: input.progress.progress.traceId })
    return { accepted: true, desiredState: 'continue' }
  }
  const previous = run.progressJson ? JSON.parse(run.progressJson) as BenchmarkExecutionProgress : null
  const { facts, runFactsJson: lockedFactsJson } = await bindRunTrace(run.id, input.progress.progress?.traceId == null ? {} : { traceId: input.progress.progress.traceId })
  const traceId = traceIdFromFacts(facts)
  const stages = ['preparing', 'agent_running', 'collecting', 'uploading', 'cleaning']
  const stale = previous && (stages.indexOf(input.progress.stage) < stages.indexOf(previous.stage)
    || input.progress.stage === previous.stage && Date.parse(input.progress.occurredAt) < Date.parse(previous.occurredAt))
  let progress = stale ? previous : input.progress
  const task = run.taskEnvelopeJson ? JSON.parse(run.taskEnvelopeJson) as AgentTaskEnvelope : null
  const statusRank = ['dispatching', 'dispatch_unknown', 'running_agent', 'collecting', 'uploading', 'cleaning']
  let status = ['collecting', 'uploading', 'cleaning'].includes(progress.stage) ? progress.stage : 'running_agent'
  if (statusRank.indexOf(status) < statusRank.indexOf(run.status)) status = run.status
  if (task?.workspace?.provider === 'harbor') {
    const seconds = progress.stage === 'agent_running' ? task.agentConfig.timeoutSeconds
      : progress.stage === 'cleaning' ? 120 : 300
    const startedAt = previous?.stage === progress.stage && previous.progress?.stageStartedAt ? previous.progress.stageStartedAt : new Date().toISOString()
    progress = { ...progress, progress: { ...progress.progress, stageStartedAt: startedAt, stageDeadlineAt: new Date(Date.parse(startedAt) + seconds * 1000).toISOString() } }
  }
  if (previous?.stage === progress.stage && previous.progress?.stageStartedAt) {
    progress = { ...progress, progress: { ...progress.progress, stageStartedAt: previous.progress.stageStartedAt,
      ...(previous.progress.stageDeadlineAt ? { stageDeadlineAt: previous.progress.stageDeadlineAt } : {}) } }
  }
  if (traceId) progress = { ...progress, progress: { ...progress.progress, traceId } }
  const updated = await prisma.benchmarkCaseRun.updateMany({
    where: { id: input.runId, status: run.status, progressJson: run.progressJson, runFactsJson: lockedFactsJson },
    data: { status, progressJson: canonicalJson(progress as unknown as JsonValue),
      runFactsJson: canonicalJson(facts as JsonValue), lastProgressAt: new Date() },
  })
  if (updated.count !== 1) return recordBenchmarkRunProgress(input)
  return { accepted: true, desiredState: 'continue' }
}

export async function storeBenchmarkArtifact(input: {
  runId: string
  clientId: string
  name: string
  mediaType: string
  expectedSha256: string
  bytes: Uint8Array
}): Promise<{ artifactId: string; sha256: string; size: number }> {
  const run = await ownedRun(input.runId, input.clientId)
  if (!ACTIVE_STATUSES.has(run.status) && run.status !== 'submitted') {
    throw new BenchmarkProtocolError('RUN_NOT_ACTIVE', 'Run 已不接受 Artifact', 409)
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.name)) {
    throw new BenchmarkProtocolError('ARTIFACT_NAME_INVALID', 'Artifact 名称不合法', 400)
  }
  const contract = taskContract(run).find((item) => item.name === input.name)
  if (!contract || contract.mediaType !== input.mediaType) {
    throw new BenchmarkProtocolError('ARTIFACT_CONTRACT_MISMATCH', 'Artifact 不符合任务契约', 422)
  }
  if (input.bytes.byteLength < 1 || input.bytes.byteLength > contract.maxBytes) {
    throw new BenchmarkProtocolError('ARTIFACT_SIZE_INVALID', 'Artifact 为空或超过大小上限', 422)
  }
  const digest = sha256(input.bytes)
  if (digest !== input.expectedSha256) {
    throw new BenchmarkProtocolError('ARTIFACT_DIGEST_MISMATCH', 'Artifact SHA-256 不匹配', 422)
  }
  const existing = run.artifacts.find((item: { name: string }) => item.name === input.name)
  if (existing) {
    if (
      existing.sha256 !== digest
      || existing.mediaType !== input.mediaType
      || existing.sizeBytes !== input.bytes.byteLength
    ) {
      throw new BenchmarkProtocolError('ARTIFACT_CONFLICT', '同名 Artifact 内容冲突', 409)
    }
    return { artifactId: existing.id, sha256: existing.sha256, size: existing.sizeBytes }
  }

  const artifactId = `bart_${randomUUID().replaceAll('-', '')}`
  const relativePath = path.join('benchmark-artifacts', input.runId, `${artifactId}-${input.name}`)
  const absolutePath = resolveAgentInsightDataPath(relativePath)
  await fs.mkdir(path.dirname(absolutePath), { recursive: true, mode: 0o700 })
  const tempPath = `${absolutePath}.${process.pid}.tmp`
  await fs.writeFile(tempPath, input.bytes, { mode: 0o600 })
  await fs.rename(tempPath, absolutePath)
  try {
    await prisma.benchmarkArtifact.create({
      data: {
        id: artifactId,
        runId: input.runId,
        name: input.name,
        mediaType: input.mediaType,
        sha256: digest,
        sizeBytes: input.bytes.byteLength,
        storagePath: relativePath,
      },
    })
  } catch (error) {
    await fs.rm(absolutePath, { force: true }).catch(() => undefined)
    throw error
  }
  await prisma.benchmarkCaseRun.updateMany({
    where: { id: input.runId, status: { in: ['running_agent', 'collecting', 'uploading'] } },
    data: { status: 'uploading', lastProgressAt: new Date() },
  })
  return { artifactId, sha256: digest, size: input.bytes.byteLength }
}

export async function completeBenchmarkRun(input: {
  runId: string
  clientId: string
  completion: BenchmarkExecutionCompletion
}): Promise<{ accepted: true; status: string; evaluationRunId?: string }> {
  const run = await ownedRun(input.runId, input.clientId)
  if (
    !input.completion
    || typeof input.completion !== 'object'
    || Array.isArray(input.completion)
  ) {
    throw new BenchmarkProtocolError('RUN_COMPLETION_INVALID', 'Run 终态格式不合法', 400)
  }
  const completionDigest = fingerprintJson(input.completion as unknown as JsonValue)
  if (run.completionDigest) {
    if (run.completionDigest !== completionDigest) {
      throw new BenchmarkProtocolError('RUN_COMPLETION_CONFLICT', 'Run 终态内容冲突', 409)
    }
    if (run.status === 'execution_failed') {
      await failBenchmarkCaseResults(
        run.id,
        run.failureMessage || input.completion.error?.message || 'Agent 执行失败，未生成有效提交物',
      )
      return { accepted: true, status: run.status }
    }
    const evaluation = await prisma.benchmarkEvaluation.findFirst({
      where: { caseRunId: input.runId, attemptNo: 1 },
    })
    if (evaluation && ['queued', 'dispatch_unknown'].includes(evaluation.status)) {
      void dispatchBenchmarkEvaluation(evaluation.id).catch((error) => {
        console.error('[benchmark/run-callback] evaluation redispatch failed', error)
      })
    }
    return {
      accepted: true,
      status: run.status,
      ...(evaluation ? { evaluationRunId: evaluation.id } : {}),
    }
  }
  if (!ACTIVE_STATUSES.has(run.status)) {
    throw new BenchmarkProtocolError('RUN_NOT_ACTIVE', 'Run 已不接受终态回调', 409)
  }
  if (
    input.completion.kind !== 'execution'
    || !['succeeded', 'failed'].includes(input.completion.status)
    || !Array.isArray(input.completion.artifacts)
    || !input.completion.runFacts
    || typeof input.completion.runFacts !== 'object'
    || Array.isArray(input.completion.runFacts)
    || !input.completion.cleanup
    || typeof input.completion.cleanup !== 'object'
    || Array.isArray(input.completion.cleanup)
  ) {
    throw new BenchmarkProtocolError('RUN_COMPLETION_INVALID', 'Run 终态格式不合法', 400)
  }
  const artifactById = new Map<string, {
    id: string
    name: string
    sha256: string
  }>(run.artifacts.map((item: { id: string; name: string; sha256: string }) => [item.id, item]))
  for (const ref of input.completion.artifacts || []) {
    const artifact = artifactById.get(ref.artifactId)
    if (!artifact || artifact.name !== ref.name || artifact.sha256 !== ref.sha256) {
      throw new BenchmarkProtocolError('RUN_ARTIFACT_MISMATCH', 'Run 终态引用了无效 Artifact', 422)
    }
  }
  if (input.completion.status === 'succeeded') {
    const required = taskContract(run)
    const submittedNames = new Set(input.completion.artifacts.map((item) => item.name))
    if (required.some((item) => !submittedNames.has(item.name))) {
      throw new BenchmarkProtocolError('RUN_ARTIFACT_MISSING', 'Run 缺少必需 Artifact', 422)
    }
  }
  const { facts, runFactsJson: lockedFactsJson } = await bindRunTrace(run.id, input.completion.runFacts)
  const status = input.completion.status === 'succeeded' ? 'submitted' : 'execution_failed'
  const updated = await prisma.benchmarkCaseRun.updateMany({
    where: {
      id: input.runId,
      completionDigest: null,
      runFactsJson: lockedFactsJson,
      status: { in: [...ACTIVE_STATUSES] },
    },
    data: {
      status,
      runFactsJson: canonicalJson(facts as JsonValue),
      cleanupJson: canonicalJson(input.completion.cleanup as JsonValue),
      completionDigest,
      failureCode: input.completion.error?.code || null,
      failureMessage: input.completion.error?.message || null,
      lastProgressAt: new Date(),
      finishedAt: new Date(),
    },
  })
  if (updated.count !== 1) {
    return completeBenchmarkRun(input)
  }
  const { continueExperiment } = await import('./experiment-lifecycle')
  void continueExperiment(run.experimentId).catch((error) => console.error('[benchmark/run-callback] refill failed', error))
  if (status !== 'submitted') {
    await failBenchmarkCaseResults(
      input.runId,
      input.completion.error?.message || 'Agent 执行失败，未生成有效提交物',
    )
    return { accepted: true, status }
  }
  try {
    const prepared = await prepareBenchmarkEvaluation(input.runId)
    void dispatchBenchmarkEvaluation(prepared.evaluationRunId).catch((error) => {
      console.error('[benchmark/run-callback] evaluation dispatch failed', error)
    })
    return {
      accepted: true,
      status,
      evaluationRunId: prepared.evaluationRunId,
    }
  } catch (error) {
    if (!(error instanceof BenchmarkProtocolError) || error.details?.phase !== 'submission-validation') {
      throw error
    }
    await prisma.benchmarkCaseRun.updateMany({
      where: { id: input.runId, status: { not: 'cancelled' } },
      data: {
        status: 'submission_invalid',
        failureCode: error.code,
        failureMessage: error.message,
      },
    })
    void failBenchmarkCaseResults(input.runId, error.message).catch((continuationError) => {
      console.error('[benchmark/run-callback] invalid submission continuation failed', continuationError)
    })
    return { accepted: true, status: 'submission_invalid' }
  }
}
