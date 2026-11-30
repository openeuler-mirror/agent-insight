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

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/storage/prisma';
import { buildExecutionOwnershipWhere } from '@/lib/agent-ownership';
import { getTraceLifecycle } from '@/lib/observe/trace-lifecycle';
import { addEvalExperimentCase, evaluateEvalExperimentCase } from './run-experiment';
import { appendVersionedCases, frozenAppendDataset } from '@/lib/evaluation-assets/append-experiment-cases';
import { EvaluationAssetError } from '@/lib/evaluation-assets/types';
import { ExperimentTraceAgentError, isJiuwenEnterpriseAgent, loadExperimentTraceAgentResolver, type ExperimentTraceAgent } from './execution-targets';

interface WatchExperiment {
  id: string;
  user: string;
  agentName: string;
  watchEnabledAt: Date;
  configSnapshotJson: string | null;
  evaluatorIdsJson: string;
  deletedAt: Date | null;
  status: string;
}

interface WatchTrace {
  id: string;
  taskId: string;
  framework: string | null;
  failures: string | null;
  endTime: Date;
}

function completedSuccessfully(trace: WatchTrace): boolean {
  let failures: unknown = [];
  try { failures = JSON.parse(trace.failures || '[]'); } catch { return false; }
  return getTraceLifecycle(trace.endTime, { framework: trace.framework, failures }).traceStatus === 'success';
}

export function createExperimentWatcher(options: {
  intervalMs?: number;
  pageSize?: number;
  concurrency?: number;
  evaluate?: typeof evaluateEvalExperimentCase;
} = {}) {
  const intervalMs = options.intervalMs ?? 5_000;
  const pageSize = options.pageSize ?? 100;
  const concurrency = options.concurrency ?? 4;
  const evaluate = options.evaluate ?? evaluateEvalExperimentCase;
  const cursors = new Map<string, string>();
  const agentScopes = new Map<string, string>();
  const mappingFailures = new Map<string, string>();
  const active = new Set<Promise<void>>();
  let scanning = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let nextExperiment = 0;

  async function scanExperiment(
    experiment: WatchExperiment,
    userOwnershipWhere: Prisma.ExecutionWhereInput,
    traceAgent: ExperimentTraceAgent,
  ) {
    const scope = JSON.stringify(traceAgent);
    if (agentScopes.get(experiment.id) !== scope) {
      cursors.delete(experiment.id);
      agentScopes.set(experiment.id, scope);
    }
    const cursor = cursors.get(experiment.id) ?? '';
    let snapshot: Record<string, unknown> = {};
    try { snapshot = JSON.parse(experiment.configSnapshotJson || '{}'); } catch { /* Legacy snapshots can be absent. */ }
    const dataset = frozenAppendDataset(snapshot);
    let evaluatorIds: string[] = [];
    try { const ids = JSON.parse(experiment.evaluatorIdsJson); if (Array.isArray(ids)) evaluatorIds = ids.map(String).filter(Boolean); } catch { /* The append helper rejects missing evaluators. */ }
    // 每轮分页后回到起点，不能用时间水位线，否则会漏掉晚到或稍后才完成的 Trace。
    const traces: WatchTrace[] = await prisma.$queryRaw(Prisma.sql`
      SELECT e."id", e."taskId", e."framework", e."failures", s."endTime"
      FROM "Execution" e JOIN "Session" s ON s."taskId" = e."taskId"
      WHERE e."user" = ${experiment.user} AND e."agentName" = ${traceAgent.agentName}
        ${traceAgent.framework ? Prisma.sql`AND e."framework" = ${traceAgent.framework}` : Prisma.empty}
        AND e."isSubagent" = false
        AND s."startTime" > ${experiment.watchEnabledAt} AND s."endTime" IS NOT NULL
        AND e."id" > ${cursor}
        AND NOT EXISTS (
          SELECT 1 FROM "ExperimentCase" c
          WHERE c."experimentId" = ${experiment.id}
            AND (c."taskId" = e."taskId" OR c."executionId" = e."id")
        )
      ORDER BY e."id" ASC LIMIT ${pageSize}
    `);
    const ownedExecutions = traces.length
      ? await prisma.execution.findMany({
          where: { AND: [{ id: { in: traces.map(trace => trace.id) } }, userOwnershipWhere] },
          select: { id: true },
        })
      : [];
    const ownedExecutionIds = new Set(ownedExecutions.map((execution: { id: string }) => execution.id));

    for (const trace of traces) {
      if (active.size >= concurrency) return;
      if (!ownedExecutionIds.has(trace.id)) {
        cursors.set(experiment.id, trace.id);
        continue;
      }
      if (!completedSuccessfully(trace)) {
        cursors.set(experiment.id, trace.id);
        continue;
      }
      const enabled = await prisma.experiment.findFirst({
        where: {
          id: experiment.id, user: experiment.user, agentName: experiment.agentName,
          watchMode: true, watchEnabledAt: experiment.watchEnabledAt,
        },
        select: { id: true },
      });
      if (!enabled) return;

      let caseId: string | null;
      if (dataset) {
        try {
          const outcome = await appendVersionedCases(experiment.user, experiment, [{ executionId: trace.id, taskId: trace.taskId }], dataset, true, evaluatorIds, experiment.watchEnabledAt);
          caseId = outcome.newCaseIds[0] || null;
        } catch (error) {
          if (!(error instanceof EvaluationAssetError) || ![404, 422].includes(error.status)) throw error;
          cursors.set(experiment.id, trace.id);
          continue;
        }
      } else {
        caseId = await addEvalExperimentCase(experiment.id, {
          executionId: trace.id, taskId: trace.taskId, input: '', actualOutput: '',
        }, { onlyIfNew: true });
      }
      cursors.set(experiment.id, trace.id);
      if (!caseId) continue;

      const work = Promise.resolve()
        .then(() => evaluate(experiment.id, caseId, experiment.user))
        .then(() => undefined)
        .catch(error => {
          console.warn(`[experiment-watch] eval failed exp=${experiment.id} case=${caseId}:`, error);
        })
        .finally(() => active.delete(work));
      active.add(work);
    }
    if (traces.length < pageSize) cursors.delete(experiment.id);
  }

  async function scan() {
    if (scanning || active.size >= concurrency) return;
    scanning = true;
    try {
      const experiments: WatchExperiment[] = await prisma.experiment.findMany({
        where: { watchMode: true, watchEnabledAt: { not: null }, agentName: { not: '' } },
        select: { id: true, user: true, agentName: true, watchEnabledAt: true, configSnapshotJson: true, evaluatorIdsJson: true, deletedAt: true, status: true },
        orderBy: { id: 'asc' },
      });
      const userOwnershipWhere = await buildExecutionOwnershipWhere('user');
      const enabledIds = new Set(experiments.map(experiment => experiment.id));
      for (const state of [cursors, agentScopes, mappingFailures]) {
        for (const id of state.keys()) if (!enabledIds.has(id)) state.delete(id);
      }
      const resolvers = new Map<string, ReturnType<typeof loadExperimentTraceAgentResolver>>();
      const start = nextExperiment % Math.max(1, experiments.length);
      for (let i = 0; i < experiments.length && active.size < concurrency; i++) {
        const index = (start + i) % experiments.length;
        nextExperiment = index + 1;
        try {
          const experiment = experiments[index];
          let traceAgent: ExperimentTraceAgent = { agentName: experiment.agentName };
          if (isJiuwenEnterpriseAgent(experiment.agentName)) {
            if (!resolvers.has(experiment.user)) resolvers.set(experiment.user, loadExperimentTraceAgentResolver(experiment.user));
            traceAgent = (await resolvers.get(experiment.user)!)(experiment.agentName);
          }
          mappingFailures.delete(experiment.id);
          await scanExperiment(experiment, userOwnershipWhere, traceAgent);
        } catch (error) {
          if (error instanceof ExperimentTraceAgentError) {
            if (mappingFailures.get(experiments[index].id) === error.code) continue;
            mappingFailures.set(experiments[index].id, error.code);
          }
          console.warn(`[experiment-watch] scan failed exp=${experiments[index].id}:`, error);
        }
      }
    } finally {
      scanning = false;
    }
  }

  function start() {
    if (timer) return;
    const tick = () => { void scan().catch(error => console.error('[experiment-watch] scan failed:', error)); };
    timer = setInterval(tick, intervalMs);
    timer.unref();
    tick();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = undefined;
  }

  return { scan, start, stop, waitForIdle: () => Promise.all([...active]) };
}

const WATCHER_KEY = Symbol.for('agent-insight.experiment.watcher');

export function startExperimentWatcher() {
  const state = globalThis as unknown as Record<symbol, ReturnType<typeof createExperimentWatcher>>;
  state[WATCHER_KEY] ??= createExperimentWatcher();
  state[WATCHER_KEY].start();
}
