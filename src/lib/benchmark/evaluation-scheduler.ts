// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import type { Prisma } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ReliabilityEvidence } from '../../../packages/benchmark-protocol/src/contracts'
import { prisma } from '@/lib/storage/prisma'
import { resolveAgentInsightDataPath } from '@/lib/env'
import { loadProjectConfig } from '../../../packages/project-config/index.cjs'
import { runtimePackageRoot } from '@/lib/runtime/package-root'
import { platformBenchmarkConfig } from './project-config'
import { harborCommand } from './harbor-command'
import { benchmarkArtifactAbsolutePath } from './evaluation-preparation-service'
import { scheduleBenchmarkEvaluationContinuation } from './evaluation-continuation-service'
import { resolveHarborAnswerTimeout } from './reliability/answer-timeout'

const running = new Map<string, AbortController>()
function evaluatorConfig() {
  return loadProjectConfig('evaluator', { root: runtimePackageRoot() })
}

export function cancelHarborEvaluation(id: string) {
  const controller = running.get(id)
  controller?.abort()
  return !controller
}

type EvaluationFailure = { code: string; message: string }
/** 接收结果：分数或失败；可靠性评测另带客户端回传的证据摘要。 */
type TrialGrade = ({ rewards: Record<string, number> } | { failure: EvaluationFailure }) & { reliabilityEvidence?: ReliabilityEvidence }

// 接收后登记为评测证据的提交物目录：Verifier 输出、Agent 原始输出与 OpenCode 自身日志（opencode.txt、opencode-server.log，过大时为只保留末尾的
// *.tail.*），以及可靠性评测的证据（hooks.jsonl、summary.json）。
const EVIDENCE_FOLDERS = [
  { folder: 'verifier', kind: 'verifier', files: null },
  { folder: 'agent', kind: 'agent', files: new Set(['opencode.txt', 'opencode.tail.txt', 'opencode-server.log', 'opencode-server.tail.log']) },
  { folder: 'reliability', kind: 'reliability', files: new Set(['summary.json', 'hooks.jsonl', 'opencode-completion.json']) },
] as const

export async function persistTrialResult(id: string, grade: TrialGrade) {
  const failure = 'failure' in grade ? grade.failure : undefined
  const error = failure?.message || null
  const rewards = 'rewards' in grade ? grade.rewards : {}
  const value = rewards.reward
  const score = typeof value === 'number' && value >= 0 && value <= 1 ? value * 100 : null
  const verdict = value === 1 ? 'pass' : value === 0 ? 'fail' : null
  const summary = error || JSON.stringify(rewards)
  const status = failure ? 'failed' : 'done'
  const primaryMetric = typeof value === 'number' ? { key: 'reward', aggregation: 'mean', value } : null
  const normalized = { status, score, verdict, summary, primaryMetric, nativeMetrics: rewards, evidence: {}, points: [] }
  const evaluation = await prisma.benchmarkEvaluation.findUniqueOrThrow({ where: { id }, include: { caseRun: true } })
  const submittedEvidence = grade.reliabilityEvidence
    ? { ...grade.reliabilityEvidence, answerTimedOut: undefined }
    : null
  const reliabilityEvidence = failure ? submittedEvidence
    : await resolveHarborAnswerTimeout(evaluation.caseRunId, submittedEvidence)
  const evidence: Prisma.BenchmarkEvaluationArtifactCreateManyInput[] = []
  if (!failure || failure.code === 'VERIFIER_DEPENDENCY_TIMEOUT') {
    for (const { folder, kind, files } of EVIDENCE_FOLDERS) {
      // 评分失败时保留 Verifier 的标准输出和 Agent 原始输出；可靠性证据只随有效评分登记。
      if (failure && kind === 'reliability') continue
      const root = path.join('harbor', 'runs', evaluation.caseRunId, 'received', 'submission', folder)
      const entries = await fs.readdir(resolveAgentInsightDataPath(root), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      for (const entry of entries) {
        if (!entry.isFile() || (files && !files.has(entry.name))
          || (failure && kind === 'verifier' && entry.name !== 'test-stdout.txt')) continue
        const file = path.join(root, entry.name)
        const bytes = await fs.readFile(resolveAgentInsightDataPath(file))
        // 同名文件可能出现在多个目录，Verifier 以外的证据加目录前缀，保证 (evaluationId, name) 唯一。
        const name = kind === 'verifier' ? entry.name : `${kind}-${entry.name}`
        evidence.push({ id: randomUUID(), evaluationId: id, name, kind, storagePath: file,
          sizeBytes: bytes.length, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
          mediaType: entry.name.endsWith('.json') ? 'application/json' : entry.name.endsWith('.jsonl') ? 'application/x-ndjson' : 'text/plain' })
      }
    }
  }
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const claimed = await tx.benchmarkEvaluation.updateMany({ where: { id, status: 'running_evaluator' }, data: {
      status: failure ? 'failed' : 'completed', finishedAt: new Date(), rawResultJson: JSON.stringify(failure ? { failure } : rewards),
      normalizedResultJson: JSON.stringify(normalized), continuationStatus: 'pending',
      failureCode: failure?.code || null, failureMessage: error,
    } })
    if (!claimed.count) return
    if (evidence.length) await tx.benchmarkEvaluationArtifact.createMany({ data: evidence })
    const { experimentId, experimentCaseId: caseId } = evaluation.caseRun
    await tx.benchmarkCaseRun.update({ where: { id: evaluation.caseRunId }, data: {
      status: failure ? 'evaluation_failed' : 'evaluated', failureCode: failure?.code || null, failureMessage: error, finishedAt: new Date(),
      ...(reliabilityEvidence ? { reliabilityEvidenceJson: JSON.stringify(reliabilityEvidence) } : {}),
    } })
    const result = { status, score, verdict, summary, errorMessage: error, humanScore: null, humanReason: null, humanBy: null, humanAt: null }
    await tx.experimentEvalResult.upsert({
      where: { caseId_evaluatorId: { caseId, evaluatorId: 'benchmark:harbor' } },
      create: { experimentId, caseId, evaluatorId: 'benchmark:harbor', ...result, attempts: 1 },
      update: { ...result, attempts: { increment: 1 } },
    })
  })
  scheduleBenchmarkEvaluationContinuation(id)
}

export async function claimHarborEvaluation(id: string): Promise<boolean> {
  const maximum = evaluatorConfig().maxConcurrency
  const userMaximum = platformBenchmarkConfig().scheduling.maxEvaluationConcurrencyPerUser ?? maximum
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const claimed = await tx.benchmarkEvaluation.updateMany({
      where: { id, adapterKey: 'harbor', status: 'queued' },
      data: { status: 'running_evaluator', startedAt: new Date() },
    })
    if (!claimed.count) return false
    const active = { adapterKey: 'harbor', status: 'running_evaluator' }
    const evaluation = await tx.benchmarkEvaluation.findUniqueOrThrow({ where: { id },
      select: { caseRun: { select: { experiment: { select: { user: true } } } } } })
    const total = await tx.benchmarkEvaluation.count({ where: active })
    const userCount = await tx.benchmarkEvaluation.count({ where: {
      ...active, caseRun: { experiment: { user: evaluation.caseRun.experiment.user } },
    } })
    if (total <= maximum && userCount <= userMaximum) return true
    await tx.benchmarkEvaluation.update({ where: { id }, data: { status: 'queued', startedAt: null } })
    return false
  })
}

export async function dispatchBenchmarkEvaluation(id: string) {
  if (!await claimHarborEvaluation(id)) return
  const controller = new AbortController()
  running.set(id, controller)
  try {
    const evaluation = await prisma.benchmarkEvaluation.findUniqueOrThrow({ where: { id } })
    const request = JSON.parse(evaluation.requestJson)
    const artifact = await prisma.benchmarkArtifact.findFirstOrThrow({ where: {
      id: request.artifactId, runId: evaluation.caseRunId, name: 'answer.zip', sha256: request.sha256,
    } })
    const file = benchmarkArtifactAbsolutePath(artifact.storagePath)
    const hash = createHash('sha256').update(await fs.readFile(file)).digest('hex')
    if ('sha256:' + hash !== artifact.sha256) throw new Error('归档作答的摘要与原提交不一致')
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(evaluation.timeoutSeconds * 1000)])
    const grade = await harborCommand(['receive-bundle', file, evaluation.caseRunId], signal)
    if (grade.runId !== evaluation.caseRunId) throw new Error('客户端结果与派发 Run 不一致')
    const reliability = grade.reliabilityEvidence !== undefined ? { reliabilityEvidence: grade.reliabilityEvidence } : {}
    await persistTrialResult(id, grade.failure ? { failure: grade.failure, ...reliability } : { rewards: grade.rewards, ...reliability })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await persistTrialResult(id, { failure: { code: 'HARBOR_RESULT_INVALID', message: message.slice(-4000) } })
  } finally {
    running.delete(id)
  }
}

export async function resumeBenchmarkEvaluationDispatchesAtStartup(limit = 20) {
  const queued = await prisma.benchmarkEvaluation.findMany({ where: { adapterKey: 'harbor', status: 'queued' }, take: limit,
    orderBy: { createdAt: 'asc' }, select: { id: true } })
  for (const item of queued) void dispatchBenchmarkEvaluation(item.id).catch(console.error)
  return queued.length
}

export async function reapStaleBenchmarkEvaluations() {
  const records = await prisma.benchmarkEvaluation.findMany({ where: { status: 'running_evaluator', adapterKey: 'harbor' } })
  let count = 0
  for (const item of records) {
    if (running.has(item.id) || !item.startedAt || Date.now() - item.startedAt.getTime() <= (item.timeoutSeconds + 60) * 1000) continue
    await persistTrialResult(item.id, { failure: { code: 'HARBOR_RESULT_INVALID', message: '接收客户端 Trial 结果中断或超时，可重新运行本题' } })
    count++
  }
  return count
}

let watchdog: NodeJS.Timeout | undefined
export function startBenchmarkEvaluationWatchdog() {
  if (!watchdog) watchdog = setInterval(() => {
    void reapStaleBenchmarkEvaluations().then(() => resumeBenchmarkEvaluationDispatchesAtStartup()).catch(console.error)
  }, 30_000).unref()
}
