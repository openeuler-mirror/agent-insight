// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0

const { spawnSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const path = require('node:path')
const { getAgentInsightHome } = require('../agent-insight-home.cjs')

async function platformHarborCli() {
  const root = path.join(getAgentInsightHome(), 'harbor-runtime')
  if (!existsSync(path.join(root, 'bin', 'harbor'))) return 'harbor'
  const { benchmarkRuntime } = require('../../services/executor/src/environment/benchmark-runtime.cjs')
  const managed = await benchmarkRuntime(undefined, root)
  return managed?.cli ?? 'harbor'
}

async function ensurePlatformHarborCli() {
  const cli = await platformHarborCli()
  if (cli !== 'harbor') {
    console.log('Harbor CLI 已就绪，复用平台运行时。')
    return cli
  }
  const external = spawnSync('harbor', ['datasets', 'download', '--help'], {
    encoding: 'utf8',
    timeout: 5_000,
    env: { ...process.env, LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
  })
  if (external.status === 0 && external.stdout?.includes('--export')) {
    console.log('Harbor CLI 已就绪，复用平台 PATH 上的版本。')
    return 'harbor'
  }
  console.log('正在为平台安装 Harbor CLI，用于从 Harbor Hub 导入题集…')
  const { installBenchmarkRuntime } = require('../../services/executor/src/environment/benchmark-runtime.cjs')
  const root = path.join(getAgentInsightHome(), 'harbor-runtime')
  const signal = AbortSignal.timeout(180_000)
  try {
    const runtime = await installBenchmarkRuntime(signal, root)
    console.log('Harbor CLI 安装完成。')
    return runtime.cli
  } catch (error) {
    if (error.code === 'ENVIRONMENT_BENCHMARK_BOOTSTRAP_UNAVAILABLE') {
      throw new Error('Harbor CLI 安装需要 uv 或 Python 3.12+。', { cause: error })
    }
    if (signal.aborted) {
      throw new Error('Harbor CLI 安装超时。请检查平台网络和软件源。', { cause: error })
    }
    throw new Error(`Harbor CLI 安装失败。请检查平台网络、软件源和目录权限，查看 ${path.join(root, 'setup.log')}。`, { cause: error })
  }
}

async function preparePlatformHarbor() {
  const { loadProjectConfig } = require('../../packages/project-config/index.cjs')
  const { benchmarks: { datasets } } = loadProjectConfig('platform')
  if (datasets.some(entry => entry?.autoImport === true && typeof entry.hub === 'string' && entry.hub.trim())) {
    await ensurePlatformHarborCli()
  }
}

if (require.main === module) {
  preparePlatformHarbor().catch(error => {
    console.error(`Harbor CLI 准备失败：${error.message}`)
    process.exitCode = 1
  })
}

module.exports = { ensurePlatformHarborCli }
