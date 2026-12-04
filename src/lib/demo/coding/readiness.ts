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

import { prisma } from '@/lib/storage/prisma';
import { deriveStatus, parseCapabilities } from '@/lib/reliability/client-registry';
import { getUserSettings } from '@/lib/storage/server-config';
import { readDemoCore } from './core';
import type { DemoClientView, DemoReadiness } from './types';

const DEMO_ACTION = 'RUN_DEMO_STEP';

function platformView(capabilities: ReturnType<typeof parseCapabilities>) {
  const platforms = Array.isArray(capabilities.platforms) ? capabilities.platforms : [];
  const opencode = platforms.find(item => String(item.id || '') === 'opencode');
  return {
    hasOpenCode: Boolean(opencode) && opencode?.runExperimentCase?.ready !== false,
    supportsDemo: Array.isArray(capabilities.actions) && capabilities.actions.map(String).includes(DEMO_ACTION),
  };
}

export async function listDemoClients(user: string): Promise<DemoClientView[]> {
  const rows = await prisma.reliabilityClient.findMany({
    where: { user, unboundAt: null },
    orderBy: { lastSeenAt: 'desc' },
    take: 20,
  });
  return rows.map((row: any) => {
    const capabilities = parseCapabilities(row.capabilitiesJson);
    const view = platformView(capabilities);
    return {
      clientId: row.clientId,
      hostname: row.hostname,
      lastSeenAt: row.lastSeenAt.toISOString(),
      status: deriveStatus(row),
      supportsDemo: view.supportsDemo,
      hasOpenCode: view.hasOpenCode,
      agentVersion: row.agentVersion,
    };
  });
}

export async function buildReadiness(user: string, selectedClientId?: string | null): Promise<DemoReadiness> {
  const [traceCount, settings, clients] = await Promise.all([
    readDemoCore<{ stats: { total: number } }>('observe/data', { traceUser: user, paginated: '1', listPart: 'stats' }).then(result => result.stats.total),
    getUserSettings(user),
    listDemoClients(user),
  ]);
  const modelReady = Array.isArray(settings.configs) && settings.configs.length > 0;
  const usable = clients.filter(client => client.status === 'online' && client.supportsDemo && client.hasOpenCode);
  const selected = selectedClientId && clients.some(client => client.clientId === selectedClientId)
    ? selectedClientId
    : usable.length === 1 ? usable[0].clientId : null;
  return {
    access: {
      ready: traceCount > 0,
      traceCount,
      ...(traceCount > 0 ? {} : { reason: '还没有收到任何 Trace，请先完成客户端接入' }),
    },
    model: {
      ready: modelReady,
      ...(modelReady ? {} : { reason: '尚未注册分析模型，请先在模型注册中配置' }),
    },
    clients,
    selectedClientId: selected,
  };
}

export async function pickDemoClient(user: string, clientId: string | null): Promise<DemoClientView> {
  const clients = await listDemoClients(user);
  const target = clientId
    ? clients.find(client => client.clientId === clientId)
    : clients.filter(client => client.status === 'online' && client.supportsDemo && client.hasOpenCode).length === 1
      ? clients.filter(client => client.status === 'online' && client.supportsDemo && client.hasOpenCode)[0]
      : undefined;
  if (!target) {
    throw Object.assign(new Error(clientId ? '目标客户端不存在或已解绑' : '没有唯一的可用客户端，请显式选择'), {
      code: clientId ? 'DEMO_CLIENT_NOT_FOUND' : 'DEMO_CLIENT_REQUIRED',
      status: 409,
    });
  }
  if (target.status !== 'online') {
    throw Object.assign(new Error('目标客户端离线'), { code: 'DEMO_CLIENT_OFFLINE', status: 409 });
  }
  if (!target.supportsDemo) {
    throw Object.assign(new Error('客户端版本不支持示例执行，请升级客户端或使用命令行'), {
      code: 'DEMO_CLIENT_UNSUPPORTED',
      status: 409,
    });
  }
  if (!target.hasOpenCode) {
    throw Object.assign(new Error('客户端未检测到可用的 OpenCode 运行环境'), {
      code: 'DEMO_OPENCODE_UNAVAILABLE',
      status: 409,
    });
  }
  return target;
}
