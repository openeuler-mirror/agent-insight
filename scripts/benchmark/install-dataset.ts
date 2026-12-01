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

import { configuredCoreBackgroundActorForUser } from '../../src/lib/storage-core/compat'
import { withCoreConfiguredExperiments } from '../../src/lib/storage-core/experiments'
import { SYSTEM_BENCHMARK_DATASET_OWNER } from '../../src/lib/benchmark/dataset-ownership'
import { loadAgentInsightEnv } from '../../src/lib/env'

type CliOptions = {
  sourcePath: string
  name?: string
  description?: string
}

function valueAfter(args: string[], name: string): string {
  const index = args.indexOf(name)
  return index >= 0 ? String(args[index + 1] || '').trim() : ''
}

export function parseInstallDatasetArgs(args: string[]): CliOptions {
  const benchmarkKey = valueAfter(args, '--benchmark')
  const sourcePath = valueAfter(args, '--source')
  if ((benchmarkKey && benchmarkKey !== 'harbor') || !sourcePath || args.some(arg => arg.startsWith('--') && !['--benchmark', '--source', '--name', '--description'].includes(arg))) {
    throw new Error('用法：npx tsx scripts/benchmark/install-dataset.ts --source <Harbor 任务目录> [--name <name>]')
  }
  return {
    sourcePath,
    name: valueAfter(args, '--name') || undefined,
    description: valueAfter(args, '--description') || undefined,
  }
}

async function main(): Promise<void> {
  loadAgentInsightEnv()
  const options = parseInstallDatasetArgs(process.argv.slice(2))
  const { installBenchmarkDataset } = await import('../../src/lib/benchmark/dataset-admin-service')
  const actor = await configuredCoreBackgroundActorForUser(SYSTEM_BENCHMARK_DATASET_OWNER)
  const result = await withCoreConfiguredExperiments(actor, () => installBenchmarkDataset(options))
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
