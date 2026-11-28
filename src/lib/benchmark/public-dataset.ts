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

import type { BenchmarkDataset } from '@prisma/client'
import { prisma } from '@/lib/storage/prisma'
import type { BenchmarkPresentation } from '../../../packages/benchmark-protocol/src/contracts'

import {
  benchmarkDatasetOwners,
  SYSTEM_BENCHMARK_DATASET_OWNER,
} from './dataset-ownership'

export type PublicBenchmarkDatasetMeta = {
  readOnly: true
  shared: boolean
  benchmark: {
    adapterKey: string
    evaluatorKey: string
    displayName: string
    status: string
    profileKey?: string
    presentation?: BenchmarkPresentation
  }
}

export async function publicBenchmarkDatasetMeta(
  user: string,
  datasetIds: string[],
): Promise<Map<string, PublicBenchmarkDatasetMeta>> {
  if (!datasetIds.length) return new Map()
  const rows = await prisma.benchmarkDataset.findMany({
    where: { user: { in: benchmarkDatasetOwners(user) }, agentEvalDatasetId: { in: datasetIds } },
    select: { agentEvalDatasetId: true, user: true, adapterKey: true, status: true, name: true },
  })
  return new Map(rows.map((row: Pick<BenchmarkDataset, 'agentEvalDatasetId' | 'user' | 'adapterKey' | 'status' | 'name'>) => [row.agentEvalDatasetId, {
    readOnly: true as const, shared: row.user === SYSTEM_BENCHMARK_DATASET_OWNER,
    benchmark: {
      adapterKey: row.adapterKey, displayName: row.name,
      evaluatorKey: row.adapterKey === 'harbor' ? 'harbor' : '',
      status: row.adapterKey === 'harbor' ? row.status : 'adapter_missing',
    },
  }]))
}

export async function isReadOnlyBenchmarkDataset(user: string, datasetId: string): Promise<boolean> {
  return Boolean(await prisma.benchmarkDataset.findFirst({
    where: { user: { in: benchmarkDatasetOwners(user) }, agentEvalDatasetId: datasetId },
    select: { id: true },
  }))
}

export async function decoratePublicBenchmarkDatasets<T extends { id: string }>(
  user: string,
  datasets: T[],
): Promise<Array<T & Partial<PublicBenchmarkDatasetMeta>>> {
  const meta = await publicBenchmarkDatasetMeta(user, datasets.map((item) => item.id))
  return datasets.map((dataset) => ({ ...dataset, ...(meta.get(dataset.id) || {}) }))
}
