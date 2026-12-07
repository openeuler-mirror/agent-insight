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

import { prisma } from '@/lib/storage/prisma'
import { ReliabilityError } from '@/lib/reliability/client-registry'
import { benchmarkDatasetOwners } from '@/lib/benchmark/dataset-ownership'
import { benchmarkCoreRpc } from '@/lib/benchmark/core-store'
import { assertBenchmarkReuseDataset, readBenchmarkReuseConfig } from '@/lib/benchmark/reuse'
import { ensureCoreExperimentReadView, experimentReadSource, requireCoreExperimentContext } from '@/lib/storage-core/experiments'
import { findAgentDataset } from '@/server/agent_datasets_storage'
import { readExperimentDatasetCaseBinding } from './dataset-case-binding'
import { readSavedOptions } from './runtime-options'
import { DEFAULT_EXPERIMENT_AGENT_TIMEOUT_SECONDS } from './constants'
import type { EnvironmentSelection } from '@/lib/client/use-execution-environment'

function object(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') { try { return object(JSON.parse(value)) } catch { return {} } }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
function strings(value: unknown): string[] { return Array.isArray(value) ? value.map(String) : [] }
function incomplete(): never {
  throw new ReliabilityError('SOURCE_ENVIRONMENT_INCOMPLETE', '原实验缺少可确认的执行配置，请使用“复用评测配置”重新选择数据集和执行目标。', 409)
}

export async function resolveReuseEnvironment(user: string, sourceExperimentId: string, store = prisma): Promise<EnvironmentSelection | null> {
  const usesCore = store === prisma
  if (usesCore) await ensureCoreExperimentReadView(requireCoreExperimentContext(), sourceExperimentId)
  const reads = usesCore ? experimentReadSource(store) : store
  const selectionQuery = {
    where: { id: sourceExperimentId, user, deletedAt: null },
    include: { benchmarkBinding: true, cases: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } } },
  }
  const source = await reads.experiment.findFirst(selectionQuery)
  if (!source) throw new ReliabilityError('SOURCE_EXPERIMENT_NOT_FOUND', '原实验不存在或无权访问', 404)
  const snapshot = object(source.configSnapshotJson)
  if (source.scope === 'benchmark') {
    if (usesCore) {
      const frozen = readBenchmarkReuseConfig(snapshot, source.cases)
      const dataset = await benchmarkCoreRpc<{ agentEvalDatasetId: string; contentHash: string }>('dataset_read', { dataset_id: frozen.datasetId })
      if (dataset.agentEvalDatasetId !== frozen.agentEvalDatasetId) incomplete()
      assertBenchmarkReuseDataset(dataset.contentHash, frozen.datasetContentHash)
      const { platform, agent, model, agentOptions, agentTimeoutSeconds, executionConcurrency, reliability } = frozen.runConfig
      return { datasetId: frozen.agentEvalDatasetId, clientId: frozen.clientId, platform, agent, model, agentOptions,
        caseIds: frozen.caseIds, mode: 'generate',
        timeoutSeconds: Math.max(30, Math.min(3600, agentTimeoutSeconds ?? DEFAULT_EXPERIMENT_AGENT_TIMEOUT_SECONDS)),
        concurrency: executionConcurrency, ...(reliability ? { reliability: true } : {}) }
    }
    const binding = source.benchmarkBinding
    if (!binding) incomplete()
    const config = object(binding.runConfigJson)
    if (config.submissionSource === 'imported') throw new ReliabilityError('IMPORTED_EXPERIMENT', '历史导入提交实验不支持同配置运行', 409)
    const datasetId = (await store.agentEvalDataset.findFirst({ where: { benchmarkDataset: { id: binding.datasetId }, user: { in: benchmarkDatasetOwners(user) } } }))?.id
    if (!datasetId) incomplete()
    const selection = object(binding.selectionJson)
    const cases = selection.mode === 'explicit' ? strings(selection.caseIds)
      : (await store.benchmarkDatasetCase.findMany({ where: { datasetId: binding.datasetId }, orderBy: { ordinal: 'asc' }, select: { id: true } })).map((item: { id: string }) => item.id)
    // Benchmark 快照的 timeoutSeconds 是整条 Trial 的保护时限。
    const answerBudget = config.harborAgentTimeoutOverrideSeconds
      ?? (binding.adapterKey === 'harbor' ? undefined : config.timeoutSeconds)
    return { datasetId, clientId: String(snapshot.clientId || ''), platform: String(config.platform || ''),
      agent: String(config.agent || source.agentName), model: String(config.model || ''), agentOptions: readSavedOptions(config.agentOptions),
      caseIds: cases, mode: 'generate', timeoutSeconds: Number(answerBudget) || DEFAULT_EXPERIMENT_AGENT_TIMEOUT_SECONDS,
      concurrency: Number(config.executionConcurrency) || 1,
      ...(config.reliability ? { reliability: true } : {}) }
  }
  const skillExecution = source.scope === 'skill-workbench' && Boolean(snapshot.grayscaleTaskId)
  const generates = snapshot.traceSource === 'generate' || source.cases.some((item: { traceGenerationCommandId: string | null }) => Boolean(item.traceGenerationCommandId))
  if (!skillExecution && (source.type === 'llm' || !generates)) return null
  const target = object(snapshot.executionTarget)
  const datasetId = typeof snapshot.datasetId === 'string' ? snapshot.datasetId : ''
  if (!target.workerId || !target.platform || !datasetId) incomplete()
  let caseIds: string[]
  if (skillExecution) {
    const cancelled = await reads.experimentCancellation.findMany({ where: { experimentId: source.id, caseKey: { startsWith: 'dataset:' } }, select: { caseKey: true } })
    const removed = new Set(cancelled.map((item: { caseKey: string }) => item.caseKey.slice(8)))
    caseIds = strings(snapshot.caseIds).filter(id => !removed.has(id))
  } else {
    const dataset = usesCore ? await findAgentDataset(user, datasetId)
      : await store.agentEvalDataset.findFirst({ where: { id: datasetId, user } })
    if (!dataset || dataset.user !== user || (dataset.datasetKind === 'reliability') !== Boolean(snapshot.fiOrchestrate)) incomplete()
    let catalog: Array<{ id?: string; input?: string; values?: Record<string, unknown> }> = []
    try { catalog = usesCore ? dataset.cases : JSON.parse(dataset.casesJson) } catch { incomplete() }
    if (!Array.isArray(catalog)) incomplete()
    const faults = new Map(catalog.map((item, index) => [String(item.id || `dataset-case-${index}:${item.input || ''}`), item.values?.fault_injection_type || '']))
    caseIds = source.cases.map((item: { caseValuesJson: string | null; faultInjectionType: string | null }) => {
      const binding = readExperimentDatasetCaseBinding(object(item.caseValuesJson))
      if (!binding || binding.datasetId !== datasetId) incomplete()
      // 复跑沿用 Case 冻结的故障类型，不能用数据集修改后的类型代替检查。
      if (snapshot.fiOrchestrate && faults.get(binding.caseId) !== (item.faultInjectionType || object(item.caseValuesJson).fault_injection_type || '')) incomplete()
      return binding.caseId
    })
  }
  if (!caseIds.length) incomplete()
  const runtime = object(snapshot.runtime)
  return { datasetId, clientId: String(target.workerId), platform: String(target.platform), agent: String(target.agent || source.agentName),
    model: String(target.model || ''), agentOptions: readSavedOptions(target.agentOptions), caseIds: [...new Set(caseIds)],
    mode: skillExecution && source.preset === 'skill-ab' ? 'skill-ab' : skillExecution && source.preset === 'trigger' ? 'trigger' : 'generate',
    timeoutSeconds: skillExecution ? Number(runtime.timeoutMs) / 1000 || 600 : Number(target.timeoutSeconds) || 600,
    concurrency: Number(snapshot.executionConcurrency ?? (skillExecution ? runtime.executionConcurrency : undefined)) || 1 }
}
