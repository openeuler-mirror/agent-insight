import { findCoreDataset } from '@/lib/storage-core/datasets'
import { benchmarkCoreRpc } from '@/lib/benchmark/core-store'
import { benchmarkEvaluatorId } from '@/lib/benchmark/adapter-registry'
import {isJiuwenEnterpriseAgent} from '@/lib/engine/experiment/execution-targets';
import {isStorageCoreEnabled} from '@/lib/storage-core/mode';
import {experimentReadSource,getCoreExperimentContext,withCoreExperimentReadRoute,coreExperimentFailure,withCoreExperimentMutationRoute,createCoreExperimentRecord,lookupCoreExperimentOperation} from '@/lib/storage-core/experiments';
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

import { withFrozenCustomEvaluators } from '@/lib/evaluators/evaluator-skill-service';
import { EvaluatorSkillError } from '@/lib/evaluators/evaluator-skill-store';
import { guardTraceDataset, generationErrorResponse } from '@/server/trace-datasets/http';
import { GenerationError } from '@/lib/trace-datasets/contracts';
import { findAgentDataset, type DatasetCase } from '@/server/agent_datasets_storage';
import { assertTraceGenerationTarget } from '@/lib/engine/experiment/trace-generation';
import { parseExecutionConcurrency } from '@/lib/engine/experiment/execution-concurrency';
// 评测「实验」API —— 列表 + 创建（单组 type='single' + LLM 对比 type='llm'）。
// 对比类型：createComparisonExperiment + autoPairGroups（跳过 case 校验，case 由配对产生）。
import { NextResponse } from 'next/server';
import { canonicalExperimentAgentName } from '@/lib/engine/experiment/agent-identity';
import type { Experiment } from '@prisma/client';
import { recordUsageEvent } from '@/lib/usage-analytics/collector';
import { prisma } from '@/lib/storage/prisma';
import { resolveUser } from '@/lib/auth/auth';
import {
  EvaluatorContextValidationError,
  serializeEvaluatorCaseContext,
} from '@/lib/evaluators/evaluator-case-context';
import {
  EvaluatorRunConfigValidationError,
} from '@/lib/evaluators/evaluator-run-config';
import { prepareExperimentEvaluatorConfigs } from '@/lib/evaluators/evaluator-execution-config.server';
import {
  normalizeTerminalExperimentStatus,
  publishedOverallAverage,
} from '@/lib/engine/experiment/detail-agg';
import { createComparisonExperiment, autoPairGroups } from '@/lib/engine/experiment/comparison-runner';
import { withExperimentDatasetCaseBinding } from '@/lib/engine/experiment/dataset-case-binding';
import { datasetCaseContentHash } from '@/lib/engine/experiment/dataset-case-snapshot';
import { benchmarkErrorResponse } from '@/lib/benchmark/api-error';
import { ReliabilityError } from '@/lib/reliability/client-registry';
import { createBenchmarkExperiment, type CreateBenchmarkExperimentInput } from '@/lib/benchmark/experiment-service';
import { presetEvaluators } from '@/lib/evaluators/preset-evaluators';
import { getEvaluatorMeta } from '@/lib/evaluators/registry';
import type { EvaluatorCard } from '@/lib/evaluators/custom-evaluator-model';
import { readUserCustomEvaluators } from '@/server/user_evaluators_storage';
import { cloneExperimentFromFrozenConfig } from '@/lib/engine/experiment/reuse-config';
import { BenchmarkProtocolError } from '../../../../packages/benchmark-protocol/src/errors';
import { benchmarkDatasetOwners } from '@/lib/benchmark/dataset-ownership';
import { EvaluationAssetError } from '@/lib/evaluation-assets/types';
import { assertVersionBackend } from '@/lib/evaluation-assets/service';
import {
  applyExperimentReferenceOverrides,
  assertExperimentCaseTraceOwnership,
  bindVersionedExperimentCases,
  confirmsCurrentDatasetVersion,
  experimentCaseValues,
  parseExperimentAssetVersionRefs,
  prepareFrozenEvaluatorConfigs,
  requireExperimentVersionActor,
  resolveExperimentAssetVersions,
  withoutExperimentReferenceOverride,
} from '@/lib/evaluation-assets/experiment-versions';

export const dynamic = 'force-dynamic';

interface CaseInput {
  executionId?: string;
  taskId?: string;
  input?: string;
  datasetInput?: string | null;
  actualOutput?: string;
  referenceOutput?: string | null;
  evaluatorContext?: unknown;
  /** IF-M02：可靠性 case 的故障模式 id，落盘到 ExperimentCase.faultInjectionType */
  faultInjectionType?: string;
  values?: Record<string, unknown>;
  turns?: unknown;
  referenceOverride?: unknown;
  datasetId?: string;
  datasetCaseId?: string;
}

interface ExperimentScoreRow {
  experimentId: string
  caseId: string
  evaluatorId: string
  status: string
  score: number | null
  humanScore: number | null
}

async function benchmarkEvaluatorIds(user: string, rawIds: unknown, adapterKey: string): Promise<string[]> {
  const requested = Array.isArray(rawIds)
    ? rawIds.map(String).map((id) => id.trim()).filter(Boolean)
    : [];
  const catalog = new Map<string, EvaluatorCard>();
  for (const card of presetEvaluators) catalog.set(card.id, card);
  for (const card of await readUserCustomEvaluators(user) as EvaluatorCard[]) {
    if (card && typeof card === 'object' && card.id) catalog.set(card.id, card);
  }
  if (adapterKey !== 'harbor') throw new BenchmarkProtocolError('HARBOR_DATASET_REQUIRED', '请导入 Harbor 数据集', 409);
  const officialEvaluatorId = benchmarkEvaluatorId(adapterKey);
  const selected = new Set<string>([officialEvaluatorId]);
  for (const id of requested) {
    if (id === officialEvaluatorId) continue;
    if (id.startsWith('benchmark:')) {
      throw new Error(`Benchmark 实验不支持评估器 ${id}`);
    }
    const card = catalog.get(id);
    if (!card || card.status !== 'ready') throw new Error(`评估器 ${id} 不存在或未就绪`);
    if (getEvaluatorMeta(card).requires.includes('reference')) {
      throw new Error(`评估器「${card.name}」依赖预期输出，不能用于 Benchmark 数据集`);
    }
    selected.add(id);
  }
  return Array.from(selected);
}

export async function GET(req: Request): Promise<Response> {
  if(isStorageCoreEnabled()&&!getCoreExperimentContext()?.readView){try{return await withCoreExperimentReadRoute(req,input=>GET(input));}catch(cause){return coreExperimentFailure(cause);}}
  try {
    const experimentReads=experimentReadSource(prisma);
    const url = new URL(req.url);
    const q = url.searchParams;
    const { username } = await resolveUser(req, q.get('user'));
    if (!username) {
      return NextResponse.json({ error: 'user is required' }, { status: 401 });
    }
    const archivedIds=getCoreExperimentContext()&&username?await (await import('@/lib/skill-workbench/verification-evidence')).readArchivedCoreVerificationIds(username):[];
    const skillName = String(q.get('skillName') || '').trim();
    const listFilter = {
      deletedAt: null,
      ...(archivedIds.length?{id:{notIn:archivedIds}}:{}),
      user: username,
      ...(skillName ? { skillName } : {}),
      scope: { notIn: ['skill-workbench', 'skill-case-analysis', 'grayscale-ab'] },
      status: { not: 'draft' },
    };

    const limit = Math.min(Math.max(Number(q.get('limit')) || 20, 1), 100);
    const offset = Math.max(Number(q.get('offset')) || 0, 0);

    const [total, rawRows] = await Promise.all([
      experimentReads.experiment.count({ where: listFilter }),
      experimentReads.experiment.findMany({
        where: listFilter,
        orderBy: { createdAt: 'desc' },
        skip: offset,
        take: limit,
        include: { _count: { select: { cases: { where: { deletedAt: null } } } } },
      }),
    ]);
    const rows = rawRows as Array<Experiment & { _count: { cases: number } }>;
    const experimentIds = rows.map((row) => row.id);
    const scoreRows = (experimentIds.length
      ? await experimentReads.experimentEvalResult.findMany({
          where: { experimentId: { in: experimentIds }, case: { deletedAt: null } },
          select: {
            experimentId: true,
            caseId: true,
            evaluatorId: true,
            status: true,
            score: true,
            humanScore: true,
          },
        })
      : []) as ExperimentScoreRow[];
    const scoreRowsByExperiment = new Map<string, ExperimentScoreRow[]>();
    for (const row of scoreRows) {
      const list = scoreRowsByExperiment.get(row.experimentId) || [];
      list.push(row);
      scoreRowsByExperiment.set(row.experimentId, list);
    }

    const failedFiCases = experimentIds.length ? await experimentReads.experimentCase.findMany({
      where: { experimentId: { in: experimentIds }, deletedAt: null,
        fiRunId: { not: null }, executionId: null, traceGenerationError: { not: null } },
      select: { experimentId: true },
    }) : [];
    const failedFiExperiments = new Set(failedFiCases.map((row: { experimentId: string }) => row.experimentId));

    const items = rows.map((r) => {
      const resultRows = scoreRowsByExperiment.get(r.id) || [];
      const settledStatus = normalizeTerminalExperimentStatus(r.status, resultRows);
      const status = settledStatus === 'done' && failedFiExperiments.has(r.id) ? 'partial' : settledStatus;
      let evaluatorCount = 0;
      try {
        const ids = JSON.parse(r.evaluatorIdsJson || '[]');
        evaluatorCount = Array.isArray(ids) ? ids.length : 0;
      } catch { /* 忽略脏数据 */ }
      let snapshot: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(r.configSnapshotJson || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) snapshot = parsed;
      } catch { /* 忽略脏数据 */ }
      const agentLabel = typeof snapshot.agentLabel === 'string' ? snapshot.agentLabel.trim() : '';
      return {
        id: r.id,
        name: r.name,
        type: r.type,
        agentName: r.agentName ? canonicalExperimentAgentName(r.scope === 'benchmark' && r.agentName === 'pi-mcts'
          ? 'pi-mcts' : '', r.agentName) : r.agentName,
        ...(agentLabel ? { agentLabel } : {}),
        status,
        watchMode: r.watchMode,
        scope: r.scope,
        submissionSource: snapshot.submissionSource === 'imported' ? 'imported' : 'agent',
        skillName: r.skillName,
        skillVersion: r.skillVersion,
        preset: r.preset,
        caseCount: r._count.cases,
        evaluatorCount,
        overallScore: publishedOverallAverage(status, resultRows),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });

    return NextResponse.json({ items, total, limit, offset });
  } catch (error) {
    if (error instanceof GenerationError) return generationErrorResponse(error);
    if(getCoreExperimentContext())return coreExperimentFailure(error);
    console.error('[Experiments GET Error]', error);
    return NextResponse.json({ error: 'Failed to load experiments' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  if(isStorageCoreEnabled()&&!getCoreExperimentContext()?.compatibilityRoute)return withCoreExperimentMutationRoute(req,POST);
  try {
    const body = await req.json();
    const context=getCoreExperimentContext();
    if(context){
      const receipt=await lookupCoreExperimentOperation(context,'create');
      if(receipt){
        const experiment=receipt.experiment as {id:string;type?:string;scope?:string;agentName?:string};
        if(!experiment?.id)throw Object.assign(new Error('Creation receipt unavailable'),{status:503});
        if(experiment.type==='llm' && !isJiuwenEnterpriseAgent(experiment.agentName || ''))await autoPairGroups(experiment.id);
        return NextResponse.json(body.createMode==='same-config'?{id:experiment.id,scope:experiment.scope||''}:{id:experiment.id},{status:body.createMode==='same-config'?201:200});
      }
    }
    const { username } = await resolveUser(req, body.user);
    if (!username) {
      return NextResponse.json({ error: 'user is required' }, { status: 400 });
    }
    const requestedVersions = parseExperimentAssetVersionRefs(body.assetVersions);
    if (requestedVersions) {
      await requireExperimentVersionActor(req, username);
      assertVersionBackend();
    }

    if (body.createMode === 'same-config') {
      const sourceExperimentId = String(body.sourceExperimentId || '').trim();
      if (!sourceExperimentId) {
        return NextResponse.json({ error: 'sourceExperimentId is required' }, { status: 400 });
      }
      if (requestedVersions) throw new EvaluationAssetError('按原条件复测不能覆盖资产版本，请通过复用配置明确切换版本');
      const source = context
        ? (await context.rpc('read', { experiment_id: sourceExperimentId }) as { experiment: { configSnapshotJson?: string } }).experiment
        : await prisma.experiment.findFirst({ where: { id: sourceExperimentId, user: username }, select: { configSnapshotJson: true } });
      if (source?.configSnapshotJson) {
        let snapshot: Record<string, unknown> = {};
        try { snapshot = JSON.parse(source.configSnapshotJson); } catch { /* Original clone validation handles legacy snapshots. */ }
        if (snapshot?.assetVersions) await requireExperimentVersionActor(req, username);
      }
      try {
        const cloned = await cloneExperimentFromFrozenConfig({ sourceExperimentId, user: username });
        recordUsageEvent({ user: username, featureKey: 'experiments', eventKey: 'experiment.create' });
        return NextResponse.json(cloned, { status: 201 });
      } catch (error) {
        if(error instanceof ReliabilityError)return NextResponse.json({error:error.message,code:error.code},{status:error.status});
        if(error instanceof BenchmarkProtocolError)return benchmarkErrorResponse(error,'benchmark/experiments/same-config');
        if(getCoreExperimentContext()&&error&&typeof error==='object'&&'status'in error)return coreExperimentFailure(error);
        const message = error instanceof Error ? error.message : '复制实验配置失败';
        return NextResponse.json({ error: message }, { status: message === 'source experiment not found' ? 404 : 409 });
      }
    }

    const agentEvalDatasetId = String(body.datasetId || '').trim();
    if (agentEvalDatasetId) await guardTraceDataset(req, agentEvalDatasetId, username, true);
    const coreDataset = agentEvalDatasetId && getCoreExperimentContext() && (await findCoreDataset(agentEvalDatasetId))?.datasetKind === 'benchmark'
      ? (await benchmarkCoreRpc<Array<{ id: string; agentEvalDatasetId: string; adapterKey: string; status: string }>>('dataset_list'))
        .find(dataset => dataset.agentEvalDatasetId === agentEvalDatasetId)
      : undefined;
    const publicBenchmarkDataset = coreDataset ? { benchmarkDataset: coreDataset } : agentEvalDatasetId && !getCoreExperimentContext()
      ? await prisma.agentEvalDataset.findFirst({
          where: {
            id: agentEvalDatasetId,
            user: { in: benchmarkDatasetOwners(username) },
            datasetKind: 'benchmark',
          },
          include: { benchmarkDataset: true },
        })
      : null;
    if (publicBenchmarkDataset) {
      if (requestedVersions) throw new EvaluationAssetError('Benchmark 沿用原有私有数据与运行快照，首版不支持 assetVersions');
      try {
        if (!publicBenchmarkDataset.benchmarkDataset || publicBenchmarkDataset.benchmarkDataset.status !== 'ready') {
          return NextResponse.json({ error: 'Benchmark 数据集尚未就绪' }, { status: 409 });
        }
        if (body.traceSource !== 'generate' || body.watchMode === true || body.type === 'llm') {
          return NextResponse.json(
            { error: 'Benchmark 数据集只支持单组实验并生成新 Trace' },
            { status: 400 },
          );
        }
        const executionTarget = body.executionTarget && typeof body.executionTarget === 'object'
          ? body.executionTarget as Record<string, unknown>
          : {};
        const agentName = String(body.agentName || '').trim();
        const executionAgent = String(executionTarget.agent || agentName).trim();
        const evaluatorIds = await benchmarkEvaluatorIds(
          username,
          body.evaluatorIds,
          publicBenchmarkDataset.benchmarkDataset.adapterKey,
        );
        const caseIds = Array.isArray(body.datasetCaseIds)
          ? body.datasetCaseIds.map(String).filter(Boolean)
          : [];
        const result = await createBenchmarkExperiment({
          user: username,
          name: String(body.name || ''),
          agentName,
          datasetId: publicBenchmarkDataset.benchmarkDataset.id,
          agentEvalDatasetId,
          caseSelection: caseIds.length
            ? { mode: 'explicit', caseIds }
            : { mode: 'all' },
          clientId: String(executionTarget.workerId || ''),
          evaluatorIds,
          evaluatorConfigs: body.evaluatorConfigs,
          evaluatorExecutionConfig: body.evaluatorExecutionConfig,
          runConfig: {
            platform: String(executionTarget.platform || ''),
            agent: executionAgent,
            agentOptions: executionTarget.agentOptions,
            model: executionTarget.model ? String(executionTarget.model) : undefined,
            agentTimeoutSeconds: body.agentTimeoutSeconds == null
              ? undefined
              : Number(body.agentTimeoutSeconds),
            executionConcurrency: body.executionConcurrency,
            ...(body.reliability !== undefined ? { reliability: body.reliability as CreateBenchmarkExperimentInput['runConfig']['reliability'] } : {}),
          },
        });
        recordUsageEvent({ user: username, featureKey: 'experiments', eventKey: 'experiment.create' });
        return NextResponse.json(result, { status: 201 });
      } catch (error) {
        if (error instanceof Error && !('code' in error)) {
          return NextResponse.json({ error: error.message }, { status: 400 });
        }
        return benchmarkErrorResponse(error, 'benchmark/experiments/create-shared');
      }
    }

    if (body.scope === 'benchmark') {
      if (requestedVersions) throw new EvaluationAssetError('Benchmark 沿用原有私有数据与运行快照，首版不支持 assetVersions');
      try {
        const benchmark = body.benchmark && typeof body.benchmark === 'object'
          ? body.benchmark as Record<string, unknown>
          : {};
        const executionTarget = benchmark.executionTarget
          && typeof benchmark.executionTarget === 'object'
          ? benchmark.executionTarget as Record<string, unknown>
          : {};
        const runConfig = benchmark.runConfig && typeof benchmark.runConfig === 'object'
          ? benchmark.runConfig as Record<string, unknown>
          : {};
        const rawSelection = benchmark.caseSelection && typeof benchmark.caseSelection === 'object'
          ? benchmark.caseSelection as Record<string, unknown>
          : { mode: 'all' };
        if (!['all', 'explicit'].includes(String(rawSelection.mode || ''))) {
          return NextResponse.json(
            { error: { code: 'CASE_SELECTION_INVALID', message: 'caseSelection.mode 只支持 all 或 explicit' } },
            { status: 400 },
          );
        }
        const caseSelection = rawSelection.mode === 'explicit'
          ? {
              mode: 'explicit' as const,
              caseIds: Array.isArray(rawSelection.caseIds)
                ? rawSelection.caseIds.map((id) => String(id))
                : [],
            }
          : { mode: 'all' as const };
        const result = await createBenchmarkExperiment({
          user: username,
          name: String(body.name || ''),
          agentName: body.agentName ? String(body.agentName) : undefined,
          datasetId: String(benchmark.datasetId || ''),
          caseSelection,
          clientId: String(executionTarget.clientId || ''),
          runConfig: {
            platform: String(runConfig.platform || ''),
            agent: String(runConfig.agent || ''),
            agentOptions: runConfig.agentOptions,
            model: runConfig.model ? String(runConfig.model) : undefined,
            agentTimeoutSeconds: runConfig.agentTimeoutSeconds == null
              ? undefined
              : Number(runConfig.agentTimeoutSeconds),
            executionConcurrency: runConfig.executionConcurrency as number | undefined,
            maxParallelAgentCases: runConfig.maxParallelAgentCases == null
              ? undefined
              : Number(runConfig.maxParallelAgentCases),
            ...(runConfig.reliability !== undefined
              ? { reliability: runConfig.reliability as CreateBenchmarkExperimentInput['runConfig']['reliability'] }
              : {}),
          },
          evaluatorIds: Array.isArray(body.evaluatorIds) ? body.evaluatorIds.map(String) : undefined,
          evaluatorConfigs: body.evaluatorConfigs,
          evaluatorExecutionConfig: body.evaluatorExecutionConfig,
        });
        recordUsageEvent({ user: username, featureKey: 'experiments', eventKey: 'experiment.create' });
        return NextResponse.json(result, { status: 201 });
      } catch (error) {
        return benchmarkErrorResponse(error, 'benchmark/experiments/create');
      }
    }

    const name = String(body.name || '').trim();
    const agentName = String(body.agentName || '').trim();
    const watchMode = body.watchMode === true;
    const type = String(body.type || 'single');
    const evaluatorIds: string[] = Array.isArray(body.evaluatorIds)
      ? body.evaluatorIds.map((id: unknown) => String(id)).filter(Boolean)
      : [];
    const scope = body.scope === 'skill-workbench' ? 'skill-workbench' : '';
    const skillName = scope ? String(body.skillName || '').trim() : '';
    const skillVersion = scope && Number.isInteger(Number(body.skillVersion))
      ? Number(body.skillVersion)
      : null;
    const preset = scope && ['trigger', 'use-case'].includes(String(body.preset || ''))
      ? String(body.preset)
      : null;
    const skillContext = body.skillContext && typeof body.skillContext === 'object' && !Array.isArray(body.skillContext)
      ? body.skillContext
      : null;
    let configSnapshot = body.configSnapshot && typeof body.configSnapshot === 'object' && !Array.isArray(body.configSnapshot)
      ? { ...body.configSnapshot }
      : null;
    if (configSnapshot) delete configSnapshot.assetVersions;

    if (!scope && body.traceSource === 'generate' && configSnapshot?.fiOrchestrate !== true) {
      let executionConcurrency: number;
      try { executionConcurrency = parseExecutionConcurrency(body.executionConcurrency ?? configSnapshot?.executionConcurrency); }
      catch { return NextResponse.json({ error: '执行并发必须为正整数' }, { status: 400 }); }
      configSnapshot = { ...configSnapshot, executionConcurrency };
      const target = body.executionTarget || configSnapshot.executionTarget;
      if (target && typeof target === 'object') {
        try {
          const resolved = await assertTraceGenerationTarget({ user: username, workerId: String(target.workerId || ''),
            platform: String(target.platform || ''), agent: String(target.agent || agentName), agentOptions: target.agentOptions });
          configSnapshot = { ...configSnapshot, executionTarget: { ...configSnapshot.executionTarget, ...target,
            agentOptions: resolved.agentOptions, agentParameterDefinition: resolved.definition } };
        } catch (error) { return NextResponse.json({ error: (error as Error).message }, { status: 400 }); }
      }

    }

    if (!name) {
      return NextResponse.json({ error: 'name is required' }, { status: 400 });
    }
    if (evaluatorIds.length < 1) {
      return NextResponse.json({ error: 'at least one evaluator is required' }, { status: 400 });
    }
    if (evaluatorIds.some((id) => id.startsWith('benchmark:'))) {
      return NextResponse.json(
        { error: 'Benchmark Evaluator 只能用于 Benchmark 数据集' },
        { status: 400 },
      );
    }
    if (scope && (!skillName || skillVersion == null || !preset)) {
      return NextResponse.json({ error: 'Skill 实验缺少 Skill、版本或预设上下文' }, { status: 400 });
    }
    if (type === 'llm' && requestedVersions?.dataset) throw new EvaluationAssetError('原 LLM Trace 配对流程不绑定数据集版本，请使用单组数据集评测');
    const versions = await resolveExperimentAssetVersions({ request: req, user: username, refs: requestedVersions,
      datasetId: type === 'llm' ? '' : agentEvalDatasetId, evaluatorIds, agentName, executionTarget: body.executionTarget || configSnapshot?.executionTarget });
    if (versions.assetVersions?.dataset && !requestedVersions?.dataset
      && !confirmsCurrentDatasetVersion(Array.isArray(body.cases) ? body.cases : [], versions.assetVersions.dataset)) delete versions.assetVersions.dataset;
    if (versions.assetVersions) configSnapshot = { ...configSnapshot, assetVersions: versions.assetVersions,
      ...(versions.assetVersions.dataset ? { datasetId: versions.assetVersions.dataset.businessId } : {}) };
    const frozenSnapshot = await withFrozenCustomEvaluators(username, evaluatorIds, configSnapshot || {}, versions.evaluatorRefs);

    let evaluatorConfigsJson: string;
    try {
      evaluatorConfigsJson = Object.keys(versions.evaluatorRefs).length
        ? prepareFrozenEvaluatorConfigs(evaluatorIds, frozenSnapshot.customEvaluatorSnapshots.cards, body.evaluatorConfigs, body.evaluatorExecutionConfig)
        : await prepareExperimentEvaluatorConfigs(username, evaluatorIds, body.evaluatorConfigs, body.evaluatorExecutionConfig);
    } catch (error) {
      return NextResponse.json({ error: error instanceof EvaluatorRunConfigValidationError ? error.message : 'invalid evaluatorConfigs' }, { status: 400 });
    }

    // 对比实验：type='llm' → createComparisonExperiment + autoPairGroups
    if (type === 'llm') {
      if (scope) {
        return NextResponse.json({ error: 'Skill 实验不支持通用 LLM 对比类型' }, { status: 400 });
      }
      if (watchMode) {
        return NextResponse.json({ error: 'comparison experiment does not support watchMode' }, { status: 400 });
      }
      const groups = Array.isArray(body.groups) ? body.groups : [];
      if (groups.length < 2) {
        return NextResponse.json({ error: 'comparison experiment requires at least 2 groups' }, { status: 400 });
      }
      try {
        const { id } = await createComparisonExperiment({
          configSnapshot: frozenSnapshot,
          frozenCustomEvaluators: frozenSnapshot.customEvaluatorSnapshots,
          user: username, name, agentName,
          variableDimension: String(body.variableDimension || 'llm'),
          groups: groups.map((g: { key?: unknown; value?: unknown }) => ({
            key: String(g.key ?? ''),
            value: String(g.value ?? ''),
          })),
          evaluatorIds,
          evaluatorConfigsJson,
        });
        // autoPairGroups 查候选 trace + 为可比配对创建 case
        if (!isJiuwenEnterpriseAgent(agentName)) await autoPairGroups(id);
        return NextResponse.json({ id });
      } catch (e) {
        if(getCoreExperimentContext()&&e&&typeof e==='object'&&'status'in e)return coreExperimentFailure(e);
        const msg = e instanceof Error ? e.message : 'comparison creation failed';
        return NextResponse.json({ error: msg }, { status: 400 });
      }
    }

    // 单组实验（type 缺省='single'）
    let cases: CaseInput[] = Array.isArray(body.cases) ? body.cases.map((item: CaseInput) => ({ ...item, values: withoutExperimentReferenceOverride(item.values) })) : [];
    // 监听模式允许 0 条 case 起步（纯监听，后续该 Agent 新 trace 自动进来评）
    if (!watchMode && cases.length < 1) {
      return NextResponse.json({ error: 'at least one case is required' }, { status: 400 });
    }
    if (watchMode && !agentName) {
      return NextResponse.json({ error: 'watch mode requires agentName' }, { status: 400 });
    }
    if (requestedVersions) await assertExperimentCaseTraceOwnership(username, cases);
    if (requestedVersions?.dataset && versions.assetVersions?.dataset) {
      cases = bindVersionedExperimentCases(cases, versions.assetVersions.dataset);
      cases = await applyExperimentReferenceOverrides(username, cases, versions.assetVersions.dataset);
    } else if (cases.some(item => item.referenceOverride !== undefined)) throw new EvaluationAssetError('本次实验答案覆盖必须关联所选数据集版本');

    const datasetHashes = new Map<CaseInput, string>();
    for (const item of cases) {
      const datasetId = String(item.datasetId || agentEvalDatasetId || '');
      if (!datasetId) continue;
      const guarded = await guardTraceDataset(req, datasetId, username, true);
      const frozenCases = versions.assetVersions?.dataset?.definition.cases;
      const dataset = requestedVersions?.dataset
        ? { cases: Array.isArray(frozenCases) ? frozenCases as DatasetCase[] : [] }
        : await findAgentDataset(username, datasetId);
      const source = dataset?.cases.find(c => c.id === item.datasetCaseId);
      if (item.datasetCaseId && !source) throw new GenerationError('INVALID_CONFIG', '来源数据集 Case 不存在或不可访问', 422);
      if (source) {
        item.datasetId = datasetId;
        datasetHashes.set(item, datasetCaseContentHash(source));
      }
      if (guarded && !requestedVersions?.dataset) {
        if (!source) throw new GenerationError('INVALID_CONFIG', '请选择有效的数据项', 422);
        item.input = source.input;
        item.datasetInput = source.input;
        item.referenceOutput = source.expectedOutput;
        item.values = source.values;
        item.turns = source.turns;
        item.datasetId = datasetId;
      }
    }
    let normalizedCases: Array<Omit<CaseInput, 'faultInjectionType'> & {
      evaluatorContextJson: string | null
      faultInjectionType: string | null
      caseValuesJson: string | null
    }>;
    try {
      normalizedCases = cases.map((item) => {
        const evaluatorContextJson = serializeEvaluatorCaseContext(item.evaluatorContext);
        const fault =
          (typeof item.faultInjectionType === 'string' && item.faultInjectionType.trim()) ||
          (typeof item.values?.fault_injection_type === 'string'
            ? String(item.values.fault_injection_type).trim()
            : '') ||
          null;
        const visibleValues = {
          ...experimentCaseValues(item),
          ...(fault ? { fault_injection_type: fault } : {}),
        };
        const datasetId = String(item.datasetId || '').trim();
        const datasetCaseId = String(item.datasetCaseId || '').trim();
        const caseValues = withExperimentDatasetCaseBinding(
          visibleValues,
          datasetId && datasetCaseId ? { datasetId, caseId: datasetCaseId, contentHash: datasetHashes.get(item) } : null,
        );
        const caseValuesJson = Object.keys(caseValues).length ? JSON.stringify(caseValues) : null;
        const { faultInjectionType: _ignoredFault, ...rest } = item;
        void _ignoredFault;
        return {
          ...rest,
          evaluatorContextJson,
          faultInjectionType: fault,
          caseValuesJson,
        };
      });
    } catch (error) {
      if (error instanceof EvaluationAssetError) throw error;
      const message = error instanceof Error ? error.message : 'invalid evaluatorContext';
      return NextResponse.json(
        { error: error instanceof EvaluatorContextValidationError ? message : 'invalid evaluatorContext' },
        { status: 400 },
      );
    }

    const experimentData = {
        user: username,
        name,
        type: 'single',
        agentName,
        evaluatorIdsJson: JSON.stringify(evaluatorIds),
        evaluatorConfigsJson,
        status: 'draft',
        scope,
        skillName,
        skillVersion,
        preset,
        skillContextJson: skillContext ? JSON.stringify(skillContext) : null,
        configSnapshotJson: JSON.stringify(frozenSnapshot),
        watchMode,
        watchEnabledAt: watchMode ? new Date() : null,
        cases: {
          create: normalizedCases.map((c) => ({
            executionId: c.executionId ? String(c.executionId) : null,
            taskId: c.taskId ? String(c.taskId) : null,
            input: String(c.input ?? ''),
            datasetInput:
              c.datasetInput != null && String(c.datasetInput).trim() !== ''
                ? String(c.datasetInput)
                : null,
            actualOutput: String(c.actualOutput ?? ''),
            referenceOutput:
              c.referenceOutput != null && String(c.referenceOutput).trim() !== ''
                ? String(c.referenceOutput)
                : null,
            evaluatorContextJson: c.evaluatorContextJson,
            faultInjectionType: c.faultInjectionType,
            caseValuesJson: c.caseValuesJson,
          })),
        },
    };
    const experiment = getCoreExperimentContext()?await createCoreExperimentRecord(experimentData):await prisma.experiment.create({data:experimentData,select:{id:true}});

    recordUsageEvent({ user: username, featureKey: 'experiments', eventKey: 'experiment.create' });

    return NextResponse.json({ id: experiment.id });
  } catch (error) {
    if (error instanceof EvaluationAssetError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof GenerationError) return generationErrorResponse(error);
    console.error('[Experiments POST Error]', error);
    if (error instanceof EvaluatorSkillError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: 'Failed to create experiment' }, { status: 500 });
  }
}
