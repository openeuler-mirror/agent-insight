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

import fs from 'node:fs/promises'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { loadProjectConfig } from '../../packages/project-config/index.cjs'
import { loadAgentInsightEnv, resolveAgentInsightDataPath } from '../../src/lib/env'
import { SYSTEM_BENCHMARK_DATASET_OWNER } from '../../src/lib/benchmark/dataset-ownership'
import { benchmarkCoreRpc, usesCoreBenchmark } from '../../src/lib/benchmark/core-store'
import { configuredCoreBackgroundActorForUser } from '../../src/lib/storage-core/compat'
import { withCoreConfiguredExperiments } from '../../src/lib/storage-core/experiments'
import { runtimePackageRoot } from '../../src/lib/runtime/package-root'

function optionalString(entry: Record<string, unknown>, key: string): string | undefined {
  const value = entry[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${key} 必须是非空字符串`)
  return value.trim()
}

function configuredPath(value: string, directory: string): string {
  if (value === '~') return os.homedir()
  if (value.startsWith('~/')) return path.resolve(os.homedir(), value.slice(2))
  return path.resolve(directory, value)
}

async function main() {
  loadAgentInsightEnv()
  const root = runtimePackageRoot()
  const configDir = path.resolve(root, process.env.AGENT_INSIGHT_CONFIG_DIR || 'config/benchmark')
  const { benchmarks: { datasets } } = loadProjectConfig('platform', { root, configDir })
  if (datasets.length === 0) return

  const [{ installBenchmarkDataset }, { prisma }] = await Promise.all([
    import('../../src/lib/benchmark/dataset-admin-service'),
    import('../../src/lib/storage/prisma'),
  ])

  const importDatasets = async () => {
    for (const [index, value] of datasets.entries()) {
      let label = `benchmarks.datasets[${index}]`
      let exportDir: string | undefined
      try {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('需要题集配置对象')
        const entry = value as Record<string, unknown>
        if (entry.autoImport === undefined || entry.autoImport === false) continue
        if (entry.autoImport !== true) throw new Error('autoImport 必须为 true 或 false')

        const source = optionalString(entry, 'source')
        const hub = optionalString(entry, 'hub')
        if (Boolean(source) === Boolean(hub)) throw new Error('开启自动导入时请选择 hub 或 source 其中一个来源')
        const hubPackage = hub?.match(/^[a-zA-Z0-9][\w.-]*\/([a-zA-Z0-9][\w.-]*)(?:@[a-zA-Z0-9][\w.:-]*)?$/)
        if (hub && !hubPackage) throw new Error('hub 应使用 Harbor Hub 的 org/dataset 或 org/dataset@ref')
        const name = optionalString(entry, 'name') ?? (hubPackage?.[1] ?? path.basename(configuredPath(source!, configDir)))
        if (!name) throw new Error('无法从 source 推导数据集名称，请配置 name')
        label = name

        const existing = usesCoreBenchmark()
          ? (await benchmarkCoreRpc<Array<{ name: string; adapterKey: string; status: string; sourceJson: string }>>('dataset_list'))
            .find(dataset => dataset.name === name)
          : await prisma.benchmarkDataset.findUnique({
              where: { user_name: { user: SYSTEM_BENCHMARK_DATASET_OWNER, name } },
              select: { adapterKey: true, status: true, sourceJson: true },
            })
        if (existing) {
          if (existing.adapterKey === 'harbor' && existing.status === 'archived') {
            console.log(`[Harbor 自动导入] ${name} 已归档，跳过。`)
            continue
          }
          if (existing.adapterKey !== 'harbor' || existing.status !== 'ready') {
            throw new Error('同名数据集当前不可用，请为 Harbor 题集指定新名称')
          }
          const { datasetVersion, hub: importedHub } = JSON.parse(existing.sourceJson)
          if (hub !== importedHub) throw new Error('同名题集的来源与配置不一致，请为新来源指定新名称')
          if (typeof datasetVersion !== 'string' || !/^[a-f0-9]{64}$/.test(datasetVersion)) {
            throw new Error('已登记的 Harbor 快照版本无效')
          }
          const snapshot = resolveAgentInsightDataPath('harbor', 'datasets', datasetVersion)
          if (!(await fs.stat(snapshot).catch(() => null))?.isDirectory()) {
            throw new Error(`缺少快照目录 ${snapshot}，请恢复原快照或使用新名称导入`)
          }
          console.log(`[Harbor 自动导入] ${name} 已就绪（${datasetVersion}），跳过。`)
          continue
        }

        let sourcePath: string
        if (hub && hubPackage) {
          exportDir = await fs.mkdtemp(path.join(os.tmpdir(), 'insight-harbor-hub-'))
          console.log(`[Harbor 自动导入] 从 Hub 下载 ${hub}…`)
          const download = spawn('harbor', ['datasets', 'download', hub, '--export', '--output-dir', exportDir], { stdio: 'inherit' })
          await new Promise<void>((resolve, reject) => {
            download.once('error', reject)
            download.once('close', code => code === 0 ? resolve() : reject(new Error(`Harbor Hub 下载失败（退出码 ${code}）`)))
          })
          sourcePath = path.join(exportDir, hubPackage[1])
        } else {
          sourcePath = configuredPath(source!, configDir)
        }
        const result = await installBenchmarkDataset({
          sourcePath, hub, name, createOnly: true,
        })
        console.log(`[Harbor 自动导入] ${name} ${result.reused ? '复用' : '已导入'} ${result.caseCount} 道题，版本 ${result.datasetVersion}。`)
      } catch (error) {
        console.error(`[Harbor 自动导入] ${label} 失败：${error instanceof Error ? error.message : String(error)}`)
        process.exitCode = 1
      } finally {
        if (exportDir) await fs.rm(exportDir, { recursive: true, force: true })
      }
    }
  }
  if (usesCoreBenchmark()) {
    const actor = await configuredCoreBackgroundActorForUser(SYSTEM_BENCHMARK_DATASET_OWNER)
    await withCoreConfiguredExperiments(actor, importDatasets)
  } else {
    try { await importDatasets() } finally { await prisma.$disconnect() }
  }
}

void main().catch(error => {
  console.error(`[Harbor 自动导入] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
