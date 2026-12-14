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

import { createHash } from 'node:crypto'

import { BenchmarkProtocolError } from './errors'
import { validateExecution, validateProfile, type ExecutionProfile, type ExecutionSpec } from '../execution.cjs'
import { validatePublicBundleSpec } from '../../../services/executor/src/public-bundle.cjs'
import { validateZsoftTasksSpec } from '../../../services/executor/src/zsoft-tasks.cjs'
import { normalizeAgentOptions, type AgentOptions } from '../../agent-runtime/index.cjs'
import { validateHarborJob, type HarborJobSelection } from '../harbor-job.cjs'
export type { AgentOptions } from '../../agent-runtime/index.cjs'

export function normalizeBenchmarkAgentOptions(value: unknown): AgentOptions | undefined {
  try { return normalizeAgentOptions(value) }
  catch (error) {
    throw new BenchmarkProtocolError('AGENT_OPTIONS_INVALID', error instanceof Error ? error.message : 'Agent 参数不合法')
  }
}

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue }

export type BenchmarkArtifactContract = {
  name: string
  mediaType: string
  collector: string
  maxBytes: number
}

export type BenchmarkDatasetProfile = {
  key: string
  displayName: string
  acceptedExtensions: readonly string[]
  acceptedSourceKinds?: readonly ('file' | 'directory')[]
  expectedCaseCount?: number
  version?: string
}

export type BenchmarkPresentationFormat =
  | 'plain'
  | 'percentage'
  | 'bytes'
  | 'duration-ms'
  | 'date-time'

export type BenchmarkPresentationColumn = {
  path: string
  label: string
  type: 'text' | 'code' | 'number' | 'boolean'
  width?: number
  format?: BenchmarkPresentationFormat
  truncate?: number
  description?: string
}

export type BenchmarkArtifactPresentation = {
  source: 'submission' | 'evidence'
  name?: string
  kind?: string
  label: string
  order: number
}

export type BenchmarkPresentation = {
  execution?: {
    notice?: string
  }
  evaluator?: {
    displayName: string
    description: string
    runMode: string
    outputDescription: string
  }
  caseTable: {
    searchPaths: readonly string[]
    searchPlaceholder?: string
    columns: readonly BenchmarkPresentationColumn[]
  }
  referencePanel?: {
    title: string
    description: string
    columns: readonly BenchmarkPresentationColumn[]
  }
  result?: {
    primaryMetric: {
      path: string
      label: string
      type: 'text' | 'code' | 'number' | 'boolean'
      aggregateLabel?: string
      trueLabel?: string
      falseLabel?: string
      format?: BenchmarkPresentationFormat
      precision?: number
      unit?: string
    }
  }
  artifacts?: readonly BenchmarkArtifactPresentation[]
}

/**
 * Robustness class of a reliability perturbation, as the client catalog declares it (FAULT, STRUCT, …).
 * Validated against the catalog when an evaluation is created, so a new class needs no platform type change.
 */
export type ReliabilityClass = string

/** Reliability configuration frozen when a Harbor reliability evaluation is created. */
export type FrozenReliabilityConfig = {
  catalogVersion: string
  classes: ReliabilityClass[]
  /** Expanded subtypes and the class each belongs to. */
  conditions: Record<string, ReliabilityClass>
  baselineRepeats: number
  perturbedRepeats: number
  perturbTools: string[]
  maxInjections: number
}

/** What one reliability run asks the client for (``benchmark.py --reliability``). */
export type ReliabilityRunRequest = {
  condition: string
  perturbTools: string[]
  maxInjections: number
}

/** Evidence and metric inputs the client returns for one reliability run. */
export type ReliabilityEvidence = {
  contract: string
  condition: string
  strict: boolean
  decided: number
  applied: number
  modelFeedbackConfirmed: number
  providerErrors: number
  failedChecks: { check: string; detail: string }[]
  tools: string[] | null
  complete: boolean
  /** Harbor or its watchdog stopped the agent at the answer deadline. */
  answerTimedOut?: boolean
  agentSeconds: number | null
}

export interface BenchmarkDatasetPreparer {
  profileKey: string
  prepareSource(): Promise<{ sourcePath: string; name?: string }>
}

export interface BenchmarkDatasetLoader {
  loadCases(sourcePath: string): AsyncIterable<JsonValue>
}

export type BenchmarkManifest = {
  adapterKey: string
  displayName: string
  supportsAgentExecution?: boolean
  protocols: {
    agentTask: 'agent-task/v1'
    evaluation: 'benchmark-evaluation/v1'
  }
  requiredCapabilities: readonly string[]
  defaultTimeoutSeconds: number
  requiredArtifacts: readonly BenchmarkArtifactContract[]
  schemas: {
    case: JsonValue
    rawResult: JsonValue
  }
  evaluation: {
    evaluatorKey: string
    defaultTimeoutSeconds: number
    defaultResources: { cpu: number; memoryMiB: number }
  }
  result: {
    primaryMetric: {
      key: string
      aggregation: 'boolean-rate' | 'mean'
    }
  }
  dataset?: {
    profiles: readonly BenchmarkDatasetProfile[]
  }
  presentation?: BenchmarkPresentation
}

export type BenchmarkRunConfig = {
  executionProfile?: ExecutionProfile
  executionArch?: 'amd64' | 'arm64'
  executionConcurrency?: number
  harborSnapshotJob?: boolean
  harborAgentTimeoutOverrideSeconds?: number
  platform: string
  agent: string
  model?: string
  timeoutSeconds: number
  reliability?: FrozenReliabilityConfig
  agentOptions?: AgentOptions
}

export type BenchmarkRunContext = {
  runId: string
  experimentId: string
  caseId: string
}

export type AgentTaskEnvelope = {
  execution?: ExecutionSpec
  schemaVersion: 'agent-task/v1'
  benchmark: { key: string }
  context: BenchmarkRunContext
  task: {
    instruction: string
    benchmarkPayload: JsonValue
  }
  workspace: {
    provider: 'harbor'
    bundle: string
    harborJob?: never
    repository?: never
    revision?: never
  } | {
    provider: 'harbor'
    harborJob: HarborJobSelection
    bundle?: never
    repository?: never
    revision?: never
  } | {
    provider: 'git'
    repository: string
    revision: string
  } | {
    provider: 'public-bundle'
    taskId: string
    digest: string
    repository?: never
    revision?: never
  } | {
    provider: 'zsoft-tasks'
    taskId: string
    repository?: never
    revision?: never
  }
  policy: {
    workspaceWrite: 'allow'
    hiddenDataAccess: 'deny'
    network: 'deny' | 'client-default'
  }
  submission: {
    requiredArtifacts: BenchmarkArtifactContract[]
  }
  agentConfig: Omit<BenchmarkRunConfig, 'reliability'> & {
    nativeAgent?: string
    reliability?: ReliabilityRunRequest & { catalogVersion: string }
  }
}

export type SplitCaseResult<TPublic extends JsonValue, TPrivate extends JsonValue> = {
  externalCaseId: string
  publicPayload: TPublic
  privatePayload: TPrivate
  catalogProjection: {
    input: string
    values: { [key: string]: JsonValue }
    tags?: readonly string[]
  }
  publicFingerprint: string
  privateFingerprint: string
}

export type BuildAgentTaskInput<TPublic extends JsonValue> = {
  publicPayload: TPublic
  runConfig: BenchmarkRunConfig
  context: BenchmarkRunContext
}

export interface BenchmarkPreExecutionAdapter<
  TRaw = unknown,
  TPublic extends JsonValue = JsonValue,
  TPrivate extends JsonValue = JsonValue,
> {
  readonly manifest: BenchmarkManifest
  validateAndSplitCase(raw: TRaw): SplitCaseResult<TPublic, TPrivate>
  buildAgentTask(input: BuildAgentTaskInput<TPublic>): AgentTaskEnvelope
}

const FORBIDDEN_TASK_KEYS = new Set([
  'command',
  'shell',
  'args',
  'executable',
  'token',
  'credential',
  'privatepayload',
])

function normalizeJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(normalizeJson)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, normalizeJson(item)]),
    )
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new BenchmarkProtocolError('JSON_VALUE_INVALID', 'JSON 数字必须是有限值')
  }
  return value
}

export function canonicalJson(value: JsonValue): string {
  return JSON.stringify(normalizeJson(value))
}

export function fingerprintJson(value: JsonValue): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`
}

function taskValue(value: AgentTaskEnvelope): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function scanForbiddenKeys(value: JsonValue, allowRuntimeValues: boolean, segments: string[] = [], path = '$'): void {
  if (allowRuntimeValues && segments.length === 3
    && segments[0] === 'agentConfig' && segments[1] === 'agentOptions' && segments[2] === 'values') return
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanForbiddenKeys(item, allowRuntimeValues, [...segments, String(index)], `${path}[${index}]`))
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_TASK_KEYS.has(key.toLowerCase())) {
      throw new BenchmarkProtocolError(
        'TASK_FORBIDDEN_FIELD',
        `任务包含禁止字段 ${path}.${key}`,
      )
    }
    scanForbiddenKeys(item, allowRuntimeValues, [...segments, key], `${path}.${key}`)
  }
}

export function validateTaskEnvelope(
  task: AgentTaskEnvelope,
  context: BenchmarkRunContext,
  manifest: BenchmarkManifest,
): void {
  if (task.execution) {
    try {
      validateExecution(task.execution)
      if (task.agentConfig.executionProfile) validateProfile(task.agentConfig.executionProfile)
      const target = task.execution.profile.targets.find(item => item.platform === task.agentConfig.platform)
      if (!target?.agents.includes(task.agentConfig.agent) || task.policy.network !== task.execution.profile.network) throw new Error('执行环境与 Agent 或网络策略不匹配')
    } catch (error) { throw new BenchmarkProtocolError('EXECUTION_PROFILE_INVALID', (error as Error).message) }
  }
  if (task.schemaVersion !== 'agent-task/v1') {
    throw new BenchmarkProtocolError('TASK_SCHEMA_INVALID', '任务协议标识不受支持')
  }
  if (
    task.context.runId !== context.runId
    || task.context.experimentId !== context.experimentId
    || task.context.caseId !== context.caseId
  ) {
    throw new BenchmarkProtocolError('TASK_CONTEXT_MISMATCH', '任务上下文与运行记录不一致')
  }
  if (task.benchmark.key !== manifest.adapterKey) {
    throw new BenchmarkProtocolError('TASK_ADAPTER_MISMATCH', '任务 Adapter key 不一致')
  }
  if (!task.task.instruction.trim() || task.task.instruction.length > 64 * 1024) {
    throw new BenchmarkProtocolError('TASK_INSTRUCTION_INVALID', '任务说明为空或超限')
  }
  if (canonicalJson(task.task.benchmarkPayload).length > 256 * 1024) {
    throw new BenchmarkProtocolError('TASK_PAYLOAD_TOO_LARGE', '任务公开数据超过 256 KiB')
  }
  if (task.workspace.provider === 'harbor') {
    if (task.benchmark.key !== 'harbor' || Boolean(task.workspace.bundle) === Boolean(task.workspace.harborJob)) {
      throw new BenchmarkProtocolError('TASK_WORKSPACE_INVALID', 'Harbor 任务包契约不合法')
    }
    if (task.workspace.harborJob) {
      try { validateHarborJob(task.workspace.harborJob, context.runId) }
      catch (error) { throw new BenchmarkProtocolError('TASK_WORKSPACE_INVALID', (error as Error).message) }
    }
  } else if (task.workspace.provider === 'zsoft-tasks') {
    try { validateZsoftTasksSpec(task.workspace) }
    catch { throw new BenchmarkProtocolError('TASK_WORKSPACE_INVALID', 'ZSoft 任务目录契约不合法') }
  } else if (task.workspace.provider === 'public-bundle') {
    try { validatePublicBundleSpec(task.workspace) }
    catch { throw new BenchmarkProtocolError('TASK_WORKSPACE_INVALID', '公开任务包契约不合法') }
  } else if (task.workspace.provider === 'git') {
  let repository: URL
  try {
    repository = new URL(task.workspace.repository)
  } catch {
    throw new BenchmarkProtocolError('TASK_REPOSITORY_INVALID', '仓库地址不合法')
  }
  if (
    repository.protocol !== 'https:'
    || repository.hostname !== 'github.com'
    || repository.username
    || repository.password
    || repository.search
    || repository.hash
  ) {
    throw new BenchmarkProtocolError('TASK_REPOSITORY_INVALID', '仓库地址必须是 GitHub HTTPS 地址')
  }
  if (!/^[0-9a-f]{40}$/i.test(task.workspace.revision)) {
    throw new BenchmarkProtocolError('TASK_REVISION_INVALID', '仓库 revision 必须是 40 位 commit SHA')
  }
  } else {
    throw new BenchmarkProtocolError('TASK_WORKSPACE_INVALID', '工作区类型不受支持')
  }
  const expectedArtifacts = canonicalJson(manifest.requiredArtifacts as unknown as JsonValue)
  const actualArtifacts = canonicalJson(task.submission.requiredArtifacts as unknown as JsonValue)
  if (expectedArtifacts !== actualArtifacts) {
    throw new BenchmarkProtocolError('TASK_ARTIFACT_CONTRACT_MISMATCH', '提交物契约与 Manifest 不一致')
  }
  if (
    manifest.protocols.agentTask !== task.schemaVersion
    || !task.submission.requiredArtifacts.every((artifact) => (
      /^[a-z0-9][a-z0-9._/-]{0,127}$/.test(artifact.collector)
      && Number.isInteger(artifact.maxBytes)
      && artifact.maxBytes > 0
    ))
    ||
    !task.agentConfig.platform.trim()
    || !task.agentConfig.agent.trim()
    || !Number.isInteger(task.agentConfig.timeoutSeconds)
    || task.agentConfig.timeoutSeconds < 1
  ) {
    throw new BenchmarkProtocolError('TASK_AGENT_CONFIG_INVALID', 'Agent 配置不合法')
  }
  const agentOptions = normalizeBenchmarkAgentOptions(task.agentConfig.agentOptions)
  scanForbiddenKeys(taskValue(task), agentOptions?.version === 2)
}

export function benchmarkDispatchDigest(input: {
  runId: string
  task: AgentTaskEnvelope
  callbackBaseUrl: string
  timeoutSeconds: number
  callbackHeaders?: { 'x-agent-insight-callback-token': string }
}): `sha256:${string}` {
  return fingerprintJson({runId:input.runId,task:input.task,callbackBaseUrl:input.callbackBaseUrl,timeoutSeconds:input.timeoutSeconds} as unknown as JsonValue)
}
