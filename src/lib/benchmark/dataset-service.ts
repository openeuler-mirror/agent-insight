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

import {createHash} from 'node:crypto'
import { presetDatasetId, registerHarborPreset } from './preset-catalog'
import {benchmarkCoreContext,benchmarkCoreRpc,usesCoreBenchmark} from './core-store'
import { recordPublishedDatasetVersion } from '@/server/agent_datasets_storage'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'

import type {
  BenchmarkPresentationColumn,
  JsonValue,
} from '../../../packages/benchmark-protocol/src/contracts'
import { canonicalJson, fingerprintJson } from '../../../packages/benchmark-protocol/src/contracts'
import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { prisma } from '@/lib/storage/prisma'

import { getBenchmarkAdapter } from './adapter-registry'

type ImportBenchmarkDatasetInput = {
  user: string
  name: string
  description?: string
  adapterKey?: string
  createOnly?: boolean
  shareWorkspace?: boolean
  source?: Record<string, JsonValue>
  cases: unknown[]
}

function newDatasetCaseId(): string {
  return `bdc_${randomUUID().replaceAll('-', '')}`
}

function asJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function datasetFieldType(type: BenchmarkPresentationColumn['type']): 'text' | 'number' | 'boolean' | 'json' {
  if (type === 'number' || type === 'boolean') return type
  return 'text'
}

function datasetFieldKey(path: string): string {
  const raw = path.startsWith('values.') ? path.slice('values.'.length) : path
  const normalized = raw.replace(/[^A-Za-z0-9_]/g, '_')
  return /^[A-Za-z]/.test(normalized) ? normalized : `field_${normalized}`
}

export function buildBenchmarkDatasetFields(
  adapterKey = 'harbor',
  adapter = getBenchmarkAdapter(adapterKey),
): JsonValue {
  const columns = adapter.manifest.presentation?.caseTable.columns || []
  const fields: Array<Record<string, JsonValue>> = []
  const seen = new Set<string>()
  for (const column of columns) {
    let key = datasetFieldKey(column.path)
    let suffix = 2
    while (seen.has(key)) {
      key = `${datasetFieldKey(column.path)}_${suffix}`
      suffix += 1
    }
    seen.add(key)
    fields.push({
      id: key,
      key,
      path: column.path,
      label: column.label,
      type: datasetFieldType(column.type),
      displayType: column.type,
      ...(column.width == null ? {} : { width: column.width }),
      ...(column.format == null ? {} : { format: column.format }),
      ...(column.truncate == null ? {} : { truncate: column.truncate }),
      ...(column.description == null ? {} : { description: column.description }),
      system: true,
    })
  }
  if (fields.length === 0) {
    fields.push(
      {
        id: 'input',
        key: 'input',
        path: 'input',
        label: '输入',
        type: 'text',
        displayType: 'text',
        system: true,
      },
      {
        id: 'externalCaseId',
        key: 'externalCaseId',
        path: 'externalCaseId',
        label: `${adapterKey} Case`,
        type: 'text',
        displayType: 'code',
        system: true,
      },
    )
  }
  return fields as JsonValue
}

export async function importBenchmarkDataset(input: ImportBenchmarkDatasetInput, destination?: 'platform-preset'): Promise<{
  id: string
  contentHash: string
  caseCount: number
  reused: boolean
}> {
  const adapterKey = input.adapterKey || 'harbor'
  const user = input.user.trim()
  const name = input.name.trim()
  if (!user || !name) {
    throw new BenchmarkProtocolError('DATASET_IDENTITY_INVALID', '数据集 user 和 name 不能为空', 400)
  }
  if (!Array.isArray(input.cases) || input.cases.length < 1) {
    throw new BenchmarkProtocolError('DATASET_EMPTY', 'Benchmark 数据集至少包含一个 Case', 400)
  }

  const original={user,name,description:input.description||'',adapterKey,source:input.source||{},cases:input.cases,...(input.createOnly ? { createOnly: true } : {}),...(input.shareWorkspace ? { shareWorkspace: true } : {})}
  if(destination !== 'platform-preset' && usesCoreBenchmark()){
    const context=benchmarkCoreContext();if(user!==context.actor.username)throw new BenchmarkProtocolError('DATASET_ACTOR_MISMATCH','数据集用户与当前身份不一致',403)
    const prior=await benchmarkCoreRpc<{id:string;contentHash:string;caseCount:number}|null>('lookup_operation',{kind:'dataset_import',operation_key:context.operationKey,operation_request:original})
    if(prior)return {id:prior.id,contentHash:prior.contentHash,caseCount:prior.caseCount,reused:true}
  }
  const adapter = getBenchmarkAdapter(adapterKey)
  const seenCaseIds = new Set<string>()
  const rows = input.cases.map((rawCase, ordinal) => {
    const split = adapter.validateAndSplitCase(rawCase)
    if (seenCaseIds.has(split.externalCaseId)) {
      throw new BenchmarkProtocolError(
        'DATASET_CASE_DUPLICATE',
        `数据集包含重复 Case：${split.externalCaseId}`,
        409,
      )
    }
    seenCaseIds.add(split.externalCaseId)
    const raw = asJsonValue(rawCase)
    return {
      id: newDatasetCaseId(),
      externalCaseId: split.externalCaseId,
      rawCaseJson: canonicalJson(raw),
      publicPayloadJson: canonicalJson(split.publicPayload),
      privatePayloadJson: canonicalJson(split.privatePayload),
      sourceFingerprint: fingerprintJson(raw),
      publicFingerprint: split.publicFingerprint,
      privateFingerprint: split.privateFingerprint,
      ordinal,
      catalogProjection: split.catalogProjection,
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
    input: row.catalogProjection.input,
    expectedOutput: '',
    evaluationFocus: '',
    tags: [...(row.catalogProjection.tags || [])],
    trajectory: '',
    values: {
      ...row.catalogProjection.values,
      externalCaseId: row.externalCaseId,
    },
  }))
  const publicCasesJson = canonicalJson(publicCases)
  const fieldsJson = canonicalJson(buildBenchmarkDatasetFields(adapterKey, adapter))
  const referenceCasesJson = canonicalJson(
    publicCases.map(({ id, input: caseInput, expectedOutput, evaluationFocus, tags }) => ({
      id,
      input: caseInput,
      expectedOutput,
      evaluationFocus,
      tags,
    })) as JsonValue,
  )
  const persistenceRows = rows.map((row) => ({
    id: row.id,
    externalCaseId: row.externalCaseId,
    rawCaseJson: row.rawCaseJson,
    publicPayloadJson: row.publicPayloadJson,
    privatePayloadJson: row.privatePayloadJson,
    sourceFingerprint: row.sourceFingerprint,
    publicFingerprint: row.publicFingerprint,
    privateFingerprint: row.privateFingerprint,
    ordinal: row.ordinal,
  }))
  const sourceProfile = typeof input.source?.profileKey === 'string' ? input.source.profileKey : ''
  const datasetTags = [adapter.manifest.displayName, sourceProfile].filter(Boolean)

  if (destination === 'platform-preset' || usesCoreBenchmark()) {
    const context = destination === 'platform-preset' ? undefined : benchmarkCoreContext()
    const id = context
      ? 'bd_'+createHash('sha256').update(JSON.stringify([context.actor.workspace,context.actor.principal,context.operationKey,adapterKey,contentHash])).digest('hex').slice(0,32)
      : presetDatasetId(name)
    const caseId=(ordinal:number)=>'bdc_'+createHash('sha256').update(id+':'+ordinal).digest('hex').slice(0,32)
    const payload = {
      dataset_id:id,adapter_key:adapterKey,content_hash:contentHash,source:input.source||{},
      ...(input.createOnly ? { create_only: true } : {}),
      ...(input.shareWorkspace ? { share_workspace: true } : {}),
      public_dataset:{id:'public_'+id,name,description:input.description||'',datasetKind:'benchmark',tags:datasetTags,fields:JSON.parse(fieldsJson),cases:publicCases.map((row,index)=>({...row,id:caseId(index)}))},
      cases:rows.map((row,index)=>({id:caseId(index),externalCaseId:row.externalCaseId,ordinal:index,rawCase:JSON.parse(row.rawCaseJson),publicPayload:JSON.parse(row.publicPayloadJson),privatePayload:JSON.parse(row.privatePayloadJson)})),
    }
    if (destination === 'platform-preset') return registerHarborPreset(payload)
    const result=await benchmarkCoreRpc<{id:string;contentHash:string;caseCount:number}>('dataset_import',{...payload, operation_request:original})
    return {id:result.id,contentHash:result.contentHash,caseCount:result.caseCount,reused:result.id!==id}
  }

  const sameContent = await prisma.benchmarkDataset.findFirst({
    where: { user, adapterKey: adapterKey, contentHash },
  })
  if (sameContent) {
    if (sameContent.status !== 'ready') {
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
  if (existing?.contentHash === contentHash && existing.adapterKey === adapterKey) {
    return { id: existing.id, contentHash, caseCount: existing.caseCount, reused: true }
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
      const previous = await tx.agentEvalDataset.findUnique({ where: { id: existing.agentEvalDatasetId } })
      if (previous) await recordPublishedDatasetVersion(tx, previous, 'benchmark-import')
      await tx.benchmarkDatasetCase.deleteMany({ where: { datasetId: existing.id } })
      const publishedDataset = await tx.agentEvalDataset.update({
        where: { id: existing.agentEvalDatasetId },
        data: {
          description: input.description || '',
          casesJson: publicCasesJson,
          fieldsJson,
          tagsJson: JSON.stringify(datasetTags),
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
          adapterKey: adapterKey,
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
        tagsJson: JSON.stringify(datasetTags),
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
        adapterKey: adapterKey,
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
