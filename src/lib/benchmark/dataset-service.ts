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

import { recordPublishedDatasetVersion } from '@/server/agent_datasets_storage'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'

import type {
  JsonValue,
} from '../../../packages/benchmark-protocol/src/contracts'
import { canonicalJson, fingerprintJson } from '../../../packages/benchmark-protocol/src/contracts'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { parseMetricDefinitions, type MetricDefinitions } from './metric-presentation'
import { withoutBenchmarkImportTag } from './presentation'
import { prisma } from '@/lib/storage/prisma'


type ImportBenchmarkDatasetInput = {
  user: string
  name: string
  description?: string
  source?: Record<string, JsonValue>
  createOnly?: boolean
  cases: Array<{ taskId: string; datasetVersion: string; input: string; metricDefinitions?: MetricDefinitions }>
}

function newDatasetCaseId(): string {
  return `bdc_${randomUUID().replaceAll('-', '')}`
}

export function buildBenchmarkDatasetFields(): JsonValue {
  return [
    { id: 'input', key: 'input', path: 'input', label: '输入', type: 'text', displayType: 'text', system: true },
    { id: 'externalCaseId', key: 'externalCaseId', path: 'externalCaseId', label: '任务标识', type: 'text', displayType: 'code', system: true },
  ]
}

function retainedDatasetTags(tagsJson: string): string {
  try {
    const tags: unknown = JSON.parse(tagsJson)
    if (Array.isArray(tags)) {
      return JSON.stringify(withoutBenchmarkImportTag(tags.filter((tag): tag is string => typeof tag === 'string')))
    }
  } catch {
    // Invalid stored tags have no usable labels.
  }
  return '[]'
}

export async function importBenchmarkDataset(input: ImportBenchmarkDatasetInput): Promise<{
  id: string
  contentHash: string
  caseCount: number
  reused: boolean
}> {
  const user = input.user.trim()
  const name = input.name.trim()
  if (!user || !name) {
    throw new BenchmarkProtocolError('DATASET_IDENTITY_INVALID', '数据集 user 和 name 不能为空', 400)
  }
  if (!Array.isArray(input.cases) || input.cases.length < 1) {
    throw new BenchmarkProtocolError('DATASET_EMPTY', 'Benchmark 数据集至少包含一个 Case', 400)
  }

  const seenCaseIds = new Set<string>()
  const rows = input.cases.map(({ taskId, datasetVersion, input: instruction, metricDefinitions }, ordinal) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}(?:\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127})?$/.test(taskId) || !/^[a-f0-9]{64}$/.test(datasetVersion) || !instruction.trim()) {
      throw new BenchmarkProtocolError('HARBOR_CASE_INVALID', 'Harbor Task 索引缺少有效的任务标识、版本或题面')
    }
    if (seenCaseIds.has(taskId)) {
      throw new BenchmarkProtocolError('DATASET_CASE_DUPLICATE', `数据集包含重复 Case：${taskId}`, 409)
    }
    seenCaseIds.add(taskId)
    const metrics = parseMetricDefinitions(metricDefinitions)
    const reference = { taskId, datasetVersion, ...(Object.keys(metrics).length ? { metricDefinitions: metrics } : {}) }
    const raw = { ...reference, input: instruction }
    return {
      id: newDatasetCaseId(), externalCaseId: taskId, instruction, ordinal,
      rawCaseJson: canonicalJson(raw), publicPayloadJson: canonicalJson(reference), privatePayloadJson: '{}',
      sourceFingerprint: fingerprintJson(raw), publicFingerprint: fingerprintJson(reference), privateFingerprint: fingerprintJson({}),
    }
  })
  const contentHash = fingerprintJson(
    rows.map((row) => ({
      externalCaseId: row.externalCaseId,
      sourceFingerprint: row.sourceFingerprint,
    })),
  )
  const sourceJson = canonicalJson((input.source || {}) as JsonValue)
  const publicCases = rows.map((row) => ({
    id: row.id,
    input: row.instruction,
    expectedOutput: '',
    evaluationFocus: '',
    tags: [],
    trajectory: '',
    values: {
      externalCaseId: row.externalCaseId,
    },
  }))
  const publicCasesJson = canonicalJson(publicCases)
  const fieldsJson = canonicalJson(buildBenchmarkDatasetFields())
  const referenceCasesJson = canonicalJson(
    publicCases.map(({ id, input: caseInput, expectedOutput, evaluationFocus, tags }) => ({
      id,
      input: caseInput,
      expectedOutput,
      evaluationFocus,
      tags,
    })) as JsonValue,
  )
  const persistenceRows = rows.map(({ instruction: _instruction, ...row }) => row)
  const sameContent = await prisma.benchmarkDataset.findFirst({
    where: { user, adapterKey: 'harbor', contentHash },
  })
  if (sameContent) {
    if (sameContent.status !== 'ready') {
      if (input.createOnly) {
        throw new BenchmarkProtocolError('DATASET_NOT_READY', `已有同内容的数据集 ${sameContent.name}，当前状态为 ${sameContent.status}`, 409)
      }
      await prisma.benchmarkDataset.update({
        where: { id: sameContent.id },
        data: { status: 'ready' },
      })
    }
    return {
      id: sameContent.id,
      contentHash,
      caseCount: sameContent.caseCount,
      reused: true,
    }
  }

  const existing = await prisma.benchmarkDataset.findUnique({
    where: { user_name: { user, name } },
    include: { _count: { select: { bindings: true } } },
  })
  if (existing?.contentHash === contentHash && existing.adapterKey === 'harbor') {
    return { id: existing.id, contentHash, caseCount: existing.caseCount, reused: true }
  }
  if (existing && input.createOnly) {
    throw new BenchmarkProtocolError('DATASET_NAME_IN_USE', '自动导入发现同名数据集，请为新版本指定新名称', 409)
  }
  if (existing && existing.adapterKey !== 'harbor') {
    throw new BenchmarkProtocolError('DATASET_NAME_IN_USE', '已有其他数据集使用该名称，请为 Harbor 数据集指定新名称', 409)
  }
  if (existing?._count.bindings) {
    throw new BenchmarkProtocolError(
      'DATASET_IN_USE',
      '该数据集已被实验引用，不能用不同内容覆盖；请使用新的数据集名称',
      409,
    )
  }

  const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    if (existing) {
      const previous = await tx.agentEvalDataset.findUniqueOrThrow({ where: { id: existing.agentEvalDatasetId } })
      await recordPublishedDatasetVersion(tx, previous, 'benchmark-import')
      await tx.benchmarkDatasetCase.deleteMany({ where: { datasetId: existing.id } })
      const publishedDataset = await tx.agentEvalDataset.update({
        where: { id: existing.agentEvalDatasetId },
        data: {
          description: input.description || '',
          casesJson: publicCasesJson,
          fieldsJson,
          tagsJson: retainedDatasetTags(previous.tagsJson),
          caseCount: rows.length,
          referenceCasesJson,
          datasetKind: 'benchmark',
          projectionReady: true,
        },
      })
      await recordPublishedDatasetVersion(tx, publishedDataset, 'benchmark-import')
      const dataset = await tx.benchmarkDataset.update({
        where: { id: existing.id },
        data: {
          adapterKey: 'harbor',
          contentHash,
          status: 'ready',
          caseCount: rows.length,
          sourceJson,
          cases: { createMany: { data: persistenceRows } },
        },
      })
      return dataset
    }

    const agentEvalDatasetId = `aeds_${randomUUID().replaceAll('-', '')}`
    const publishedDataset = await tx.agentEvalDataset.create({
      data: {
        id: agentEvalDatasetId,
        user,
        name,
        description: input.description || '',
        casesJson: publicCasesJson,
        fieldsJson,
        caseCount: rows.length,
        referenceCasesJson,
        datasetKind: 'benchmark',
        projectionReady: true,
      },
    })
    await recordPublishedDatasetVersion(tx, publishedDataset, 'benchmark-import')
    return tx.benchmarkDataset.create({
      data: {
        agentEvalDatasetId,
        user,
        name,
        adapterKey: 'harbor',
        contentHash,
        status: 'ready',
        caseCount: rows.length,
        sourceJson,
        cases: { createMany: { data: persistenceRows } },
      },
    })
  })

  return { id: result.id, contentHash, caseCount: rows.length, reused: false }
}
