import { reliabilityRunRequest } from './reliability-catalog'
// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import { fingerprintJson, type AgentTaskEnvelope, type BuildAgentTaskInput, type JsonValue } from '../../../packages/benchmark-protocol/src/contracts'
import type { BenchmarkAdapter } from '../../../packages/benchmark-protocol/src/evaluation-contracts'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { harborAgentForTarget } from '../../../packages/benchmark-protocol/environment.cjs'
import { harborCommand } from './harbor-command'
import { parseMetricDefinitions } from './metric-presentation'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { validateHarborJob } from '../../../packages/benchmark-protocol/harbor-job.cjs'

const answer = { name: 'answer.zip', collector: 'harbor', mediaType: 'application/zip', maxBytes: 32 * 1024 * 1024 }
export const harborTrialArtifact = { name: 'harbor-trial.json', collector: 'harbor', mediaType: 'application/json', maxBytes: 32 * 1024 * 1024 }

function caseReference(raw: unknown) {
  const row = raw as { taskId?: unknown; datasetVersion?: unknown; input?: unknown; metricDefinitions?: unknown; agentTimeouts?: unknown } | null
  if (!row || typeof row.taskId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}(?:\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127})?$/.test(row.taskId)
    || typeof row.datasetVersion !== 'string' || !/^[a-f0-9]{64}$/.test(row.datasetVersion) || typeof row.input !== 'string' || !row.input.trim()) {
    throw new BenchmarkProtocolError('HARBOR_CASE_INVALID', 'Harbor Task 索引缺少有效的任务标识、版本或题面')
  }
  const metrics = parseMetricDefinitions(row.metricDefinitions)
  const agentTimeouts = Array.isArray(row.agentTimeouts) ? row.agentTimeouts.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return []
    const { step, seconds } = item as { step?: unknown; seconds?: unknown }
    if (seconds !== null && (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0)) return []
    return [{ ...(typeof step === 'string' ? { step } : {}), seconds }]
  }) : []
  const reference = { taskId: row.taskId, datasetVersion: row.datasetVersion, ...(Object.keys(metrics).length ? { metricDefinitions: metrics } : {}) }
  return { instruction: row.input, reference, agentTimeouts }
}

export async function harborExecutionBudget(cases: Record<string, JsonValue>[], agentTimeoutSeconds: number) {
  const datasetVersion = cases[0]?.datasetVersion
  if (typeof datasetVersion !== 'string' || cases.some(item => item.datasetVersion !== datasetVersion || typeof item.taskId !== 'string')) {
    throw new BenchmarkProtocolError('HARBOR_REFERENCE_INVALID', '执行预算需要同一数据集快照的题目')
  }
  const directory = await mkdtemp(path.join(tmpdir(), 'insight-harbor-budget-'))
  try {
    const plan = path.join(directory, 'selection.json')
    await writeFile(plan, JSON.stringify({ datasetVersion, agentTimeoutSeconds, taskIds: cases.map(item => item.taskId) }), { mode: 0o600 })
    const { timeoutSeconds } = await harborCommand(['dataset-execution-budget', plan]).catch(() => {
      throw new BenchmarkProtocolError('HARBOR_EXECUTION_BUDGET_UNAVAILABLE', '无法从 Harbor 题目快照读取执行时限配置', 409)
    })
    if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < agentTimeoutSeconds || timeoutSeconds > 86_400) {
      throw new BenchmarkProtocolError('HARBOR_EXECUTION_BUDGET_INVALID', 'Harbor 单题的环境准备、作答和评分预算合计必须在 24 小时以内', 400)
    }
    return timeoutSeconds as number
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function buildHarborAgentTask(input: BuildAgentTaskInput<JsonValue>, rawCase: unknown, source: Record<string, unknown>, group?: { runId: string; rawCase: unknown }[], condition?: string): Promise<AgentTaskEnvelope> {
  const { reference, instruction } = caseReference(rawCase)
  const config = input.runConfig
  const reliability = reliabilityRunRequest(config.reliability, condition ?? null)
  if (reference.datasetVersion !== source.datasetVersion) {
    throw new BenchmarkProtocolError('HARBOR_REFERENCE_INVALID', 'Case 与数据集的 Task 引用不一致')
  }
  const agent = config.platform === 'harbor' ? config.agent : harborAgentForTarget(config.platform, config.agent)
  if (!agent || !config.model) throw new BenchmarkProtocolError('EXECUTION_TARGET_UNAVAILABLE', '请选择支持 Benchmark 的 Agent 和模型', 409)
  const mirrorArgs = typeof source.hub === 'string' ? ['--hub', source.hub]
    : source.benchmarkKey === 'swe-bench/swe-bench-verified' ? ['--benchmark-key', source.benchmarkKey] : []
  let workspace: AgentTaskEnvelope['workspace']
  let opencodeCommand: string | undefined
  if (group) {
    const directory = await mkdtemp(path.join(tmpdir(), 'insight-harbor-job-'))
    try {
      const plan = path.join(directory, 'selection.json')
      const cases = group.map(member => {
        const { reference: task } = caseReference(member.rawCase)
        if (task.datasetVersion !== reference.datasetVersion) throw new BenchmarkProtocolError('HARBOR_REFERENCE_INVALID', 'Job 包含不同数据集版本')
        return { runId: member.runId, taskId: task.taskId }
      })
      await writeFile(plan, JSON.stringify({ datasetVersion: reference.datasetVersion, cases }), { mode: 0o600 })
      const selection = {
        source: 'snapshot' as const,
        ...(typeof source.hub === 'string' ? { hub: source.hub }
          : typeof source.benchmarkKey === 'string' ? { benchmarkKey: source.benchmarkKey } : {}),
        executionConcurrency: config.executionConcurrency ?? 1,
        agentTimeoutOverrideSeconds: config.harborAgentTimeoutOverrideSeconds,
        cases: await harborCommand(['dataset-task-specs', plan]),
      }
      validateHarborJob(selection, input.context.runId)
      workspace = { provider: 'harbor', harborJob: selection }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  } else {
    const result = await harborCommand(['dispatch-bundle', '--dataset-version', reference.datasetVersion,
      ...mirrorArgs, '--task', reference.taskId, '--agent', agent, '--model', config.model, '--run-id', input.context.runId,
      ...(reliability ? ['--reliability', JSON.stringify(reliability)] : [])])
    workspace = { provider: 'harbor', bundle: result.bundle }
    opencodeCommand = result.opencodeCommand
  }
  return {
    schemaVersion: 'agent-task/v1',
    benchmark: { key: 'harbor' },
    context: input.context,
    task: { instruction: opencodeCommand || instruction, benchmarkPayload: reference },
    workspace,
    policy: { workspaceWrite: 'allow', hiddenDataAccess: 'deny', network: 'client-default' },
    submission: { requiredArtifacts: [group ? harborTrialArtifact : answer] },
    agentConfig: {
      platform: 'harbor', agent, model: config.model, timeoutSeconds: config.timeoutSeconds,
      ...(!group && config.harborAgentTimeoutOverrideSeconds !== undefined
        ? { harborAgentTimeoutOverrideSeconds: config.harborAgentTimeoutOverrideSeconds } : {}),
      ...(reliability && config.reliability ? { reliability: { ...reliability, catalogVersion: config.reliability.catalogVersion } } : {}),
      ...(agent === 'jiuwenswarm-enterprise' && config.platform !== 'harbor' ? { nativeAgent: config.agent } : {}),
    },
  }
}

export const harborAdapter: BenchmarkAdapter = {
  manifest: {
    adapterKey: 'harbor',
    displayName: 'Benchmark',
    protocols: { agentTask: 'agent-task/v1', evaluation: 'benchmark-evaluation/v1' },
    requiredCapabilities: [],
    defaultTimeoutSeconds: 1800,
    requiredArtifacts: [answer],
    schemas: { case: { type: 'object' }, rawResult: { type: 'object' } },
    evaluation: { evaluatorKey: 'harbor', defaultTimeoutSeconds: 3600, defaultResources: { cpu: 1, memoryMiB: 256 } },
    result: { primaryMetric: { key: 'reward', aggregation: 'mean' } },
  },
  validateAndSplitCase(raw) {
    const { reference, instruction, agentTimeouts } = caseReference(raw)
    return {
      externalCaseId: reference.taskId,
      publicPayload: reference,
      privatePayload: {},
      catalogProjection: {
        input: instruction,
        values: { externalCaseId: reference.taskId, ...(agentTimeouts.length ? { harborAgentTimeouts: agentTimeouts } : {}) },
      },
      publicFingerprint: fingerprintJson(reference),
      privateFingerprint: fingerprintJson({}),
    }
  },
  buildAgentTask() {
    throw new BenchmarkProtocolError('HARBOR_BUNDLE_REQUIRED', 'Harbor Task 需要已冻结的快照')
  },
  async validateSubmission({ artifacts }) {
    const descriptor = artifacts[0]?.descriptor
    if (artifacts.length !== 1 || descriptor.name !== answer.name || descriptor.mediaType !== answer.mediaType || descriptor.sizeBytes > answer.maxBytes) {
      throw new BenchmarkProtocolError('SUBMISSION_INVALID', 'Harbor 作答包不符合提交契约')
    }
  },
  buildEvaluationRequest({ context, artifacts, runConfig }) {
    return {
      protocolVersion: 'benchmark-evaluation/v1', evaluationId: context.evaluationRunId, executionRunId: context.executionRunId,
      context: { experimentId: context.experimentId, caseId: context.caseId, datasetContentHash: context.datasetContentHash },
      benchmark: { key: 'harbor' }, evaluator: { key: 'harbor' }, artifacts: [...artifacts], payload: {},
      limits: { timeoutSeconds: runConfig.timeoutSeconds, cpu: runConfig.cpu, memoryMiB: runConfig.memoryMiB },
    }
  },
  normalizeResult({ completion }) {
    const rewards = completion.status === 'completed' ? completion.rawResult as Record<string, number> : {}
    const reward = rewards.reward
    const error = completion.error?.message
    return {
      status: completion.status === 'completed' ? 'done' : 'failed',
      score: typeof reward === 'number' && reward >= 0 && reward <= 1 ? reward * 100 : null,
      ...(reward === 1 || reward === 0 ? { verdict: reward === 1 ? 'pass' : 'fail' } : {}),
      ...(typeof reward === 'number' ? { primaryMetric: { key: 'reward', value: reward, aggregation: 'mean' } } : {}),
      summary: error ?? JSON.stringify(rewards),
      ...(error ? { errorMessage: error } : {}),
      evidence: { artifactIds: completion.evidenceArtifactIds }, nativeMetrics: rewards, points: [],
    }
  },
}
