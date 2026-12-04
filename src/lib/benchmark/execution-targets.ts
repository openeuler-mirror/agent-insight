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

import type { BenchmarkManifest } from '../../../packages/benchmark-protocol/src/contracts'
import { resolveAgentOptions } from '../../../packages/agent-runtime/index.cjs'
import type { ReliabilityClient } from '@prisma/client'

import { listReportedAgentPlatforms } from '@/lib/engine/experiment/execution-targets'
import { DEFAULT_BINDINGS, type ExecutionProfile } from '../../../packages/benchmark-protocol/execution.cjs'
import type { RuntimeDefinition } from '../../../packages/agent-runtime/index.cjs'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import {
  deriveServiceHealth,
  deriveStatus,
  parseCapabilities,
  type ClientPlatformCapability,
  type ClientStatus,
  type ServiceHealth,
} from '@/lib/reliability/client-registry'
import { prisma } from '@/lib/storage/prisma'

export type BenchmarkExecutionTarget = {
  clientId: string
  name: string
  hostname: string | null
  os: string | null
  arch: string | null
  platform: string
  agents: string[]
  models: string[]
  executionProfile?: ExecutionProfile
  agentCatalog?: ClientPlatformCapability['agentCatalog']
  parameterDefinitions: RuntimeDefinition[]
  status: ClientStatus
  serviceHealth: ServiceHealth
  ready: boolean
  canPrepare: boolean
  unavailableReasons: string[]
  missingCapabilities: string[]
  lastSeenAt: Date
}

function inspectPlatforms(client: ReliabilityClient, legacy = false): BenchmarkExecutionTarget[] {
  const capabilities = parseCapabilities(client.capabilitiesJson)
  const status = deriveStatus(client)
  const serviceHealth = deriveServiceHealth(client)
  const platforms = legacy
    ? capabilities.platforms.filter(platform => platform.id === 'harbor')
    : listReportedAgentPlatforms(capabilities)
  const unavailableReasons = [
    ...(status !== 'online' ? [`客户端状态不可用：${status}`] : []),
    ...(serviceHealth !== 'healthy' ? ['客户端服务未就绪'] : []),
  ]
  return platforms.map(platform => ({
    clientId: client.clientId,
    name: client.name,
    hostname: client.hostname,
    os: client.os,
    arch: client.arch,
    platform: platform.id,
    agents: (platform.agents || []).filter(agent => !platform.agentCatalog
      || platform.agentCatalog.some(entry => entry.id === agent && entry.ready)),
    models: [...new Set(platform.models || [])],
    agentCatalog: platform.agentCatalog,
    parameterDefinitions: platform.parameterDefinitions || [],
    status,
    serviceHealth,
    ready: unavailableReasons.length === 0,
    canPrepare: capabilities.actions?.includes('PREPARE_EXECUTION_ENVIRONMENT') === true,
    unavailableReasons,
    missingCapabilities: [],
    lastSeenAt: client.lastSeenAt,
  }))
}

export function inspectBenchmarkExecutionTargets(client: ReliabilityClient, manifest?: BenchmarkManifest): BenchmarkExecutionTarget[] {
  return manifest && manifest.adapterKey !== 'harbor' ? inspectLegacyBenchmarkTargets(client, manifest) : inspectPlatforms(client)
}

export async function listBenchmarkExecutionTargets(
  user: string,
  manifest?: BenchmarkManifest,
): Promise<BenchmarkExecutionTarget[]> {
  const clients = await prisma.reliabilityClient.findMany({
    where: { user, unboundAt: null },
    orderBy: { lastSeenAt: 'desc' },
    take: 100,
  }) as ReliabilityClient[]
  return clients.flatMap(client => inspectBenchmarkExecutionTargets(client, manifest))
}

export function assertBenchmarkExecutionTarget(
  client: ReliabilityClient,
  targetOrManifest: { platform: string; agent: string } | BenchmarkManifest,
  request?: { platform: string; agent: string; agentOptions?: unknown },
): BenchmarkExecutionTarget {
  const manifest = 'adapterKey' in targetOrManifest ? targetOrManifest : undefined
  if (manifest && manifest.adapterKey !== 'harbor') return assertLegacyBenchmarkTarget(client, manifest, request!)
  const input = request ?? targetOrManifest as { platform: string; agent: string }
  const target = inspectPlatforms(client, input.platform === 'harbor').find(item => (
    item.platform === input.platform && item.agents.includes(input.agent)
  ))
  if (!target) {
    throw new BenchmarkProtocolError(
      'EXECUTION_TARGET_UNAVAILABLE',
      '所选客户端未上报该 Agent，请刷新后重新选择',
      409,
    )
  }
  if (!target.ready) {
    throw new BenchmarkProtocolError(
      'EXECUTOR_NOT_READY',
      target.unavailableReasons.join('；') || '执行客户端当前不可用',
      409,
    )
  }
  return target
}

function componentReady(value: unknown): boolean {
  if (value === true) return true
  if (!value || typeof value !== 'object') return false
  return (value as Record<string, unknown>).ready !== false
}

export function benchmarkAgentRuntimeCapability(platform: string): string {
  return `agent-runtime/${platform}/v1`
}

function inspectLegacyBenchmarkTargets(
  client: ReliabilityClient,
  manifest: BenchmarkManifest,
): BenchmarkExecutionTarget[] {
  if (manifest.supportsAgentExecution === false) return []
  const capabilities = parseCapabilities(client.capabilitiesJson)
  const status = deriveStatus(client)
  const serviceHealth = deriveServiceHealth(client)

  return capabilities.platforms.filter((platform) => {
    const actions = new Set([...(capabilities.actions || []), ...(platform.actions || [])])
    return platform.version !== 'enterprise-ws-v1' && actions.has('RUN_BENCHMARK_CASE') && (
      platform.runBenchmarkCase?.returnsTraceId === true
      || platform.runExperimentCase?.returnsTraceId === true
    )
  }).flatMap((platform) => {
    const actions = new Set([...(capabilities.actions || []), ...(platform.actions || [])])
    const candidates = capabilities.executionProfiles?.filter(item => item.benchmarks.includes(manifest.adapterKey) && item.profile.targets.some(target => target.platform === platform.id)) || []
    const profileCapability = candidates.length === 1 ? candidates[0] : undefined
    const bindings = capabilities.executionBindings ?? DEFAULT_BINDINGS
    const matchingBindings = bindings.filter(item => item.benchmarks.includes(manifest.adapterKey) && item.platforms.includes(platform.id))
    const ambiguous = candidates.length > 1 || matchingBindings.length > 1
    const expectedProfile = matchingBindings.length === 1 ? matchingBindings[0].profile : undefined
    const readiness = profileCapability?.targetReadiness?.[platform.id] || profileCapability
    const agents = [...new Set(profileCapability?.profile.targets.find(target => target.platform === platform.id)?.agents || platform.agents || [])]
    if (!agents.length) return []
    const requiresProfile = Boolean(candidates.length || matchingBindings.length)
    const requiredCapabilities = [
      ...manifest.requiredCapabilities,
      ...(requiresProfile ? ['execution-backend/v1'] : [benchmarkAgentRuntimeCapability(platform.id)]),
      ...(manifest.adapterKey === 'zsoft-l1' && platform.id.endsWith('-mcts') ? ['mcts-zsoft-export/v1'] : []),
      ...(manifest.adapterKey === 'swe-bench' && platform.id.endsWith('-mcts')
        && Object.hasOwn(capabilities.components || {}, 'mcts-swe-bench/v1') ? ['mcts-swe-bench/v1'] : []),
    ]
    const missingCapabilities = [...new Set(requiredCapabilities)].filter(
      capability => !componentReady(capabilities.components?.[capability]),
    )
    const unavailableReasons = [
      ambiguous ? '多个执行 Profile 匹配同一目标，请明确执行配置绑定' : '',
      expectedProfile && profileCapability && profileCapability.profile.key !== expectedProfile ? '执行 Profile 与客户端绑定不一致' : '',
      status !== 'online' ? `客户端状态不可用：${status}` : '',
      serviceHealth !== 'healthy' ? '客户端服务未就绪' : '',
      !actions.has('RUN_BENCHMARK_CASE') ? '客户端版本不支持 Benchmark 控制指令' : '',
      readiness && !readiness.ready ? readiness.note || '执行环境未就绪' : '',
      requiresProfile && !profileCapability ? '该 Benchmark 缺少所绑定的执行 Profile，请检查客户端配置与能力上报' : '',
      ...missingCapabilities.map(capability => `缺少 ${capability}`),
    ].filter(Boolean)

    return [{
      ...(profileCapability ? { executionProfile: profileCapability.profile } : {}),
      clientId: client.clientId,
      name: client.name,
      hostname: client.hostname,
      os: client.os,
      arch: client.arch,
      platform: platform.id,
      agents,
      models: [...new Set(profileCapability?.profile.models.length ? profileCapability.profile.models : platform.models || [])],
      parameterDefinitions: platform.parameterDefinitions || [],
      status,
      serviceHealth,
      ready: unavailableReasons.length === 0,
      canPrepare: status === 'online' && serviceHealth === 'healthy' && Boolean(capabilities.actions?.includes('PREPARE_EXECUTION_ENVIRONMENT')),
      unavailableReasons,
      missingCapabilities,
      lastSeenAt: client.lastSeenAt,
    }]
  })
}

function assertLegacyBenchmarkTarget(
  client: ReliabilityClient,
  manifest: BenchmarkManifest,
  input: { platform: string; agent: string; agentOptions?: unknown },
): BenchmarkExecutionTarget {
  const target = inspectLegacyBenchmarkTargets(client, manifest).find(item => (
    item.platform === input.platform && item.agents.includes(input.agent)
  ))
  if (!target) {
    throw new BenchmarkProtocolError(
      'EXECUTION_TARGET_UNAVAILABLE',
      '所选客户端未上报可执行的 Benchmark platform 与 agent 组合，或该平台不能安全回传 Trace ID',
      409,
    )
  }
  if (target.missingCapabilities.length) {
    throw new BenchmarkProtocolError(
      'EXECUTOR_CAPABILITY_MISSING',
      `所选执行器缺少能力：${target.missingCapabilities.join(', ')}`,
      409,
      false,
      { missing: target.missingCapabilities.join(', ') },
    )
  }
  if (!target.ready) {
    throw new BenchmarkProtocolError(
      'EXECUTOR_NOT_READY',
      target.unavailableReasons.join('；') || '执行客户端当前不可用',
      409,
    )
  }
  try { resolveAgentOptions(target.parameterDefinitions, input.platform, input.agent, input.agentOptions) }
  catch (error) {
    throw new BenchmarkProtocolError((error as { code?: string }).code || 'AGENT_OPTIONS_INVALID', (error as Error).message, 409)
  }
  return target
}
