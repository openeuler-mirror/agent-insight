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

import {requireCoreExperimentContext} from '@/lib/storage-core/experiments'
import {freezeExperimentAssets} from '@/lib/storage-core/experiment-assets'
import {benchmarkCoreContext,benchmarkCoreRpc,usesCoreBenchmark} from './core-store'
import { freezeCustomEvaluators, type CustomSnapshots } from '@/lib/evaluators/evaluator-skill-service'
import { resolveAgentOptions } from '../../../packages/agent-runtime/index.cjs'
import { parseExecutionConcurrency } from '@/lib/engine/experiment/execution-concurrency'
import { canonicalExperimentAgentName } from '@/lib/engine/experiment/agent-identity'
import { MAX_BENCHMARK_RUN_TIMEOUT_SECONDS } from '@/lib/engine/experiment/constants'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'

import type { JsonValue } from '../../../packages/benchmark-protocol/src/contracts'
import { normalizeBenchmarkAgentOptions } from '../../../packages/benchmark-protocol/src/contracts'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { prisma } from '@/lib/storage/prisma'
import { parseCapabilities } from '@/lib/reliability/client-registry'

import { harborAgentForTarget } from '../../../packages/benchmark-protocol/environment.cjs'
import { benchmarkDatasetOwners } from './dataset-ownership'
import { assertBenchmarkExecutionTarget } from './execution-targets'
import { platformBenchmarkConfig } from './project-config'
import {
  freezeReliabilityConfig, loadReliabilityCatalog, readTaskBudgets, reliabilityMinimumTimeout,
} from './reliability-catalog'
import { reliabilitySlots, type ReliabilitySlot } from './reliability-slots'
import { benchmarkEvaluatorId, getBenchmarkAdapter } from './adapter-registry'
import { harborExecutionBudget } from './harbor-adapter'
import { prepareExperimentEvaluatorConfigs } from '@/lib/evaluators/evaluator-execution-config.server'
import { EvaluatorRunConfigValidationError } from '@/lib/evaluators/evaluator-run-config'

type BenchmarkCaseSelection =
  | { mode: 'all' }
  | { mode: 'explicit'; caseIds: string[] }

export type CreateBenchmarkExperimentInput = {
  frozenCustomEvaluators?: CustomSnapshots
  sourceExperimentId?: string
  user: string
  name: string
  agentName?: string
  datasetId: string
  agentEvalDatasetId?: string
  caseSelection: BenchmarkCaseSelection
  clientId: string
  evaluatorIds?: string[]
  evaluatorConfigs?: unknown
  evaluatorExecutionConfig?: unknown
  runConfig: {
    platform: string
    agent: string
    model?: string
    executionProfileDigest?: string
    agentOptions?: unknown
    agentTimeoutSeconds?: number
    executionConcurrency?: number
    maxParallelAgentCases?: number
    /** Harbor 可靠性评测：用户选中的扰动大类和小类。省略即普通 Benchmark 实验。 */
    reliability?: { classes: unknown; conditions?: unknown }
  }
  /** 测试注入：读取扰动目录。 */
  readReliabilityCatalog?: typeof loadReliabilityCatalog
  /** 测试注入：读取题目的作答与评分预算。 */
  readTaskBudgets?: typeof readTaskBudgets
}

function newRunId(): string {
  return `erun_${randomUUID().replaceAll('-', '')}`
}

// 用例按 (createdAt, id) 排序展示；批量创建时 createdAt 相同，id 带上序号前缀，
// 列表顺序即创建顺序（可靠性评测中同一道题的各槽位相邻）。
function newExperimentCaseId(ordinal: number): string {
  return `ecase_${ordinal.toString(36).padStart(6, '0')}${randomUUID().replaceAll('-', '')}`
}

function parsePublicPayload(json: string): Record<string, JsonValue> {
  const value = JSON.parse(json) as JsonValue
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new BenchmarkProtocolError('DATASET_PUBLIC_PAYLOAD_INVALID', '数据集公开 Case 不是对象')
  }
  return value
}

function selectedCaseRows<T extends { id: string }>(
  allCases: T[],
  selection: BenchmarkCaseSelection,
): T[] {
  if (selection.mode === 'all') return allCases
  const ids = selection.caseIds.map(String).filter(Boolean)
  if (!ids.length || new Set(ids).size !== ids.length) {
    throw new BenchmarkProtocolError('CASE_SELECTION_INVALID', '显式 Case 选择不能为空或重复', 400)
  }
  const byId = new Map(allCases.map((row) => [row.id, row]))
  const selected = ids.map((id) => byId.get(id))
  if (selected.some((row) => !row)) {
    throw new BenchmarkProtocolError('CASE_SELECTION_INVALID', '选中的 Case 不属于该数据集', 400)
  }
  return selected as T[]
}

type BenchmarkDatasetCaseSnapshot = {
  id: string
  rawCaseJson: string
  publicPayloadJson: string
  privatePayloadJson: string
  sourceFingerprint: string
  publicFingerprint: string
  privateFingerprint: string
  ordinal: number
}

export async function createBenchmarkExperiment(input:CreateBenchmarkExperimentInput){return createBenchmarkExperimentInternal(input,false)}
export async function createImportedCoreBenchmarkDraft(input:Omit<CreateBenchmarkExperimentInput,'clientId'|'runConfig'>&{model?:string}){
  if(!usesCoreBenchmark())throw new BenchmarkProtocolError('CORE_STORAGE_REQUIRED','受控历史提交物导入需要新存储',503)
  return createBenchmarkExperimentInternal({...input,clientId:'',runConfig:{platform:'imported',agent:'imported',model:input.model}},true)
}
async function createBenchmarkExperimentInternal(input: CreateBenchmarkExperimentInput,imported:boolean): Promise<{
  id: string
  status: string
  caseCount: number
}> {
  if(usesCoreBenchmark()){
    const context=benchmarkCoreContext();if(context.actor.username!==input.user.trim())throw new BenchmarkProtocolError('BENCHMARK_ACTOR_MISMATCH','实验用户与当前身份不一致',403)
    const prior=await benchmarkCoreRpc<{id:string;status:string;caseCount:number}|null>('lookup_operation',{kind:'create',operation_key:context.operationKey,operation_request:context.body})
    if(prior)return prior
  }
  const user = input.user.trim()
  const name = input.name.trim()
  const datasetId = input.datasetId.trim()
  const clientId = input.clientId.trim()
  const platform = input.runConfig.platform.trim()
  const agent = input.runConfig.agent.trim()
  let agentOptions = normalizeBenchmarkAgentOptions(input.runConfig.agentOptions)
  if (!user || !name || !datasetId || (!imported&&(!clientId || !platform || !agent))) {
    throw new BenchmarkProtocolError(
      'BENCHMARK_EXPERIMENT_INVALID',
      'name、datasetId、clientId、platform 和 agent 均为必填项',
      400,
    )
  }
  let executionConcurrency: number
  try { executionConcurrency = parseExecutionConcurrency(input.runConfig.executionConcurrency ?? input.runConfig.maxParallelAgentCases) }
  catch { throw new BenchmarkProtocolError('EXECUTION_CONCURRENCY_INVALID', '执行并发必须为正整数', 400) }
  if(usesCoreBenchmark()&&benchmarkCoreContext().actor.username!==user)throw new BenchmarkProtocolError('BENCHMARK_ACTOR_MISMATCH','实验用户与当前身份不一致',403)
  const dataset = usesCoreBenchmark()?await benchmarkCoreRpc<NonNullable<Awaited<ReturnType<typeof prisma.benchmarkDataset.findFirst>>>&{cases:BenchmarkDatasetCaseSnapshot[];agentEvalDataset:{casesJson:string}}>('dataset_load',{dataset_id:datasetId}):await prisma.benchmarkDataset.findFirst({
    where: { id: datasetId, user: { in: benchmarkDatasetOwners(user) } },
    include: {
      cases: { orderBy: { ordinal: 'asc' } },
      agentEvalDataset: { select: { casesJson: true } },
    },
  })
  if (!dataset || dataset.status !== 'ready') {
    throw new BenchmarkProtocolError('BENCHMARK_DATASET_NOT_FOUND', 'Benchmark 数据集不存在或未就绪', 404)
  }
  if (dataset.adapterKey !== 'harbor') {
    throw new BenchmarkProtocolError('BENCHMARK_EVALUATOR_RETIRED', '此 Benchmark 的原评分服务已下线，请选择当前题集', 410)
  }
  const adapter = getBenchmarkAdapter(dataset.adapterKey)
  const catalogInputs = new Map<string, string>()
  try {
    const catalogCases = JSON.parse(dataset.agentEvalDataset.casesJson) as Array<{
      id?: unknown
      input?: unknown
    }>
    if (Array.isArray(catalogCases)) {
      for (const item of catalogCases) {
        const caseId = String(item?.id || '')
        if (caseId) catalogInputs.set(caseId, String(item?.input || ''))
      }
    }
  } catch {
    // 旧数据缺少公共投影时，下面回退到 publicPayload。
  }
  const cases = selectedCaseRows(
    dataset.cases as BenchmarkDatasetCaseSnapshot[],
    input.caseSelection,
  )
  const reliabilityRequested = input.runConfig.reliability !== undefined
  const timeoutSeconds = input.runConfig.agentTimeoutSeconds ?? (reliabilityRequested ? 1800 : imported
    ? adapter.manifest.evaluation.defaultTimeoutSeconds : adapter.manifest.defaultTimeoutSeconds)
  const timeoutLimit = reliabilityRequested ? MAX_BENCHMARK_RUN_TIMEOUT_SECONDS : 86_400
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > timeoutLimit) {
    throw new BenchmarkProtocolError('AGENT_TIMEOUT_INVALID', `超时时间必须在 1～${timeoutLimit} 秒之间`, 400)
  }

  const client = imported?null:await prisma.reliabilityClient.findFirst({ where: { clientId, user } })
  if (!imported&&(!client || client.unboundAt)) {
    throw new BenchmarkProtocolError('EXECUTOR_NOT_FOUND', '执行客户端不存在', 404)
  }
  const target = imported?null:assertBenchmarkExecutionTarget(client!, adapter.manifest, { platform, agent, agentOptions })
  if (input.runConfig.executionProfileDigest !== undefined && input.runConfig.executionProfileDigest !== target?.executionProfile?.definitionDigest) {
    throw new BenchmarkProtocolError('EXECUTION_PROFILE_CHANGED', '执行环境已变化，请刷新后重新确认', 409)
  }
  const reportedAgent = target?.agentCatalog?.find(entry => entry.id === agent)
  const agentLabel = reportedAgent?.label.trim()
  if (!imported) {
    if (agentOptions != null) throw new BenchmarkProtocolError('AGENT_OPTIONS_UNSUPPORTED', '当前执行端仅接收 Agent 和模型', 400)
    const model = input.runConfig.model?.trim()
    if (!model) throw new BenchmarkProtocolError('MODEL_REQUIRED', '请选择客户端上报的运行模型', 400)
    const models = reportedAgent?.models ?? (platform === 'harbor' ? null : target?.models)
    if (models && !models.includes(model)) throw new BenchmarkProtocolError('MODEL_UNAVAILABLE', '所选模型未出现在客户端上报的模型列表中', 409)
  }
  const resolved = imported?{agentOptions:undefined,definition:undefined}:resolveAgentOptions(target!.parameterDefinitions, platform, agent, agentOptions)
  agentOptions = resolved.agentOptions
  const components = parseCapabilities(client?.capabilitiesJson).components
  const ready = (name: string) => (components?.[name] as { ready?: unknown } | undefined)?.ready === true
  if (!imported&&executionConcurrency > 1 && !ready('concurrent-execution/v1')) {
    throw new BenchmarkProtocolError('CLIENT_UPGRADE_REQUIRED', '执行并发大于 1 需要升级客户端', 400)
  }

  let reliability: ReturnType<typeof freezeReliabilityConfig> | undefined
  let slots: (ReliabilitySlot | null)[] = [null]
  if (input.runConfig.reliability !== undefined) {
    const request = input.runConfig.reliability
    if (!request || typeof request !== 'object' || Array.isArray(request) || Object.keys(request).some(key => key !== 'classes' && key !== 'conditions')) {
      throw new BenchmarkProtocolError('RELIABILITY_CLASS_INVALID', '可靠性评测只接受扰动大类和小类选择', 400)
    }
    if (imported || !(platform === 'harbor' ? agent : harborAgentForTarget(platform, agent) ?? '').startsWith('opencode-host.')) {
      throw new BenchmarkProtocolError('RELIABILITY_AGENT_UNSUPPORTED', '可靠性评测当前只支持本机 OpenCode', 400)
    }
    reliability = freezeReliabilityConfig(await (input.readReliabilityCatalog ?? loadReliabilityCatalog)(), request.classes, request.conditions)
    slots = reliabilitySlots(reliability, Object.keys(reliability.conditions))
    // 平台上限掐断整个 trial；不足时 Agent 超时或评分未完成就会被作废，无法按“计入的错误”统计。
    const byVersion = new Map<string, string[]>()
    for (const row of cases) {
      const payload = parsePublicPayload(row.publicPayloadJson)
      const version = String(payload.datasetVersion || '')
      byVersion.set(version, [...byVersion.get(version) ?? [], String(payload.taskId || '')])
    }
    const budgets = Object.assign({}, ...await Promise.all([...byVersion].map(([version, tasks]) =>
      (input.readTaskBudgets ?? readTaskBudgets)(version, tasks))))
    const minimum = reliabilityMinimumTimeout(budgets)
    if (timeoutSeconds < minimum) {
      throw new BenchmarkProtocolError('RELIABILITY_TIMEOUT_TOO_SHORT',
        `可靠性评测的单次运行上限至少需要 ${minimum} 秒（所选题目最大的作答预算 + 评分预算 + 120 秒准备），当前为 ${timeoutSeconds} 秒`, 400)
    }
    const maxSlots = platformBenchmarkConfig().reliability.maxSlots
    if (cases.length * slots.length > maxSlots) {
      throw new BenchmarkProtocolError('RELIABILITY_SLOTS_EXCEEDED',
        `可靠性评测将生成 ${cases.length * slots.length} 次运行，超过上限 ${maxSlots}，请减少题目`, 400)
    }
  }

  // Native Harbor Jobs do not support per-slot perturbations or their evidence yet.
  const harborSnapshotJob = !imported && !reliability && usesCoreBenchmark() && ready('harbor-snapshot-job/v1')
  const harborAgentTimeoutOverrideSeconds = imported || reliability ? undefined : input.runConfig.agentTimeoutSeconds
  const executionBudget = harborAgentTimeoutOverrideSeconds === undefined
    ? timeoutSeconds
    : await harborExecutionBudget(cases.map(row => parsePublicPayload(row.publicPayloadJson)), harborAgentTimeoutOverrideSeconds)
  const runConfig = {
    ...(harborSnapshotJob ? {
      harborSnapshotJob,
      ...(ready('harbor-snapshot-job-trace/v1') ? { harborSnapshotTrace: true } : {}),
    } : {}),
    ...(target?.executionProfile ? { executionProfile: target?.executionProfile, executionArch: ['arm64', 'aarch64'].includes(client!.arch || '') ? 'arm64' as const : 'amd64' as const } : {}),
    ...(imported?{submissionSource:'imported' as const}:{}),
    platform,
    agent,
    ...(agentOptions ? { agentOptions, agentParameterDefinition: resolved.definition } : {}),
    ...(input.runConfig.model?.trim() ? { model: input.runConfig.model.trim() } : {}),
    ...(harborAgentTimeoutOverrideSeconds !== undefined ? { harborAgentTimeoutOverrideSeconds } : {}),
    timeoutSeconds: executionBudget,
    executionConcurrency,
    ...(reliability ? { reliability } : {}),
  }
  const evaluatorIds = Array.from(new Set([
    benchmarkEvaluatorId(dataset.adapterKey),
    ...(input.evaluatorIds || []).map(String).filter(Boolean),
  ]))
  // 普通实验每题一个槽位；可靠性评测每题按冻结配置展开为“条件 × 重复”多个槽位，同题相邻。
  const preparedCases = cases.flatMap(datasetCase => {
    const publicPayload = parsePublicPayload(datasetCase.publicPayloadJson)
    return slots.map(slot => ({ datasetCase, publicPayload, slot }))
  }).map((row, ordinal) => ({
    ...row,
    ordinal,
    experimentCaseId: newExperimentCaseId(ordinal),
    runId: newRunId(),
  }))

  const customEvaluatorSnapshots = input.frozenCustomEvaluators ?? await freezeCustomEvaluators(user, evaluatorIds)
  let evaluatorConfigsJson: string
  try {
    evaluatorConfigsJson = await prepareExperimentEvaluatorConfigs(user, evaluatorIds, input.evaluatorConfigs, input.evaluatorExecutionConfig)
  } catch (error) {
    if (error instanceof EvaluatorRunConfigValidationError) throw new BenchmarkProtocolError('EVALUATOR_CONFIG_INVALID', error.message, 400)
    throw error
  }

  if(usesCoreBenchmark()){
    const context=requireCoreExperimentContext();const id='bexp_'+(await import('node:crypto')).createHash('sha256').update(JSON.stringify([context.actor.workspace,context.actor.principal,context.operationKey])).digest('hex').slice(0,32)
    if(input.agentEvalDatasetId&&input.agentEvalDatasetId!==dataset.agentEvalDatasetId)throw new BenchmarkProtocolError('BENCHMARK_DATASET_MISMATCH','公开数据集与Benchmark绑定不一致',409)
    const frozen=await freezeExperimentAssets(context,{evaluatorIdsJson:JSON.stringify(evaluatorIds.filter(id=>!id.startsWith('benchmark:'))),configSnapshotJson:JSON.stringify({agentEvalDatasetId:dataset.agentEvalDatasetId})})
    const assets=JSON.parse(String(frozen.configSnapshotJson));assets.coreAssets.evaluators[benchmarkEvaluatorId(dataset.adapterKey)]={origin:'benchmark',adapter:adapter.manifest,implementation_version:'benchmark-adapter/v1'}
    return benchmarkCoreRpc<{id:string;status:string;caseCount:number}>('create',{
      dataset_id:dataset.id,selection:input.caseSelection,run_config:{...runConfig,clientId,legacyOwner:context.actor.username},adapter:{...adapter.manifest,key:adapter.manifest.adapterKey,evaluatorId:benchmarkEvaluatorId(dataset.adapterKey)},
      experiment:{id,user,name,sourceExperimentId:input.sourceExperimentId,type:'single',agentName:canonicalExperimentAgentName(platform,input.agentName?.trim()||agent),evaluatorIdsJson:JSON.stringify(evaluatorIds),evaluatorConfigsJson,status:'draft',scope:'benchmark',configSnapshotJson:JSON.stringify({...assets,...(agentLabel && agentLabel !== agent ? { agentLabel } : {}),...(dataset.adapterKey === 'harbor' ? { primaryMetric: { key: 'reward', label: 'Reward', aggregation: 'mean' } } : {}),...(imported?{submissionSource:'imported'}:{}),customEvaluatorSnapshots,datasetId:dataset.id,agentEvalDatasetId:input.agentEvalDatasetId||dataset.agentEvalDatasetId,datasetContentHash:dataset.contentHash,adapterKey:dataset.adapterKey,evaluatorKey:adapter.manifest.evaluation.evaluatorKey,clientId,evaluatorIds,traceSource:'generate',caseIds:cases.map(row=>row.id),runConfig})},
      operation_request:context.body,
    })
  }

  const experiment = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const created = await tx.experiment.create({
      data: {
        user,
        name,
        type: 'single',
        agentName: canonicalExperimentAgentName(platform, input.agentName?.trim() || agent),
        evaluatorIdsJson: JSON.stringify(evaluatorIds),
        evaluatorConfigsJson,
        status: 'draft',
        scope: 'benchmark',
        configSnapshotJson: JSON.stringify({
          customEvaluatorSnapshots,
          datasetId: dataset.id,
          agentEvalDatasetId: input.agentEvalDatasetId || dataset.agentEvalDatasetId,
          datasetContentHash: dataset.contentHash,
          adapterKey: dataset.adapterKey,
          evaluatorKey: adapter.manifest.evaluation.evaluatorKey,
          clientId,
          evaluatorIds,
          traceSource: 'generate',
          caseIds: [...new Set(preparedCases.map((row) => row.datasetCase.id))],
          runConfig,
        }),
        benchmarkBinding: {
          create: {
            datasetId: dataset.id,
            datasetContentHash: dataset.contentHash,
            adapterKey: dataset.adapterKey,
            selectionJson: JSON.stringify(input.caseSelection),
            runConfigJson: JSON.stringify(runConfig),
            expectedCaseCount: preparedCases.length,
          },
        },
      },
    })
    await tx.experimentCase.createMany({
      data: preparedCases.map(row => ({
        id: row.experimentCaseId,
        experimentId: created.id,
        input: catalogInputs.get(row.datasetCase.id)
          || (typeof row.publicPayload.input === 'string' ? row.publicPayload.input : JSON.stringify(row.publicPayload)),
        datasetInput: JSON.stringify(row.publicPayload),
        caseValuesJson: JSON.stringify(row.publicPayload),
        ...(row.slot ? { reliabilityCondition: row.slot.condition, reliabilityRepeat: row.slot.repeat } : {}),
      })),
    })
    await tx.benchmarkCaseRun.createMany({
      data: preparedCases.map(row => ({
        id: row.runId,
        experimentId: created.id,
        experimentCaseId: row.experimentCaseId,
        datasetCaseId: row.datasetCase.id,
        ordinal: row.ordinal,
        status: 'pending',
        adapterKey: dataset.adapterKey,
        clientId,
        publicPayloadJson: row.datasetCase.publicPayloadJson,
      })),
    })
    if (input.agentEvalDatasetId) {
      await tx.experimentEvalResult.createMany({
        data: preparedCases.flatMap(row => evaluatorIds.map(evaluatorId => ({
          experimentId: created.id,
          caseId: row.experimentCaseId,
          evaluatorId,
          status: 'pending',
        }))),
      })
    }
    return created
  })

  return { id: experiment.id, status: experiment.status, caseCount: preparedCases.length }
}
