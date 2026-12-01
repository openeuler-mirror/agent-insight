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

import {isStorageCoreEnabled} from '@/lib/storage-core/mode';
import {withCoreDatasetRoute,getCoreDatasetContext,coreDatasetFailure,setCoreDatasetOperationResult} from '@/lib/storage-core/datasets';

import { traceIdentity, guardTraceDataset, generationErrorResponse } from '@/server/trace-datasets/http';
import { ZodError } from 'zod';
import { GenerationError, normalizeTraceCases, TRACE_FIELDS } from '@/lib/trace-datasets/contracts';
import { randomUUID } from 'crypto';
import { NextResponse } from 'next/server';
import {
  readUserAgentDatasets,
  readAgentDatasetReferences,
  readAgentDatasetSummaries,
  findAgentDataset,
  createAgentDatasetRecord,
  updateAgentDatasetRecord,
  normalizeDatasetKind,
  normalizeTags,
  normalizeFields,
  validateDatasetFieldKeysForWrite,
  duplicateDatasetFieldName,
  normalizeCases,
  prepareDatasetCasesForPersistence,
  validateCasesForKind,
  type AgentDatasetRecord,
} from '@/server/agent_datasets_storage';
import { recordUsageEvent } from '@/lib/usage-analytics/collector';
import { listFaultModeIds } from '@/lib/reliability/fault-modes';
import { ensureBuiltinReliabilityDataset } from '@/server/builtin-example/ensure-reliability-dataset';
import { isBuiltinReliabilityDataset } from '@/lib/agent-dataset-builtin';
import {
  decoratePublicBenchmarkDatasets,
  isReadOnlyBenchmarkDataset,
} from '@/lib/benchmark/public-dataset';
import { resolveUser } from '@/lib/auth/auth';
import { DatasetJsonlError, parseMultiturnDatasetJsonl } from '@/lib/multiturn-dataset-jsonl';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return (withCoreDatasetRoute(request, datasetGET));
}
async function datasetGET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const user = (searchParams.get('user') || '').trim();
    if (!user) {
      return NextResponse.json({ error: 'user is required' }, { status: 400 });
    }
    const { username } = await resolveUser(request, user);
    if (!username) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const includeTrace = (await traceIdentity(request, false)) === user;
    await ensureBuiltinReliabilityDataset(user).catch(() => undefined);
    // 可选过滤：?targetSkill=<name> 拉挂在某 skill 上的；?targetSkill=__none__ 拉通用 agent eval（targetSkill === ''）。
    // 不传则全部。
    const targetSkillParam = searchParams.get('targetSkill');
    const wantedTargetSkill = targetSkillParam === null
      ? undefined
      : targetSkillParam === '__none__' ? '' : targetSkillParam.trim();
    const view = searchParams.get('view');
    if (view === 'summary') {
      const datasets = await readAgentDatasetSummaries(user, wantedTargetSkill, includeTrace);
      return NextResponse.json(await decoratePublicBenchmarkDatasets(user, datasets));
    }
    if (view === 'reference') {
      const datasets = await readAgentDatasetReferences(user, wantedTargetSkill, includeTrace);
      return NextResponse.json(await decoratePublicBenchmarkDatasets(user, datasets));
    }
    let datasets = await readUserAgentDatasets(user, includeTrace);
    if (targetSkillParam !== null) {
      const wanted = targetSkillParam === '__none__' ? '' : targetSkillParam.trim();
      datasets = datasets.filter(d => (d.targetSkill ?? '') === wanted);
    }
    datasets.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

    return NextResponse.json(await decoratePublicBenchmarkDatasets(user, datasets));
  } catch (error) {
    if (getCoreDatasetContext()) return coreDatasetFailure(error);
    console.error('agent-datasets GET error:', error);
    return NextResponse.json({ error: 'failed to load datasets' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return (withCoreDatasetRoute(request, datasetPOST));
}
async function datasetPOST(request: Request) {
  try {
    const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const isJsonl = contentType === 'application/x-ndjson';
    const jsonBody = isJsonl ? null : await request.json();
    const requestedUser = isJsonl ? null : String(jsonBody.user || '').trim();
    if (!isJsonl && !requestedUser) {
      return NextResponse.json({ error: 'user is required' }, { status: 400 });
    }
    const { username: user } = await resolveUser(request, requestedUser);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    const body = isJsonl ? parseMultiturnDatasetJsonl(await request.text()) : jsonBody;

    const name = String(body.name || '').trim();
    if (!name) {
      return NextResponse.json({ error: 'dataset name is required' }, { status: 400 });
    }

    if (body.datasetKind === 'benchmark') {
      return NextResponse.json(
        { error: 'Benchmark 数据集只能通过受控导入流程创建' },
        { status: 403 },
      );
    }
    const datasetKind = normalizeDatasetKind(body.datasetKind);
    const fieldKeyError = validateDatasetFieldKeysForWrite(body.fields);
    if (fieldKeyError) {
      return NextResponse.json({ error: fieldKeyError }, { status: 400 });
    }
    const fields = normalizeFields(body.fields, datasetKind);
    const duplicateFieldName = duplicateDatasetFieldName(fields);
    if (duplicateFieldName) {
      return NextResponse.json(
        { error: `field name ${duplicateFieldName} already exists` },
        { status: 400 },
      );
    }
    const normalizedCases = normalizeCases(body.cases);
    const allowedFaultModeIds =
      datasetKind === 'reliability' ? await listFaultModeIds() : undefined;
    const validationErrors = validateCasesForKind(normalizedCases, datasetKind, {
      allowedFaultModeIds,
    });
    if (validationErrors.length > 0) {
      return NextResponse.json(
        {
          error: validationErrors[0].message,
          details: validationErrors.map((item) => ({
            caseId: item.caseId,
            field: item.field,
          })),
        },
        { status: 422 },
      );
    }
    const { cases, warnings } = await prepareDatasetCasesForPersistence({
      nextCases: normalizedCases,
    });

    const now = new Date().toISOString();
    const dataset: AgentDatasetRecord = {
      id: randomUUID(),
      user,
      name,
      description: String(body.description || '').trim(),
      targetAgent: String(body.targetAgent || '').trim(),
      targetSkill: String(body.targetSkill || '').trim(),
      tags: normalizeTags(body.tags),
      fields,
      cases,
      datasetKind,
      createdAt: now,
      updatedAt: now,
    };

    setCoreDatasetOperationResult({warnings});
    await createAgentDatasetRecord(dataset);

    recordUsageEvent({ user, featureKey: 'dataset', eventKey: 'dataset.create' });

    return NextResponse.json({ success: true, dataset, warnings });
  } catch (error) {
    if (error instanceof DatasetJsonlError) {
      return NextResponse.json({ error: error.message, line: error.line, field: error.field }, { status: 422 });
    }
    if(error instanceof ZodError)return NextResponse.json({error:'逐轮配置无效：'+error.issues.map(issue=>issue.message).join('；')},{status:422});
    if(error instanceof GenerationError)return generationErrorResponse(error);
    if (getCoreDatasetContext()) return coreDatasetFailure(error);
    console.error('agent-datasets POST error:', error);
    return NextResponse.json({ error: 'failed to create dataset' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  return (withCoreDatasetRoute(request, datasetPATCH));
}
async function datasetPATCH(request: Request) {
  try {
    const body = await request.json();
    const user = String(body.user || '').trim();
    const id = String(body.id || '').trim();
    if (!user || !id) {
      return NextResponse.json({ error: 'user and id are required' }, { status: 400 });
    }
    const { username } = await resolveUser(request, user);
    if (!username) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const trace = await guardTraceDataset(request, id, user, true);
    const current = await findAgentDataset(user, id);
    if (!current) {
      return NextResponse.json({ error: 'dataset not found' }, { status: 404 });
    }
    if (isBuiltinReliabilityDataset(current)) {
      return NextResponse.json(
        { error: '内置可靠性评测集由系统维护，不可编辑' },
        { status: 403 },
      );
    }
    if (current.datasetKind === 'benchmark' || await isReadOnlyBenchmarkDataset(user, id)) {
      return NextResponse.json(
        { error: 'Benchmark 数据集由系统导入并维护，不可编辑' },
        { status: 403 },
      );
    }

    if (trace && ((body.datasetKind !== undefined && body.datasetKind !== 'ideal_output') || (body.fields !== undefined && (!Array.isArray(body.fields) || body.fields.length !== 2 || body.fields.some((f: { key: string; type: string } | null, i: number) => !f || f.key !== TRACE_FIELDS[i].key || f.type !== 'text'))))) {
      throw new GenerationError('INVALID_CONFIG', 'Trace 数据集固定为理想输出，且只允许 input/reference_output 两列', 422);
    }
    if (trace && ((body.name !== undefined && String(body.name).trim().length > 50) || (body.description !== undefined && String(body.description).length > 200))) throw new GenerationError('INVALID_CONFIG', '名称最多50字，描述最多200字', 422);
    const nextName = body.name !== undefined ? String(body.name || '').trim() : current.name;
    if (!nextName) {
      return NextResponse.json({ error: 'dataset name is required' }, { status: 400 });
    }

    const nextDatasetKind =
      body.datasetKind !== undefined ? normalizeDatasetKind(body.datasetKind) : current.datasetKind;
    const fieldKeyError = validateDatasetFieldKeysForWrite(body.fields);
    if (fieldKeyError) {
      return NextResponse.json({ error: fieldKeyError }, { status: 400 });
    }
    const nextFields = body.fields !== undefined
      ? normalizeFields(body.fields, nextDatasetKind)
      : current.fields;
    const duplicateFieldName = duplicateDatasetFieldName(nextFields);
    if (duplicateFieldName) {
      return NextResponse.json(
        { error: `field name ${duplicateFieldName} already exists` },
        { status: 400 },
      );
    }
    const inputCases = body.cases !== undefined ? (trace ? normalizeTraceCases(body.cases) : normalizeCases(body.cases)) : current.cases;

    // datasetKind 或 cases 任一变化时都要重新校验：
    // 比如把已有 ideal_output 数据集改成 reliability，原 case 可能没有 fault_injection_type。
    if (body.cases !== undefined || body.datasetKind !== undefined) {
      const allowedFaultModeIds =
        nextDatasetKind === 'reliability' ? await listFaultModeIds() : undefined;
      const validationErrors = validateCasesForKind(inputCases, nextDatasetKind, {
        allowedFaultModeIds,
      });
      if (validationErrors.length > 0) {
        return NextResponse.json(
          {
            error: validationErrors[0].message,
            details: validationErrors.map((item) => ({
              caseId: item.caseId,
              field: item.field,
            })),
          },
          { status: 422 },
        );
      }
    }

    const preparedCasesResult =
      trace ? { cases: inputCases, warnings: [] } : body.cases !== undefined
        ? await prepareDatasetCasesForPersistence({
            nextCases: inputCases,
            previousCases: current.cases,
          })
        : { cases: current.cases, warnings: [] };

    const updated: AgentDatasetRecord = {
      ...current,
      name: nextName,
      description: body.description !== undefined ? String(body.description || '').trim() : current.description,
      targetAgent: !trace && body.targetAgent !== undefined ? String(body.targetAgent || '').trim() : current.targetAgent,
      targetSkill: !trace && body.targetSkill !== undefined ? String(body.targetSkill || '').trim() : current.targetSkill,
      tags: !trace && body.tags !== undefined ? normalizeTags(body.tags) : current.tags,
      fields: nextFields,
      cases: preparedCasesResult.cases,
      datasetKind: nextDatasetKind,
      updatedAt: new Date().toISOString(),
    };

    setCoreDatasetOperationResult({warnings: preparedCasesResult.warnings});
    const ok = await updateAgentDatasetRecord(updated);
    if (!ok) {
      return NextResponse.json({ error: 'dataset not found' }, { status: 404 });
    }
    recordUsageEvent({ user, featureKey: 'dataset', eventKey: 'dataset.sample.update' });

    return NextResponse.json({ success: true, dataset: updated, warnings: preparedCasesResult.warnings });
  } catch (error) {
    if(error instanceof ZodError)return NextResponse.json({error:'逐轮配置无效：'+error.issues.map(issue=>issue.message).join('；')},{status:422});
    if (error instanceof GenerationError) return generationErrorResponse(error);
    if (getCoreDatasetContext()) return coreDatasetFailure(error);
    console.error('agent-datasets PATCH error:', error);
    return NextResponse.json({ error: 'failed to update dataset' }, { status: 500 });
  }
}
