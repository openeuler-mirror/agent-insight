import {withCoreExperimentMutationRoute,requireCoreExperimentContext,type CoreExperimentContext} from '@/lib/storage-core/experiments';
import {readCoreExperimentTraces} from '@/lib/storage-core/experiment-traces';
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
import { resolveUser } from '@/lib/auth/auth';
import { listWorkerExecutionTargets } from '@/lib/fault-injection/worker-protocol';
import { ExperimentTraceAgentError, isJiuwenEnterpriseAgent, listClientTraceGenerationAvailability, loadExperimentTraceAgentResolver } from '@/lib/engine/experiment/execution-targets';
import { listBenchmarkAdapters } from '@/lib/benchmark/adapter-registry';
import { listBenchmarkExecutionTargets } from '@/lib/benchmark/execution-targets';
import { canonicalExperimentAgentName } from '@/lib/engine/experiment/agent-identity';
import { bindCoreReadIdentity, withCoreReadRetry } from '@/lib/storage-core/read-retry';

export const dynamic = 'force-dynamic';

export function GET(req: Request): Promise<Response> {
  return withCoreExperimentMutationRoute(req, listAgents);
}

async function listAgents(req: Request): Promise<Response> {
  try {
    const url = new URL(req.url);
    const { username } = await resolveUser(req, url.searchParams.get('user'));
    if (!username) {
      return NextResponse.json({ error: 'user is required' }, { status: 401 });
    }
    const [grouped, faultInjectionTargets, genericTraceAvailability, benchmarkTargets] = await Promise.all([
      withCoreReadRetry(req, () => {
        const context = requireCoreExperimentContext();
        bindCoreReadIdentity(context.actor);
        return coreAgentGroups(context);
      }),
      listWorkerExecutionTargets(username),
      listClientTraceGenerationAvailability(username),
      Promise.all(listBenchmarkAdapters().map(async (manifest) => (
            (await listBenchmarkExecutionTargets(username, manifest)).map((target) => ({
              ...target,
              adapterKey: manifest.adapterKey,
            }))
          ))).then((groups) => groups.flat()),
    ]);

    type CandidateTarget = (typeof faultInjectionTargets)[number] & {
      supportsGenericTrace: boolean;
      supportsSkillSnapshot?: boolean;
      supportsTriggerRouting?: boolean;
      supportsMultiTurn?: boolean;
      supportsFaultInjection: boolean;
      supportsBenchmark: boolean;
      benchmarkKeys: string[];
      preparableBenchmarkKeys: string[];
      supportsEnvironmentPreparation: boolean;
      benchmarkUnavailableReason: string | null;
      benchmarkUnavailableReasons: Record<string, string>;
      parameterDefinitions: RuntimeDefinition[];
      benchmarkEnvironments?: Record<string, { profile: NonNullable<(typeof benchmarkTargets)[number]['executionProfile']>; models: Array<{ id: string; label: string }> }>;
    };
    type Candidate = {
      name: string;
      traces: number;
      frameworks: Set<string>;
      targets: CandidateTarget[];
    };
    const byName = new Map<string, Candidate>();
    for (const row of grouped.slice(0, 200)) {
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
      capability: 'generic' | 'fault-injection' | 'benchmark',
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
        existing.supportsGenericTrace ||= capability === 'generic';
        if (capability === 'generic') existing.parameterDefinitions = target.parameterDefinitions || [];
        if (capability === 'generic') existing.supportsSkillSnapshot = Boolean((target as { supportsSkillSnapshot?: boolean }).supportsSkillSnapshot);
        if (capability === 'generic') existing.supportsTriggerRouting = Boolean((target as { supportsTriggerRouting?: boolean }).supportsTriggerRouting);
        if (capability === 'generic') existing.supportsMultiTurn = Boolean((target as { supportsMultiTurn?: boolean }).supportsMultiTurn);
        existing.supportsFaultInjection ||= capability === 'fault-injection';
        existing.supportsEnvironmentPreparation ||= target.supportsEnvironmentPreparation === true;
        if (capability !== 'benchmark') {
          const models = new Map(existing.models.map((model) => [model.id, model]));
          for (const model of target.models) models.set(model.id, model);
          existing.models = Array.from(models.values());
        }
      } else {
        current.targets.push({
          ...target,
          supportsGenericTrace: capability === 'generic',
          supportsSkillSnapshot: capability === 'generic' && Boolean((target as { supportsSkillSnapshot?: boolean }).supportsSkillSnapshot),
          supportsTriggerRouting: capability === 'generic' && Boolean((target as { supportsTriggerRouting?: boolean }).supportsTriggerRouting),
          supportsMultiTurn: capability === 'generic' && Boolean((target as { supportsMultiTurn?: boolean }).supportsMultiTurn),
          supportsFaultInjection: capability === 'fault-injection',
          supportsBenchmark: false,
          benchmarkKeys: [],
          preparableBenchmarkKeys: [],
          supportsEnvironmentPreparation: target.supportsEnvironmentPreparation === true,
          benchmarkUnavailableReason: '该执行目标未上报 Benchmark 所需能力',
          benchmarkUnavailableReasons: {},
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
    for (const target of benchmarkTargets) {
      for (const agent of target.agents) {
        attachTarget({
          workerId: target.clientId,
          host: target.hostname || target.name || target.clientId,
          hostname: target.hostname,
          platform: target.platform,
          agent,
          agentLabel: agent,
          models: [
            { id: '', label: '平台默认' },
            ...target.models.map((id) => ({ id, label: id })),
          ],
          lastSeenAt: target.lastSeenAt.toISOString(),
          parameterDefinitions: target.parameterDefinitions,
        }, 'benchmark');
      }
    }
    for (const candidate of byName.values()) {
      for (const target of candidate.targets) {
        const matchingBenchmarks = benchmarkTargets.filter((item) => (
          item.clientId === target.workerId
          && item.platform === target.platform
          && item.agents.includes(target.agent)
        ));
        if (!matchingBenchmarks.length) continue;
        for (const benchmark of matchingBenchmarks) {
          if (benchmark.canPrepare) {
            target.supportsEnvironmentPreparation = true;
            if (!target.preparableBenchmarkKeys.includes(benchmark.adapterKey)) target.preparableBenchmarkKeys.push(benchmark.adapterKey);
          }
          if (!benchmark.ready) {
            target.benchmarkUnavailableReasons[benchmark.adapterKey] = [...new Set(benchmark.unavailableReasons)].join('；') || 'Benchmark 执行目标未就绪';
          }
          if (benchmark.ready && !target.benchmarkKeys.includes(benchmark.adapterKey)) {
            target.benchmarkKeys.push(benchmark.adapterKey);
          }
          if (benchmark.ready || benchmark.canPrepare) target.parameterDefinitions = benchmark.parameterDefinitions;
          if ((benchmark.ready || benchmark.canPrepare) && benchmark.executionProfile) {
            target.benchmarkEnvironments ||= {};
            target.benchmarkEnvironments[benchmark.adapterKey] = { profile: benchmark.executionProfile, models: [{ id: '', label: '平台默认' }, ...benchmark.models.map(id => ({ id, label: id }))] };
          }
        }
        target.supportsBenchmark = target.benchmarkKeys.length > 0;
        target.benchmarkUnavailableReason = target.supportsBenchmark
          ? null
          : matchingBenchmarks.flatMap((item) => item.unavailableReasons).join('；') || 'Benchmark 执行目标未就绪';
      }
    }

    const enterpriseCandidates = Array.from(byName.values()).filter(candidate => isJiuwenEnterpriseAgent(candidate.name));
    if (enterpriseCandidates.length) {
      const resolveTraceAgent = await loadExperimentTraceAgentResolver(username);
      const countsByName = new Map(grouped.filter(row => row.framework === 'jiuwenswarm')
        .map(row => [row.agentName, row.ownTraces]));
      for (const candidate of enterpriseCandidates) {
        candidate.traces = 0;
        try {
          const scope = resolveTraceAgent(candidate.name);
          candidate.traces = countsByName.get(scope.agentName) || 0;
        } catch (error) {
          if (!(error instanceof ExperimentTraceAgentError)) throw error;
          genericTraceAvailability.diagnostics.push({ platform: 'jiuwenswarm', code: error.code,
            message: `${candidate.targets[0]?.agentLabel || candidate.name}：${error.message}` });
        }
      }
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
      .slice(0, 50)
      .map((item) => ({
        name: item.name,
        ...(item.targets.some(target => target.supportsGenericTrace && target.agentLabel !== item.name)
          ? { label: item.targets.find(target => target.supportsGenericTrace)?.agentLabel } : {}),
        traces: item.traces,
        frameworks: Array.from(item.frameworks).sort(),
        executable: item.targets.some(target => target.supportsGenericTrace || target.supportsFaultInjection || target.supportsBenchmark || target.preparableBenchmarkKeys.length > 0),
        targets: item.targets.map((target) => ({
          workerId: target.workerId,
          host: target.host,
          hostname: target.hostname,
          platform: target.platform,
          agent: target.agent,
          models: target.models,
          lastSeenAt: target.lastSeenAt,
          supportsGenericTrace: target.supportsGenericTrace,
          supportsSkillSnapshot: target.supportsSkillSnapshot,
          supportsTriggerRouting: target.supportsTriggerRouting,
          supportsMultiTurn: target.supportsMultiTurn,
          supportsFaultInjection: target.supportsFaultInjection,
          supportsBenchmark: target.supportsBenchmark,
          benchmarkKeys: target.benchmarkKeys,
          preparableBenchmarkKeys: target.preparableBenchmarkKeys,
          supportsEnvironmentPreparation: target.supportsEnvironmentPreparation,
          benchmarkUnavailableReason: target.benchmarkUnavailableReason,
          benchmarkUnavailableReasons: target.benchmarkUnavailableReasons,
          parameterDefinitions: target.parameterDefinitions,
          benchmarkEnvironments: target.benchmarkEnvironments,
        })),
      }));

    return NextResponse.json({ agents, traceGenerationDiagnostics: genericTraceAvailability.diagnostics });
  } catch (error) {
    console.error('[Experiment Agents Error]', error);
    return NextResponse.json({ error: 'Failed to load agents' }, { status: 500 });
  }
}

async function coreAgentGroups(context: CoreExperimentContext) {
  const records = await readCoreExperimentTraces(context, new URLSearchParams({ownership: 'user'}));
  const groups = new Map<string, {agentName: string; framework: string; ownTraces: number; _count: {agentName: number}}>();
  for (const row of records) {
    if (!row.agentName) continue;
    const key = JSON.stringify([row.agentName, row.framework]);
    const group = groups.get(key) || {agentName: String(row.agentName), framework: String(row.framework || ''), ownTraces: 0, _count: {agentName: 0}};
    group._count.agentName++;
    if (row.user === (context.actor.principalUsername || context.actor.username)) group.ownTraces++;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a,b) => b._count.agentName - a._count.agentName || a.agentName.localeCompare(b.agentName) || a.framework.localeCompare(b.framework));
}
