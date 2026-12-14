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

import { datasetMirrorArgs } from './verified-dataset'
import { parseExecutionConcurrency } from '@/lib/engine/experiment/execution-concurrency'
import { harborCommand } from './harbor-command'
import { platformBenchmarkConfig } from './project-config'
import type {
  AgentTaskEnvelope,
  BenchmarkRunConfig,
  JsonValue,
} from '../../../packages/benchmark-protocol/src/contracts'
import type { Prisma } from '@prisma/client'
import {
  benchmarkDispatchDigest,
  canonicalJson,
  fingerprintJson,
} from '../../../packages/benchmark-protocol/src/contracts'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { harborAgentForTarget } from '../../../packages/benchmark-protocol/environment.cjs'
import { reliabilityRunRequest } from './reliability-catalog'
import { prisma } from '@/lib/storage/prisma'

import { assertBenchmarkExecutionTarget } from './execution-targets'

const ACTIVE_RUN_STATUSES = [
  'preparing',
  'dispatching',
  'dispatch_unknown',
  'running_agent',
  'collecting',
  'uploading',
  'cleaning',
]

function parseJson<T>(json: string, errorCode: string): T {
  try {
    return JSON.parse(json) as T
  } catch {
    throw new BenchmarkProtocolError(errorCode, '冻结的 Benchmark 数据不是合法 JSON')
  }
}

export async function prepareNextBenchmarkCaseRun(input: {
  experimentId: string
  callbackOrigin: string
}): Promise<{ runId: string } | null> {
  const { assertExperimentActive } = await import('@/lib/engine/experiment/cancellation-context');
  await assertExperimentActive(input.experimentId);
  const candidate = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const locked = await tx.benchmarkExperimentBinding.updateMany({
      where: { experimentId: input.experimentId, experiment: { status: 'running', deletedAt: null } },
      data: { schedulerStatus: 'running' },
    })
    if (!locked.count) return null
    const binding = await tx.benchmarkExperimentBinding.findUnique({ where: { experimentId: input.experimentId } })
    const concurrency = parseExecutionConcurrency(parseJson<BenchmarkRunConfig>(binding!.runConfigJson, 'BENCHMARK_RUN_CONFIG_INVALID').executionConcurrency)
    const active = await tx.benchmarkCaseRun.count({ where: { experimentId: input.experimentId, status: { in: ACTIVE_RUN_STATUSES } } })
    if (active >= concurrency) return null
    const scheduling = platformBenchmarkConfig().scheduling
    const budget = scheduling.maxPendingEvaluations
    const occupied = await tx.benchmarkCaseRun.count({ where: { status: { in: [...ACTIVE_RUN_STATUSES, 'submitted'] } } })
    if (occupied >= budget) return null
    const userBudget = scheduling.maxPendingEvaluationsPerUser
    const experiment = await tx.experiment.findUnique({ where: { id: input.experimentId }, select: { user: true } })
    if (await tx.benchmarkCaseRun.count({ where: { experiment: { user: experiment!.user }, status: { in: [...ACTIVE_RUN_STATUSES, 'submitted'] } } }) >= userBudget) return null
    const next = await tx.benchmarkCaseRun.findFirst({
      where: { experimentId: input.experimentId, status: 'pending', experimentCase: { deletedAt: null } },
      orderBy: { ordinal: 'asc' }, select: { id: true },
    })
    if (!next) return null
    const claimed = await tx.benchmarkCaseRun.updateMany({
      where: { id: next.id, status: 'pending' },
      data: { status: 'preparing', failureCode: null, failureMessage: null },
    })
    return claimed.count === 1 ? next : null
  })
  if (!candidate) return null

  try {
    const run = await prisma.benchmarkCaseRun.findUnique({
      where: { id: candidate.id },
      include: {
        datasetCase: true,
        experimentCase: { select: { reliabilityCondition: true } },
        experiment: { include: { benchmarkBinding: true } },
      },
    })
    const binding = run?.experiment.benchmarkBinding
    const datasetCase = run?.datasetCase
    if (!run || !binding || !datasetCase) {
      throw new BenchmarkProtocolError('BENCHMARK_RUN_SNAPSHOT_MISSING', '运行所需的冻结数据不存在')
    }
    if (binding.adapterKey !== run.adapterKey) {
      throw new BenchmarkProtocolError('BENCHMARK_ADAPTER_MISMATCH', '实验与 Run 的 Adapter 不一致')
    }
    const dataset = await prisma.benchmarkDataset.findUnique({ where: { id: binding.datasetId } })
    if (!dataset || dataset.contentHash !== binding.datasetContentHash) {
      throw new BenchmarkProtocolError('BENCHMARK_DATASET_CHANGED', '实验绑定的数据集内容已变化')
    }

    const rawCase = parseJson<JsonValue>(datasetCase.rawCaseJson, 'BENCHMARK_RAW_CASE_INVALID')
    if (fingerprintJson(rawCase) !== datasetCase.sourceFingerprint) {
      throw new BenchmarkProtocolError('BENCHMARK_RAW_CASE_CHANGED', 'Case 原始快照指纹不一致')
    }
    const runConfig = parseJson<BenchmarkRunConfig>(
      binding.runConfigJson,
      'BENCHMARK_RUN_CONFIG_INVALID',
    )
    if (run.adapterKey !== 'harbor') throw new BenchmarkProtocolError('HARBOR_DATASET_REQUIRED', '仅支持派发 Harbor Task')
    const reference = JSON.parse(datasetCase.publicPayloadJson)
    const source = JSON.parse(dataset.sourceJson)
    if (reference.taskId !== datasetCase.externalCaseId || reference.datasetVersion !== source.datasetVersion) {
      throw new BenchmarkProtocolError('HARBOR_REFERENCE_INVALID', 'Case 与数据集的 Task 引用不一致')
    }
    const client = await prisma.reliabilityClient.findFirst({ where: { clientId: run.clientId, user: run.experiment.user, unboundAt: null } })
    if (!client) throw new BenchmarkProtocolError('EXECUTOR_NOT_FOUND', '执行客户端不存在', 404)
    assertBenchmarkExecutionTarget(client, runConfig)
    const agent = runConfig.platform === 'harbor' ? runConfig.agent : harborAgentForTarget(runConfig.platform, runConfig.agent)
    if (!agent) throw new BenchmarkProtocolError('EXECUTION_TARGET_UNAVAILABLE', '所选 Agent 尚未接入 Benchmark 执行环境', 409)
    // 可靠性评测：条件来自用例，扰动参数来自创建时冻结的配置。
    const { reliability: frozen, ...plainRunConfig } = runConfig
    const reliability = reliabilityRunRequest(frozen, run.experimentCase.reliabilityCondition)
    const agentConfig = {
      ...plainRunConfig, platform: 'harbor', agent,
      ...(agent === 'jiuwenswarm-enterprise' && runConfig.platform !== 'harbor' ? { nativeAgent: runConfig.agent } : {}),
      ...(reliability && frozen ? { reliability: { ...reliability, catalogVersion: frozen.catalogVersion } } : {}),
    }
    const { bundle, opencodeCommand } = await harborCommand(['dispatch-bundle', '--dataset-version', reference.datasetVersion,
      ...await datasetMirrorArgs(dataset), '--task', reference.taskId, '--agent', agent, '--model', runConfig.model!, '--run-id', run.id,
      ...(reliability ? ['--reliability', JSON.stringify(reliability)] : [])])
    const task: AgentTaskEnvelope = {
      schemaVersion: 'agent-task/v1', benchmark: { key: 'harbor' },
      context: { runId: run.id, experimentId: run.experimentId, caseId: run.experimentCaseId },
      task: { instruction: opencodeCommand || reference.taskId, benchmarkPayload: reference },
      workspace: { provider: 'harbor', bundle },
      policy: { workspaceWrite: 'allow', hiddenDataAccess: 'deny', network: 'client-default' },
      submission: { requiredArtifacts: [{ name: 'answer.zip', collector: 'harbor', mediaType: 'application/zip', maxBytes: 32 * 1024 * 1024 }] },
      agentConfig,
    }
    const callbackBaseUrl = new URL(
      `${input.callbackOrigin.replace(/\/$/, '')}/api/benchmark/v1/runs/${encodeURIComponent(run.id)}`,
    ).toString()
    const digest = benchmarkDispatchDigest({
      runId: run.id,
      task,
      callbackBaseUrl,
      timeoutSeconds: runConfig.timeoutSeconds,
    })
    const request = {
      runId: run.id,
      requestDigest: digest,
      task,
      callbackBaseUrl,
      timeoutSeconds: runConfig.timeoutSeconds,
    }

    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const updated = await tx.benchmarkCaseRun.updateMany({
        where: { id: run.id, status: 'preparing' },
        data: {
          status: 'dispatching',
          publicPayloadJson: datasetCase.publicPayloadJson,
          taskEnvelopeJson: canonicalJson(task as unknown as JsonValue),
          taskDigest: digest,
        },
      })
      if (updated.count !== 1) {
        throw new BenchmarkProtocolError('BENCHMARK_RUN_CLAIM_LOST', 'Run 准备锁已失效', 409)
      }
      await tx.benchmarkDispatchOutbox.create({
        data: {
          runId: run.id,
          requestJson: canonicalJson(request as unknown as JsonValue),
          requestDigest: digest,
        },
      })
    })
    return { runId: run.id }
  } catch (error) {
    const protocolError = error instanceof BenchmarkProtocolError
      ? error
      : new BenchmarkProtocolError(
          'BENCHMARK_PREPARATION_FAILED',
          error instanceof Error ? error.message : 'Benchmark Run 准备失败',
        )
    await prisma.benchmarkCaseRun.updateMany({
      where: { id: candidate.id, status: 'preparing' },
      data: {
        status: 'blocked',
        failureCode: protocolError.code,
        failureMessage: protocolError.message,
        finishedAt: new Date(),
      },
    })
    throw protocolError
  }
}
