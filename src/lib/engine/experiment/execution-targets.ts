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
  return listReportedAgentPlatforms(capabilities).filter((platform) => {
    const actions = new Set([...(capabilities.actions || []), ...(platform.actions || [])]);
    return actions.has('RUN_EXPERIMENT_CASE')
      && platform.runExperimentCase?.returnsTraceId === true
      && platform.runExperimentCase.ready !== false;
  });
}

export function listReportedAgentPlatforms(capabilities: ClientCapabilities): ClientPlatformCapability[] {
  return capabilities.platforms.filter(platform => platform.id !== 'harbor');
}

export type TraceGenerationDiagnostic = {
  clientId?: string; host?: string; platform?: string; code: string; message: string;
};

export type ExperimentTraceAgent = { agentName: string; framework?: 'jiuwenswarm' };

export function isJiuwenEnterpriseAgent(agent: string): boolean {
  return /^jiuwen-ee-[a-f0-9]{32}$/.test(agent);
}

export class ExperimentTraceAgentError extends Error {
  readonly code = 'JIUWEN_TRACE_AGENT_NAME_MISSING';
  readonly status = 409;
  constructor() {
    super('缺少该 Agent 的 Trace 名称映射，请更新并重启 Insight 客户端，等待能力刷新后重试');
    this.name = 'ExperimentTraceAgentError';
  }
}

async function* enterpriseCatalogs(user: string | null) {
  if (!user) return;
  const pageSize = 100;
  let afterId: string | undefined;
  for (;;) {
    const clients: Array<{ id: string; capabilitiesJson: string; status: string; lastSeenAt: Date }> = await prisma.reliabilityClient.findMany({
      where: { user, unboundAt: null,
        ...(afterId ? { id: { gt: afterId } } : {}) },
      select: { id: true, capabilitiesJson: true, status: true, lastSeenAt: true },
      orderBy: { id: 'asc' },
      take: pageSize,
    });
    yield* clients;
    if (clients.length < pageSize) return;
    afterId = clients[clients.length - 1].id;
  }
}

export async function loadExperimentTraceAgentResolver(user: string | null, selectedAgent?: string): Promise<(agent: string) => ExperimentTraceAgent> {
  const mappings = new Map<string, { name: string; priority: number }>();
  for await (const client of enterpriseCatalogs(user)) {
    // 在线客户端按稳定的目录遍历顺序择一，避免每次心跳切换查询名称。
    const priority = deriveStatus(client) === 'online' ? Infinity : client.lastSeenAt.getTime();
    for (const platform of parseCapabilities(client.capabilitiesJson).platforms) {
      if (platform.id !== 'jiuwenswarm') continue;
      for (const entry of platform.agentCatalog || []) {
        if (selectedAgent && entry.id !== selectedAgent) continue;
        if (!isJiuwenEnterpriseAgent(entry.id) || !entry.traceAgentName) continue;
        const name = entry.traceAgentName.toLowerCase() === 'default' ? 'jiuwenswarm' : entry.traceAgentName;
        const current = mappings.get(entry.id);
        if (!current || priority > current.priority) {
          mappings.set(entry.id, { name, priority });
        }
      }
    }
    if (selectedAgent && mappings.get(selectedAgent)?.priority === Infinity) break;
  }
  return (agent) => {
    if (!isJiuwenEnterpriseAgent(agent)) return { agentName: agent };
    const mapping = mappings.get(agent);
    if (!mapping) throw new ExperimentTraceAgentError();
    return { agentName: mapping.name, framework: 'jiuwenswarm' };
  };
}

export async function resolveExperimentTraceAgent(user: string | null, agent: string): Promise<ExperimentTraceAgent> {
  if (!isJiuwenEnterpriseAgent(agent)) return { agentName: agent };
  return (await loadExperimentTraceAgentResolver(user, agent))(agent);
}

export async function listClientTraceGenerationAvailability(
  user: string | null,
): Promise<{ targets: ClientTraceGenerationTarget[]; reportedTargets: ClientTraceGenerationTarget[]; diagnostics: TraceGenerationDiagnostic[] }> {
  if (!user) return { targets: [], reportedTargets: [], diagnostics: [{ code: 'NO_USER', message: '请登录后查看当前账号的客户端' }] };
  const clients = await prisma.reliabilityClient.findMany({
    where: { user, unboundAt: null },
    orderBy: { lastSeenAt: 'desc' },
    take: 100,
  });
  const targets: ClientTraceGenerationTarget[] = [];
  const reportedTargets: ClientTraceGenerationTarget[] = [];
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
    for (const platform of listReportedAgentPlatforms(capabilities)) {
      const run = platform.runExperimentCase;
      const actions = [...(capabilities.actions || []), ...(platform.actions || [])];
      const reason = run?.unavailableReason;
      if (run?.ready === false || !actions.includes('RUN_EXPERIMENT_CASE') || !run?.returnsTraceId) {
        diagnostics.push({ ...identity, platform: platform.id, code: 'RUNTIME_UNAVAILABLE', message: reason || '客户端未确认该平台支持执行任务并回传 Trace ID；请检查运行时版本与能力探测结果，必要时更新客户端' });
      } else if (!platform.agents?.length) {
        diagnostics.push({ ...identity, platform: platform.id, code: 'NO_AGENTS', message: '客户端在线，但该平台的 Agent 列表为空；请检查版本兼容性、配置与插件启动日志' });
      }
    }
    const tracePlatforms = new Set(listTraceGenerationPlatforms(capabilities));
    for (const platform of listReportedAgentPlatforms(capabilities)) {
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
        const target = {
          workerId: client.clientId,
          host,
          hostname: client.hostname,
          platform: platform.id,
          agent,
          agentLabel: entry?.label || agent,
          models: entry ? [{ id: '', label: '平台默认' }, ...entry.models.map(id => ({ id, label: id }))] : models,
          lastSeenAt: client.lastSeenAt.toISOString(),
          parameterDefinitions: definitionsForTarget(platform.parameterDefinitions || [], platform.id, agent),
          supportsSkillConcurrency: Number(platform.runExperimentCase?.skillSnapshotVersion || 0) >= 5,
          supportsSkillSnapshot: Number(platform.runExperimentCase?.skillSnapshotVersion || 0) >= 1,
          supportsTriggerRouting: Number(platform.runExperimentCase?.skillSnapshotVersion || 0) >= 4,
          supportsMultiTurn: platform.id === 'opencode' && platform.runExperimentCase?.multiTurn === true
            && platform.runExperimentCase.sessionContinuation === true && platform.runExperimentCase.conversationVersion === 1,
          supportsEnvironmentPreparation: capabilities.actions?.includes('PREPARE_EXECUTION_ENVIRONMENT') === true,
        };
        reportedTargets.push(target);
        if (tracePlatforms.has(platform)) targets.push(target);
      }
    }
  }
  return { targets, reportedTargets, diagnostics };
}

export async function listClientTraceGenerationTargets(user: string | null): Promise<ClientTraceGenerationTarget[]> {
  return (await listClientTraceGenerationAvailability(user)).targets;
}
