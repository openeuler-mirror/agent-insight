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

import fs from 'node:fs'
import { execFile } from 'child_process'
import { promisify } from 'node:util'
import { resolveAgentInsightDataPath } from '../env'
import { runtimePackageRoot } from '../runtime/package-root'
import os from 'node:os'
import path from 'node:path'

import { BenchmarkProtocolError } from '../../../packages/benchmark-protocol/src/errors'
import { canonicalJson } from '../../../packages/benchmark-protocol/src/contracts'
import { prisma } from '@/lib/storage/prisma'
import { recordPublishedDatasetVersion } from '@/server/agent_datasets_storage'
import type { Prisma } from '@prisma/client'

import type { MetricDefinitions } from './metric-presentation'
import { SYSTEM_BENCHMARK_DATASET_OWNER } from './dataset-ownership'
import { verifiedDatasetKey } from './verified-dataset'
import { benchmarkCoreContext, usesCoreBenchmark } from './core-store'
import { buildBenchmarkDatasetFields, importBenchmarkDataset } from './dataset-service'

function resolveSourcePath(sourcePath: string): string {
  const trimmed = sourcePath.trim()
  if (!trimmed) throw new BenchmarkProtocolError('DATASET_SOURCE_REQUIRED', '--source 不能为空', 400)
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/')) return path.resolve(os.homedir(), trimmed.slice(2))
  return path.resolve(trimmed)
}

export async function installBenchmarkDataset(input: {
  sourcePath: string
  hub?: string
  platformPreset?: boolean
  createOnly?: boolean
  name?: string
  description?: string
}): Promise<{
  id: string
  datasetVersion: string
  contentHash: string
  caseCount: number
  reused: boolean
  sourceSha256: string
}> {
  const sourcePath = resolveSourcePath(input.sourcePath)
  let stat: fs.Stats
  try {
    stat = await fs.promises.lstat(sourcePath)
  } catch {
    throw new BenchmarkProtocolError('DATASET_SOURCE_NOT_FOUND', `数据集来源不存在：${sourcePath}`, 404)
  }

  if (!stat.isDirectory()) throw new BenchmarkProtocolError('HARBOR_SOURCE_INVALID', '请提供本地 Harbor 任务目录', 400)
  const { stdout } = await promisify(execFile)('python3', [
    path.join(runtimePackageRoot(), 'services/harbor/benchmark.py'),
    '--store', resolveAgentInsightDataPath('harbor'), 'import', sourcePath,
  ], { maxBuffer: 64 * 1024 * 1024 })
  const { datasetVersion, sourceSha256: digest, cases } = JSON.parse(stdout) as {
    datasetVersion: string; sourceSha256: string; cases: Array<{ taskId: string; input: string; benchmarkKey?: string; metricDefinitions?: MetricDefinitions }>
  }
  const sourceSha256 = `sha256:${digest}`
  const benchmarkKey = verifiedDatasetKey(cases, input.hub)
  const imported = await importBenchmarkDataset({
    user: !input.platformPreset && usesCoreBenchmark() ? benchmarkCoreContext().actor.username : SYSTEM_BENCHMARK_DATASET_OWNER,
    name: input.name || path.basename(sourcePath), description: input.description,
    cases: cases.map(row => ({ ...row, datasetVersion })),
    source: {
      ...(input.hub ? { kind: 'harbor-hub', hub: input.hub } : { kind: 'harbor-directory' }),
      datasetVersion, sha256: sourceSha256, ...(benchmarkKey ? { benchmarkKey } : {}),
    },
    createOnly: input.createOnly,
    shareWorkspace: !input.platformPreset && usesCoreBenchmark() && benchmarkCoreContext().actor.username === SYSTEM_BENCHMARK_DATASET_OWNER,
  }, input.platformPreset ? 'platform-preset' : undefined)
  return { ...imported, datasetVersion, sourceSha256 }
}

export async function removeSystemBenchmarkDataset(datasetId: string): Promise<{
  id: string
  action: 'deleted' | 'archived'
}> {
  const id = datasetId.trim()
  if (!id) throw new BenchmarkProtocolError('DATASET_ID_REQUIRED', '--dataset 不能为空', 400)
  const dataset = await prisma.benchmarkDataset.findFirst({
    where: {
      user: SYSTEM_BENCHMARK_DATASET_OWNER,
      OR: [{ id }, { agentEvalDatasetId: id }],
    },
    include: { _count: { select: { bindings: true } } },
  })
  if (!dataset) {
    throw new BenchmarkProtocolError('BENCHMARK_DATASET_NOT_FOUND', '平台 Benchmark 数据集不存在', 404)
  }
  if (dataset._count.bindings > 0) {
    await prisma.benchmarkDataset.update({ where: { id: dataset.id }, data: { status: 'archived' } })
    return { id: dataset.id, action: 'archived' }
  }
  await prisma.agentEvalDataset.delete({ where: { id: dataset.agentEvalDatasetId } })
  return { id: dataset.id, action: 'deleted' }
}

export async function refreshSystemBenchmarkDatasetPresentation(datasetId: string): Promise<{
  id: string
  agentEvalDatasetId: string
  adapterKey: string
}> {
  const id = datasetId.trim()
  if (!id) throw new BenchmarkProtocolError('DATASET_ID_REQUIRED', '--dataset 不能为空', 400)
  const dataset = await prisma.benchmarkDataset.findFirst({
    where: {
      user: SYSTEM_BENCHMARK_DATASET_OWNER,
      OR: [{ id }, { agentEvalDatasetId: id }],
    },
    select: { id: true, agentEvalDatasetId: true, adapterKey: true },
  })
  if (!dataset) {
    throw new BenchmarkProtocolError('BENCHMARK_DATASET_NOT_FOUND', '平台 Benchmark 数据集不存在', 404)
  }
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const previous = await tx.agentEvalDataset.findUnique({ where: { id: dataset.agentEvalDatasetId } })
    if (previous) await recordPublishedDatasetVersion(tx, previous, 'benchmark-fields')
    const publishedDataset = await tx.agentEvalDataset.update({
      where: { id: dataset.agentEvalDatasetId },
      data: { fieldsJson: canonicalJson(buildBenchmarkDatasetFields()) },
    })
    await recordPublishedDatasetVersion(tx, publishedDataset, 'benchmark-fields')
  })
  return dataset
}
