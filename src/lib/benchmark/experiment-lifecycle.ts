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

import { prisma } from '@/lib/storage/prisma'
import { evaluateEvalExperimentCase } from '@/lib/engine/experiment/run-experiment'
import { deriveSettledExperimentStatus } from '@/lib/engine/experiment/detail-agg'

import { executorCallbackBaseUrl } from './executor-callback'
import { startBenchmarkExperiment } from './scheduler'
import { findBenchmarkExecution as findExecution, reconcileJiuwenRunTraces } from './trace-reference'

const TERMINAL_RUN_STATUSES = [
  'evaluated',
  'evaluation_failed',
  'submission_invalid',
  'execution_failed',
  'dispatch_failed',
  'blocked',
]

function parsedObject(value: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || '{}') as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

async function waitForExecution(user: string, traceId: string) {
  const deadline = Date.now() + 30_000
  do {
    const execution = await findExecution(user, traceId)
    if (execution) return execution
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 500)
      timer.unref?.()
    })
  } while (Date.now() < deadline)
  return null
}

async function waitForSupplementalTrace(
  user: string,
  run: { id: string; runFactsJson: string | null; finishedAt: Date | null },
) {
  const deadline = (run.finishedAt?.getTime() ?? Date.now()) + 120_000
  let snapshot: { id: string; runFactsJson: string | null } | null = run
  while (snapshot) {
    await reconcileJiuwenRunTraces(user, [snapshot])
    const facts = parsedObject(snapshot.runFactsJson)
    const traceId = typeof facts.traceId === 'string' ? facts.traceId.trim() : ''
    const execution = traceId ? await findExecution(user, traceId) : null
    const uploadPending = facts.harborTraceStatus === 'queued' || facts.harborTraceStatus === 'accepted'
    const awaitingTrace = uploadPending || (!facts.harborTraceStatus && Boolean(traceId || facts.jiuwenSessionId))
    if (execution || !awaitingTrace || Date.now() >= deadline) return { traceId, execution }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1_000)
      timer.unref?.()
    })
    snapshot = await prisma.benchmarkCaseRun.findFirst({
      where: { id: run.id, experimentCase: { deletedAt: null }, experiment: { deletedAt: null, status: { not: 'cancelled' } } },
      select: { id: true, runFactsJson: true },
    })
  }
  return { traceId: '', execution: null }
}

export async function settleBenchmarkExperimentStatus(experimentId: string): Promise<void> {
  const binding = await prisma.benchmarkExperimentBinding.findUnique({
    where: { experimentId },
    select: { expectedCaseCount: true, adapterKey: true },
  })
  if (!binding) return
  const [runs, resultRows] = await Promise.all([
    prisma.benchmarkCaseRun.findMany({
      where: { experimentId, experimentCase: { deletedAt: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, retryOfRunId: true, experimentCaseId: true, status: true },
    }),
    prisma.experimentEvalResult.findMany({
      where: { experimentId, case: { deletedAt: null } },
      select: { status: true },
    }),
  ])
  const retriedRunIds = new Set(
    runs
      .map((run: { retryOfRunId: string | null }) => run.retryOfRunId)
      .filter((id: string | null): id is string => Boolean(id)),
  )
  const latestRunStatus = new Map<string, string>()
  for (const run of runs) {
    if (retriedRunIds.has(run.id)) continue
    if (!latestRunStatus.has(run.experimentCaseId)) latestRunStatus.set(run.experimentCaseId, run.status)
  }
  const terminalRuns = Array.from(latestRunStatus.values())
    .filter((status) => TERMINAL_RUN_STATUSES.includes(status)).length
  const resultPending = resultRows.some((row: { status: string }) => row.status === 'pending' || row.status === 'running')
  const expectedCount = await prisma.experimentCase.count({ where: { experimentId, deletedAt: null } });
  if (terminalRuns !== expectedCount || resultPending) return
  const status = expectedCount === 0 ? 'cancelled' : deriveSettledExperimentStatus(resultRows)
  if (!status) return
  await prisma.$transaction([
    prisma.experiment.updateMany({
      where: { id: experimentId, deletedAt: null, status: { not: 'cancelled' } },
      data: { status },
    }),
    prisma.benchmarkExperimentBinding.update({
      where: { experimentId },
      data: { schedulerStatus: status },
    }),
  ])
}

export async function continueExperiment(experimentId: string): Promise<void> {
  await settleBenchmarkExperimentStatus(experimentId)
  const experiment = await prisma.experiment.findUnique({
    where: { id: experimentId },
    include: { benchmarkBinding: true },
  })
  const callbackOrigin = experiment?.benchmarkBinding?.callbackOrigin
  if (!experiment || !callbackOrigin || experiment.status !== 'running') return
  if (parsedObject(experiment.benchmarkBinding?.runConfigJson || null).submissionSource === 'imported') return

  const next = await startBenchmarkExperiment({
    experimentId,
    user: experiment.user,
    publicCallbackOrigin: callbackOrigin,
    executorCallbackOrigin: executorCallbackBaseUrl() || callbackOrigin,
    resumeOnly: true,
  })
  next?.completion?.catch((error) => {
    console.error('[benchmark/lifecycle] next case dispatch failed', error)
  })
}

export async function continueAfterCaseCancellation(experimentId: string): Promise<void> {
  await settleBenchmarkExperimentStatus(experimentId);
  await continueExperiment(experimentId);
}

export async function finalizeBenchmarkCase(input: {
  caseRunId: string
  runSupplementalEvaluators: boolean
  continueCases: boolean
  shouldContinue?: () => Promise<boolean>
}): Promise<boolean> {
  const shouldContinue = input.shouldContinue || (async () => true)
  if (!(await shouldContinue())) return false
  const run = await prisma.benchmarkCaseRun.findUnique({
    where: { id: input.caseRunId },
    include: {
      experiment: { select: { id: true, user: true, evaluatorIdsJson: true } },
      artifacts: { orderBy: { createdAt: 'asc' } },
    },
  })
  if (!run) return true
  if (await prisma.benchmarkCaseRun.count({ where: { retryOfRunId: run.id } })) return true

  let evaluatorIds: string[] = []
  try {
    const parsed = JSON.parse(run.experiment.evaluatorIdsJson || '[]')
    if (Array.isArray(parsed)) evaluatorIds = parsed.map(String).filter((id) => !id.startsWith('benchmark:'))
  } catch {
    evaluatorIds = []
  }

  let traceId: string
  let execution: Awaited<ReturnType<typeof findExecution>>
  if (input.runSupplementalEvaluators && evaluatorIds.length) {
    ({ traceId, execution } = await waitForSupplementalTrace(run.experiment.user, run))
  } else {
    await reconcileJiuwenRunTraces(run.experiment.user, [run])
    const facts = parsedObject(run.runFactsJson)
    traceId = typeof facts.traceId === 'string' ? facts.traceId.trim() : ''
    execution = traceId
      ? run.status === 'execution_failed'
        ? await findExecution(run.experiment.user, traceId)
        : await waitForExecution(run.experiment.user, traceId)
      : null
  }
  if (await prisma.benchmarkCaseRun.count({ where: { retryOfRunId: run.id } })) return true

  if (execution) {
    if (!(await shouldContinue())) return false
    const artifactSummary = run.artifacts
      .map((artifact: { name: string; sha256: string }) => `${artifact.name} · ${artifact.sha256}`)
      .join('\n')
    await prisma.experimentCase.updateMany({
      where: { id: run.experimentCaseId, benchmarkRuns: { none: { retryOfRunId: run.id } } },
      data: {
        executionId: execution.id,
        taskId: execution.taskId || traceId,
        actualOutput: execution.finalResult || artifactSummary,
        traceGenerationError: null,
      },
    })
  } else if (traceId && run.status === 'execution_failed') {
    if (!(await shouldContinue())) return false
    await prisma.experimentCase.updateMany({
      where: { id: run.experimentCaseId, benchmarkRuns: { none: { retryOfRunId: run.id } } },
      data: { taskId: traceId },
    })
  }

  if (input.runSupplementalEvaluators && evaluatorIds.length) {
    const existing = await prisma.experimentEvalResult.findMany({
      where: {
        experimentId: run.experimentId,
        caseId: run.experimentCaseId,
        evaluatorId: { in: evaluatorIds },
      },
      select: { evaluatorId: true, status: true },
    })
    const settled = new Set(
      existing
        .filter((result: { evaluatorId: string; status: string }) => (
          ['done', 'failed'].includes(result.status)
        ))
        .map((result: { evaluatorId: string; status: string }) => result.evaluatorId),
    )
    evaluatorIds = evaluatorIds.filter((evaluatorId) => !settled.has(evaluatorId))
    if (!(await shouldContinue())) return false
    if (execution) {
      if (evaluatorIds.length) {
        await evaluateEvalExperimentCase(
          run.experimentId,
          run.experimentCaseId,
          run.experiment.user,
          { evaluatorIds, settleExperiment: false },
        )
      }
    } else if (evaluatorIds.length) {
      await prisma.experimentEvalResult.updateMany({
        where: {
          experimentId: run.experimentId,
          caseId: run.experimentCaseId,
          case: { deletedAt: null, benchmarkRuns: { none: { retryOfRunId: run.id } } },
          experiment: { deletedAt: null, status: { not: 'cancelled' } },
          evaluatorId: { in: evaluatorIds },
          status: { in: ['pending', 'running'] },
        },
        data: {
          status: 'failed',
          errorMessage: traceId
            ? 'Agent Trace 尚未入库，无法执行补充评估器'
            : '执行器未返回 Trace ID，无法执行补充评估器',
        },
      })
    }
  }

  if (!(await shouldContinue())) return false
  await settleBenchmarkExperimentStatus(run.experimentId)
  if (input.continueCases) {
    if (!(await shouldContinue())) return false
    await continueExperiment(run.experimentId)
  }
  return true
}

/**
 * 链路在 Case 收尾之后才被接收时，补上 Case 与该次执行的关联。
 *
 * 收尾时链路仍在上传，Case 便没有关联任何执行，诊断等依赖 Case 链路的功能会认为缺少 Trace。
 * 只填补尚未关联的 Case，不覆盖收尾已写入的结果；执行记录尚未入库时先记下链路 ID，读取时再解析。
 */
export async function linkLateBenchmarkTrace(caseRunId: string): Promise<void> {
  const run = await prisma.benchmarkCaseRun.findUnique({
    where: { id: caseRunId },
    select: { id: true, status: true, experimentCaseId: true, runFactsJson: true, experiment: { select: { user: true } } },
  })
  if (!run || !TERMINAL_RUN_STATUSES.includes(run.status)) return
  const facts = parsedObject(run.runFactsJson)
  const traceId = typeof facts.traceId === 'string' ? facts.traceId.trim() : ''
  if (!traceId || facts.harborTraceStatus !== 'accepted') return
  const execution = await findExecution(run.experiment.user, traceId)
  await prisma.experimentCase.updateMany({
    where: { id: run.experimentCaseId, executionId: null, taskId: null, benchmarkRuns: { none: { retryOfRunId: run.id } } },
    data: execution
      ? { executionId: execution.id, taskId: execution.taskId || traceId,
        ...(execution.finalResult ? { actualOutput: execution.finalResult } : {}), traceGenerationError: null }
      : { taskId: traceId },
  })
}

export async function failBenchmarkCaseResults(caseRunId: string, message: string): Promise<void> {
  const run = await prisma.benchmarkCaseRun.findUnique({
    where: { id: caseRunId },
    select: { experimentId: true, experimentCaseId: true, status: true },
  })
  if (!run || run.status === 'cancelled') return
  try {
    await prisma.experimentEvalResult.updateMany({
      where: {
        experimentId: run.experimentId,
        caseId: run.experimentCaseId,
        case: { deletedAt: null, benchmarkRuns: { none: { retryOfRunId: caseRunId } }, experiment: { deletedAt: null } },
        status: { in: ['pending', 'running'] },
      },
      data: { status: 'failed', errorMessage: message },
    })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2021') {
      await prisma.$transaction([
        prisma.experiment.update({ where: { id: run.experimentId }, data: { status: 'failed' } }),
        prisma.benchmarkExperimentBinding.update({
          where: { experimentId: run.experimentId },
          data: { schedulerStatus: 'failed' },
        }),
      ])
      return
    }
    throw error
  }
  await finalizeBenchmarkCase({
    caseRunId,
    runSupplementalEvaluators: false,
    continueCases: true,
  })
}
