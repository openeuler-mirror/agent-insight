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

import type { ReliabilityClient } from '@prisma/client'

import { listReportedAgentPlatforms } from '@/lib/engine/experiment/execution-targets'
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

export function inspectBenchmarkExecutionTargets(client: ReliabilityClient): BenchmarkExecutionTarget[] {
  return inspectPlatforms(client)
}

export async function listBenchmarkExecutionTargets(
  user: string,
): Promise<BenchmarkExecutionTarget[]> {
  const clients = await prisma.reliabilityClient.findMany({
    where: { user, unboundAt: null },
    orderBy: { lastSeenAt: 'desc' },
    take: 100,
  }) as ReliabilityClient[]
  return clients.flatMap(client => inspectBenchmarkExecutionTargets(client))
}

export function assertBenchmarkExecutionTarget(
  client: ReliabilityClient,
  input: { platform: string; agent: string },
): BenchmarkExecutionTarget {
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
