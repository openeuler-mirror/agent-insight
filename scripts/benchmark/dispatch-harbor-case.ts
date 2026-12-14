// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process'
import path from 'node:path'

import { loadAgentInsightEnv, resolveAgentInsightDataPath } from '../../src/lib/env'
import { SYSTEM_BENCHMARK_DATASET_OWNER } from '../../src/lib/benchmark/dataset-ownership'
import { datasetMirrorArgs } from '../../src/lib/benchmark/verified-dataset'
import { runtimePackageRoot } from '../../src/lib/runtime/package-root'

async function main() {
  const [datasetId, taskId, agent, model, outbox] = process.argv.slice(2)
  if (!datasetId || !taskId || !agent || !model || !outbox) {
    throw new Error('用法：dispatch-harbor-case.ts <数据集 ID> <Task 标识> <Harbor Agent> <模型> <派发目录>')
  }
  loadAgentInsightEnv()
  const { prisma } = await import('../../src/lib/storage/prisma')
  try {
    const record = await prisma.benchmarkDatasetCase.findFirst({
      where: {
        datasetId,
        externalCaseId: taskId,
        dataset: { user: SYSTEM_BENCHMARK_DATASET_OWNER, adapterKey: 'harbor', status: 'ready' },
      },
      select: { publicPayloadJson: true, dataset: { select: { id: true, caseCount: true, sourceJson: true } } },
    })
    if (!record) throw new Error('未找到指定 Harbor 数据集中的 Task')
    const reference = JSON.parse(record.publicPayloadJson)
    const source = JSON.parse(record.dataset.sourceJson)
    if (reference.taskId !== taskId || reference.datasetVersion !== source.datasetVersion) {
      throw new Error('Case 与数据集引用的任务版本不一致')
    }
    execFileSync('python3', [
      path.join(runtimePackageRoot(), 'services/harbor/benchmark.py'),
      '--store', resolveAgentInsightDataPath('harbor'), 'dispatch',
      '--dataset-version', reference.datasetVersion, ...await datasetMirrorArgs(record.dataset), '--task', taskId, '--agent', agent,
      '--model', model, '--outbox', path.resolve(outbox),
    ], { stdio: 'inherit' })
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
