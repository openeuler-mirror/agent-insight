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

import { definitionsForTarget, type RuntimeDefinition } from '../../../../packages/agent-runtime/index.cjs';
import { prisma } from '@/lib/storage/prisma';
import { pickDisplayClientIp } from '@/lib/reliability/client-ip';
import {
  deriveStatus,
  parseCapabilities,
  type ClientCapabilities,
  type ClientPlatformCapability,
} from '@/lib/reliability/client-registry';

export type ClientTraceGenerationTarget = {
  workerId: string;
  host: string;
  hostname: string | null;
  platform: string;
  agent: string;
  agentLabel: string;
  traceAgentName?: string;
  models: Array<{ id: string; label: string }>;
  lastSeenAt: string;
  parameterDefinitions?: RuntimeDefinition[];
  supportsSkillSnapshot?: boolean;
  supportsSkillConcurrency?: boolean;
  supportsTriggerRouting?: boolean;
  supportsMultiTurn?: boolean;
  supportsEnvironmentPreparation?: boolean;
};

export function listTraceGenerationPlatforms(
  capabilities: ClientCapabilities,
): ClientPlatformCapability[] {
  return capabilities.platforms.filter((platform) => {
    const actions = new Set([...(capabilities.actions || []), ...(platform.actions || [])]);
    return actions.has('RUN_EXPERIMENT_CASE')
      && platform.runExperimentCase?.returnsTraceId === true
      && platform.runExperimentCase.ready !== false;
  });
}

export type TraceGenerationDiagnostic = {
  clientId?: string; host?: string; platform?: string; code: string; message: string;
};

export type ExperimentTraceAgent = { agentName: string; framework?: 'jiuwenswarm' };

export function isJiuwenEnterpriseAgent(agent: string): boolean {
  return /^jiuwen-ee-[a-f0-9]{32}$/.test(agent);
}

export class ExperimentTraceAgentError extends Error {
  constructor(readonly code: 'JIUWEN_TRACE_AGENT_NAME_MISSING' | 'JIUWEN_TRACE_AGENT_NAME_CONFLICT') {
    super(code === 'JIUWEN_TRACE_AGENT_NAME_MISSING'
      ? '缺少该 Agent 的 Trace 名称映射，请更新并重启 Insight 客户端，等待能力刷新后重试'
      : '该 Agent 的 Trace 名称映射不一致，请刷新相关 Insight 客户端的能力后重试');
    this.name = 'ExperimentTraceAgentError';
  }
}

async function* enterpriseCatalogs(user: string | null, agent?: string) {
  if (!user) return;
  const pageSize = 100;
  let afterId: string | undefined;
  for (;;) {
    const clients: Array<{ id: string; capabilitiesJson: string }> = await prisma.reliabilityClient.findMany({
      where: { user, unboundAt: null, capabilitiesJson: { contains: agent ?? 'jiuwen-ee-' },
        ...(afterId ? { id: { gt: afterId } } : {}) },
      select: { id: true, capabilitiesJson: true },
      orderBy: { id: 'asc' },
      take: pageSize,
    });
    for (const client of clients) yield client.capabilitiesJson;
    if (clients.length < pageSize) return;
    afterId = clients[clients.length - 1].id;
  }
}

export async function loadExperimentTraceAgentResolver(user: string | null, selectedAgent?: string): Promise<(agent: string) => ExperimentTraceAgent> {
  const names = new Map<string, Set<string>>();
  for await (const catalog of enterpriseCatalogs(user, selectedAgent)) {
    for (const platform of parseCapabilities(catalog).platforms) {
      if (platform.id !== 'jiuwenswarm') continue;
      for (const entry of platform.agentCatalog || []) {
        if (selectedAgent && entry.id !== selectedAgent) continue;
        if (!isJiuwenEnterpriseAgent(entry.id) || !entry.traceAgentName) continue;
        const agentNames = names.get(entry.id) || new Set<string>();
        agentNames.add(entry.traceAgentName.toLowerCase() === 'default' ? 'jiuwenswarm' : entry.traceAgentName);
        names.set(entry.id, agentNames);
      }
    }
  }
  return (agent) => {
    if (!isJiuwenEnterpriseAgent(agent)) return { agentName: agent };
    const agentNames = names.get(agent);
    if (!agentNames?.size) throw new ExperimentTraceAgentError('JIUWEN_TRACE_AGENT_NAME_MISSING');
    if (agentNames.size !== 1) throw new ExperimentTraceAgentError('JIUWEN_TRACE_AGENT_NAME_CONFLICT');
    return { agentName: [...agentNames][0], framework: 'jiuwenswarm' };
  };
}

export async function resolveExperimentTraceAgent(user: string | null, agent: string): Promise<ExperimentTraceAgent> {
  if (!isJiuwenEnterpriseAgent(agent)) return { agentName: agent };
  return (await loadExperimentTraceAgentResolver(user, agent))(agent);
}

export async function listClientTraceGenerationAvailability(
  user: string | null,
): Promise<{ targets: ClientTraceGenerationTarget[]; diagnostics: TraceGenerationDiagnostic[] }> {
  if (!user) return { targets: [], diagnostics: [{ code: 'NO_USER', message: '请登录后查看当前账号的客户端' }] };
  const clients = await prisma.reliabilityClient.findMany({
    where: { user, unboundAt: null },
    orderBy: { lastSeenAt: 'desc' },
    take: 100,
  });
  const targets: ClientTraceGenerationTarget[] = [];
  const diagnostics: TraceGenerationDiagnostic[] = [];
  if (!clients.length) diagnostics.push({ code: 'NO_BOUND_CLIENT', message: '当前账号没有绑定客户端；请使用当前账号的安装命令完成常驻客户端注册，Trace 采集器安装成功不代表注册完成' });
  for (const client of clients) {
    const identity = { clientId: client.clientId, host: client.hostname || client.name || client.clientId };
    const status = deriveStatus(client);
    if (status !== 'online') {
      diagnostics.push({ ...identity, code: 'CLIENT_NOT_ONLINE', message: `客户端当前${status === 'disabled' ? '已禁用' : status === 'degraded' ? '连接异常' : '已离线'}，请检查常驻服务及心跳` });
      continue;
    }
    const capabilities = parseCapabilities(client.capabilitiesJson);
    if (!capabilities.platforms.length) diagnostics.push({ ...identity, code: 'DISCOVERY_PENDING', message: '客户端在线，尚未上报 Agent 探测结果' });
    for (const platform of capabilities.platforms) {
      const run = platform.runExperimentCase;
      const actions = [...(capabilities.actions || []), ...(platform.actions || [])];
      const reason = run?.unavailableReason;
      if (run?.ready === false || !actions.includes('RUN_EXPERIMENT_CASE') || !run?.returnsTraceId) {
        diagnostics.push({ ...identity, platform: platform.id, code: 'RUNTIME_UNAVAILABLE', message: reason || '客户端未确认该平台支持执行任务并回传 Trace ID；请检查运行时版本与能力探测结果，必要时更新客户端' });
      } else if (!platform.agents?.length) {
        diagnostics.push({ ...identity, platform: platform.id, code: 'NO_AGENTS', message: '客户端在线，但该平台的 Agent 列表为空；请检查版本兼容性、配置与插件启动日志' });
      }
    }
    for (const platform of listTraceGenerationPlatforms(capabilities)) {
      const host = pickDisplayClientIp({
        reportedIp: client.reportedIp,
        observedIp: client.observedIp,
      }) || client.hostname || client.clientId;
      const models = [
        { id: '', label: '平台默认' },
        ...(platform.models || []).map((model) => ({ id: model, label: model })),
      ];
      for (const agent of platform.agents || []) {
        const entry = platform.agentCatalog?.find(item => item.id === agent);
        if (platform.agentCatalog && (!entry || !entry.ready)) {
          diagnostics.push({ ...identity, platform: platform.id, code: 'AGENT_UNAVAILABLE', message: `${entry?.label || agent}：${entry?.unavailableReason || 'Agent 未就绪'}` });
          continue;
        }
        targets.push({
          workerId: client.clientId,
          host,
          hostname: client.hostname,
          platform: platform.id,
          agent,
          agentLabel: entry?.label || agent,
          ...(entry?.traceAgentName ? { traceAgentName: entry.traceAgentName } : {}),
          models: entry ? [{ id: '', label: '平台默认' }, ...entry.models.map(id => ({ id, label: id }))] : models,
          lastSeenAt: client.lastSeenAt.toISOString(),
          parameterDefinitions: definitionsForTarget(platform.parameterDefinitions || [], platform.id, agent),
          supportsSkillConcurrency: Number(platform.runExperimentCase?.skillSnapshotVersion || 0) >= 5,
          supportsSkillSnapshot: Number(platform.runExperimentCase?.skillSnapshotVersion || 0) >= 1,
          supportsTriggerRouting: Number(platform.runExperimentCase?.skillSnapshotVersion || 0) >= 4,
          supportsMultiTurn: platform.id === 'opencode' && platform.runExperimentCase?.multiTurn === true
            && platform.runExperimentCase.sessionContinuation === true && platform.runExperimentCase.conversationVersion === 1,
          supportsEnvironmentPreparation: capabilities.actions?.includes('PREPARE_EXECUTION_ENVIRONMENT') === true,
        });
      }
    }
  }
  return { targets, diagnostics };
}

export async function listClientTraceGenerationTargets(user: string | null): Promise<ClientTraceGenerationTarget[]> {
  return (await listClientTraceGenerationAvailability(user)).targets;
}
