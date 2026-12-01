// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import { fingerprintJson, type AgentTaskEnvelope, type BuildAgentTaskInput, type JsonValue } from '../../../packages/benchmark-protocol/src/contracts'
import type { BenchmarkAdapter } from '../../../packages/benchmark-protocol/src/evaluation-contracts'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { harborAgentForTarget } from '../../../packages/benchmark-protocol/environment.cjs'
import { harborCommand } from './harbor-command'
import { parseMetricDefinitions } from './metric-presentation'

const answer = { name: 'answer.zip', collector: 'harbor', mediaType: 'application/zip', maxBytes: 32 * 1024 * 1024 }

function caseReference(raw: unknown) {
  const row = raw as { taskId?: unknown; datasetVersion?: unknown; input?: unknown; metricDefinitions?: unknown } | null
  if (!row || typeof row.taskId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}(?:\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127})?$/.test(row.taskId)
    || typeof row.datasetVersion !== 'string' || !/^[a-f0-9]{64}$/.test(row.datasetVersion) || typeof row.input !== 'string' || !row.input.trim()) {
    throw new BenchmarkProtocolError('HARBOR_CASE_INVALID', 'Harbor Task 索引缺少有效的任务标识、版本或题面')
  }
  const metrics = parseMetricDefinitions(row.metricDefinitions)
  const reference = { taskId: row.taskId, datasetVersion: row.datasetVersion, ...(Object.keys(metrics).length ? { metricDefinitions: metrics } : {}) }
  return { instruction: row.input, reference }
}

export async function buildHarborAgentTask(input: BuildAgentTaskInput<JsonValue>, rawCase: unknown, source: Record<string, unknown>): Promise<AgentTaskEnvelope> {
  const { reference, instruction } = caseReference(rawCase)
  const config = input.runConfig
  if (reference.datasetVersion !== source.datasetVersion) {
    throw new BenchmarkProtocolError('HARBOR_REFERENCE_INVALID', 'Case 与数据集的 Task 引用不一致')
  }
  const agent = config.platform === 'harbor' ? config.agent : harborAgentForTarget(config.platform, config.agent)
  if (!agent || !config.model) throw new BenchmarkProtocolError('EXECUTION_TARGET_UNAVAILABLE', '请选择支持 Benchmark 的 Agent 和模型', 409)
  const mirrorArgs = typeof source.hub === 'string' ? ['--hub', source.hub]
    : source.benchmarkKey === 'swe-bench/swe-bench-verified' ? ['--benchmark-key', source.benchmarkKey] : []
  const { bundle, opencodeCommand } = await harborCommand(['dispatch-bundle', '--dataset-version', reference.datasetVersion,
    ...mirrorArgs, '--task', reference.taskId, '--agent', agent, '--model', config.model, '--run-id', input.context.runId])
  return {
    schemaVersion: 'agent-task/v1',
    benchmark: { key: 'harbor' },
    context: input.context,
    task: { instruction: opencodeCommand || instruction, benchmarkPayload: reference },
    workspace: { provider: 'harbor', bundle },
    policy: { workspaceWrite: 'allow', hiddenDataAccess: 'deny', network: 'client-default' },
    submission: { requiredArtifacts: [answer] },
    agentConfig: {
      platform: 'harbor', agent, model: config.model, timeoutSeconds: config.timeoutSeconds,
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
    const { reference, instruction } = caseReference(raw)
    return {
      externalCaseId: reference.taskId,
      publicPayload: reference,
      privatePayload: {},
      catalogProjection: { input: instruction, values: { externalCaseId: reference.taskId } },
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
