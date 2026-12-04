import {isStorageCoreEnabled} from '@/lib/storage-core/mode';
import {withCoreExperimentMutationRoute,getCoreExperimentContext,requireCoreExperimentContext} from '@/lib/storage-core/experiments';
import {requestCore} from '@/lib/storage-core/server';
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

import type { RuntimeDefinition } from '../../../../../packages/agent-runtime/index.cjs';
// 实验向导 ① 步：候选 Agent 下拉 —— distinct Execution.agentName（root trace），按出现次数降序。
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/storage/prisma';
import { resolveUser } from '@/lib/auth/auth';
import { buildExecutionOwnershipWhere } from '@/lib/agent-ownership';
import { listWorkerExecutionTargets } from '@/lib/fault-injection/worker-protocol';
import { listClientTraceGenerationAvailability } from '@/lib/engine/experiment/execution-targets';
import { canonicalExperimentAgentName, JIUWEN_AGENT_NAME, JIUWEN_DEFAULT_AGENT_NAME } from '@/lib/engine/experiment/agent-identity';
import { bindCoreReadIdentity, withCoreReadRetry } from '@/lib/storage-core/read-retry';

export const dynamic = 'force-dynamic';

export async function GET(req: Request):Promise<Response> {
  if(isStorageCoreEnabled()&&!getCoreExperimentContext()?.compatibilityRoute)return withCoreExperimentMutationRoute(req,GET);
  try {
    const url = new URL(req.url);
    const { username } = await resolveUser(req, url.searchParams.get('user'));
    if (!username) {
      return NextResponse.json({ error: 'user is required' }, { status: 401 });
    }
    const userFilter = username ? { user: username } : {};
    const userOwnershipWhere = getCoreExperimentContext()?{}:await buildExecutionOwnershipWhere('user');

    const [grouped, faultInjectionTargets, genericTraceAvailability] = await Promise.all([
      getCoreExperimentContext()?coreAgentGroups(req).catch(error => {
        console.warn('[Experiment Agent History]', error);
        return null;
      }):prisma.execution.groupBy({
      by: ['agentName', 'framework'],
      where: {
        ...userFilter,
        isSubagent: false,
        agentName: { not: null },
        AND: [userOwnershipWhere],
      },
      _count: { agentName: true },
      orderBy: { _count: { agentName: 'desc' } },
      take: 200,
      }),
      listWorkerExecutionTargets(username),
      listClientTraceGenerationAvailability(username),
    ]);

    type CandidateTarget = (typeof faultInjectionTargets)[number] & {
      reportedByClient: boolean;
      supportsGenericTrace: boolean;
      supportsSkillSnapshot?: boolean;
      supportsTriggerRouting?: boolean;
      supportsMultiTurn?: boolean;
      supportsFaultInjection: boolean;
      supportsEnvironmentPreparation: boolean;
      parameterDefinitions: RuntimeDefinition[];
    };
    type Candidate = {
      name: string;
      traces: number;
      frameworks: Set<string>;
      targets: CandidateTarget[];
    };
    const byName = new Map<string, Candidate>();
    for (const row of grouped ?? []) {
      const framework = String(row.framework || '').trim();
      const name = canonicalExperimentAgentName(framework, String(row.agentName || ''));
      if (!name) continue;
      const current = byName.get(name) || {
        name,
        traces: 0,
        frameworks: new Set<string>(),
        targets: [],
      };
      current.traces += row._count.agentName;
      if (framework) current.frameworks.add(framework);
      byName.set(name, current);
    }
    const attachTarget = (
      target: (typeof faultInjectionTargets)[number] & { parameterDefinitions?: RuntimeDefinition[]; supportsEnvironmentPreparation?: boolean },
      capability: 'generic' | 'reported' | 'fault-injection',
    ) => {
      const name = canonicalExperimentAgentName(target.platform, target.agent);
      if (!name || name === 'ras-judge') return;
      const current = byName.get(name) || {
        name,
        traces: 0,
        frameworks: new Set<string>(),
        targets: [],
      };
      current.frameworks.add(target.platform);
      const existing = current.targets.find((item) =>
        item.workerId === target.workerId && item.platform === target.platform);
      if (existing) {
        existing.reportedByClient ||= capability !== 'fault-injection';
        existing.supportsGenericTrace ||= capability === 'generic';
        if (capability === 'generic') existing.parameterDefinitions = target.parameterDefinitions || [];
        if (capability === 'generic') existing.supportsSkillSnapshot = Boolean((target as { supportsSkillSnapshot?: boolean }).supportsSkillSnapshot);
        if (capability === 'generic') existing.supportsTriggerRouting = Boolean((target as { supportsTriggerRouting?: boolean }).supportsTriggerRouting);
        if (capability === 'generic') existing.supportsMultiTurn = Boolean((target as { supportsMultiTurn?: boolean }).supportsMultiTurn);
        existing.supportsFaultInjection ||= capability === 'fault-injection';
        existing.supportsEnvironmentPreparation ||= target.supportsEnvironmentPreparation === true;
        const models = new Map(existing.models.map((model) => [model.id, model]));
        for (const model of target.models) models.set(model.id, model);
        existing.models = Array.from(models.values());
      } else {
        current.targets.push({
          ...target,
          reportedByClient: capability !== 'fault-injection',
          agentLabel: target.platform === JIUWEN_AGENT_NAME && target.agentLabel === JIUWEN_DEFAULT_AGENT_NAME
            ? name : target.agentLabel,
          supportsGenericTrace: capability === 'generic',
          supportsSkillSnapshot: capability === 'generic' && Boolean((target as { supportsSkillSnapshot?: boolean }).supportsSkillSnapshot),
          supportsTriggerRouting: capability === 'generic' && Boolean((target as { supportsTriggerRouting?: boolean }).supportsTriggerRouting),
          supportsMultiTurn: capability === 'generic' && Boolean((target as { supportsMultiTurn?: boolean }).supportsMultiTurn),
          supportsFaultInjection: capability === 'fault-injection',
          supportsEnvironmentPreparation: target.supportsEnvironmentPreparation === true,
          parameterDefinitions: target.parameterDefinitions || [],
        });
      }
      byName.set(name, current);
    };
    for (const target of genericTraceAvailability.targets) {
      attachTarget(target, 'generic');
    }
    for (const target of faultInjectionTargets) {
      attachTarget(target, 'fault-injection');
    }
    const traceTargets = new Set(genericTraceAvailability.targets);
    for (const target of genericTraceAvailability.reportedTargets) {
      if (!traceTargets.has(target)) attachTarget(target, 'reported');
    }
    const hasRunnableJiuwen = Array.from(byName.values()).some((candidate) =>
      candidate.targets.some((target) => target.platform === 'jiuwenswarm' && target.supportsGenericTrace));
    const agents = Array.from(byName.values())
      .filter((candidate) => !(
        hasRunnableJiuwen
        && candidate.frameworks.size === 1
        && candidate.frameworks.has('jiuwenswarm')
        && !candidate.targets.some((target) => target.platform === 'jiuwenswarm')
      ))
      .sort((a, b) => b.traces - a.traces || b.targets.length - a.targets.length || a.name.localeCompare(b.name))
      .filter((candidate, index) => index < 50 || candidate.targets.some(target => target.reportedByClient))
      .map((item) => ({
        name: item.name,
        ...(item.targets.some(target => target.reportedByClient && target.agentLabel !== item.name)
          ? { label: item.targets.find(target => target.reportedByClient)?.agentLabel }
          : {}),
        traces: item.traces,
        frameworks: Array.from(item.frameworks).sort(),
        executable: item.targets.some(target => target.supportsGenericTrace || target.supportsFaultInjection),
        targets: item.targets.map((target) => ({
          workerId: target.workerId,
          host: target.host,
          hostname: target.hostname,
          platform: target.platform,
          agent: target.agent,
          models: target.models,
          lastSeenAt: target.lastSeenAt,
          reportedByClient: target.reportedByClient,
          supportsGenericTrace: target.supportsGenericTrace,
          supportsSkillSnapshot: target.supportsSkillSnapshot,
          supportsTriggerRouting: target.supportsTriggerRouting,
          supportsMultiTurn: target.supportsMultiTurn,
          supportsFaultInjection: target.supportsFaultInjection,
          supportsEnvironmentPreparation: target.supportsEnvironmentPreparation,
          parameterDefinitions: target.parameterDefinitions,
        })),
      }));

    const traceGenerationDiagnostics = [...genericTraceAvailability.diagnostics];
    if (grouped === null) {
      traceGenerationDiagnostics.unshift({
        code: 'HISTORICAL_TRACE_UNAVAILABLE',
        message: '历史 Trace 候选暂时无法加载。你可以继续选择在线客户端的 Agent。',
      });
    }
    return NextResponse.json({ agents, traceGenerationDiagnostics });
  } catch (error) {
    console.error('[Experiment Agents Error]', error);
    return NextResponse.json({ error: 'Failed to load agents' }, { status: 500 });
  }
}

async function coreAgentGroups(req: Request) {
  const { actor, options } = requireCoreExperimentContext();
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(8_000)]);
  return withCoreReadRetry(new Request(req, { signal }), async () => {
    bindCoreReadIdentity(actor);
    const query = new URLSearchParams({ workspace_id: actor.workspace, ownership: 'user', summary: 'agentGroups' });
    const { data } = await requestCore(`/v1/compat/observe/data?${query}`, {
      token: actor.token, signal, responseLimit: 1024 * 1024,
    }, options.fetcher || fetch);
    const groups = (data.value as { agentGroups?: unknown } | undefined)?.agentGroups;
    if (!Array.isArray(groups) || groups.length > 200 || !groups.every(group =>
      group && typeof group.agentName === 'string' && typeof group.framework === 'string' &&
      Number.isSafeInteger(group.traces) && group.traces > 0)) {
      throw new Error('Invalid historical Agent summary');
    }
    return groups.map(({ agentName, framework, traces }) => ({ agentName, framework, _count: { agentName: traces } }));
  });
}
