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

async function preparePlatformHarbor() {
  const { loadProjectConfig } = require('../../packages/project-config/index.cjs')
  const { benchmarks: { datasets } } = loadProjectConfig('platform')
  if (!datasets.some(entry => entry?.autoImport === true && typeof entry.hub === 'string' && entry.hub.trim())) return

  if (await platformHarborCli() !== 'harbor') {
    console.log('Harbor CLI 已就绪，复用平台运行时。')
    return
  }
  const external = spawnSync('harbor', ['datasets', 'download', '--help'], {
    encoding: 'utf8',
    timeout: 5_000,
    env: { ...process.env, LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
  })
  if (external.status === 0 && external.stdout?.includes('--export')) {
    console.log('Harbor CLI 已就绪，复用平台 PATH 上的版本。')
    return
  }
  console.log('正在为平台安装 Harbor CLI，用于从 Harbor Hub 导入题集…')
  const { installBenchmarkRuntime } = require('../../services/executor/src/environment/benchmark-runtime.cjs')
  await installBenchmarkRuntime(AbortSignal.timeout(180_000), path.join(getAgentInsightHome(), 'harbor-runtime'))
  console.log('Harbor CLI 安装完成。')
}

if (require.main === module) {
  preparePlatformHarbor().catch(error => {
    if (error.code === 'ENVIRONMENT_BENCHMARK_BOOTSTRAP_UNAVAILABLE') {
      console.error('Harbor CLI 安装需要 uv 或 Python 3.12+。')
    } else if (error.code === 'ENVIRONMENT_BENCHMARK_INSTALL_FAILED') {
      console.error(`Harbor CLI 安装失败。请查看 ${path.join(getAgentInsightHome(), 'harbor-runtime', 'setup.log')}。`)
    } else {
      console.error(`Harbor CLI 准备失败：${error.message}`)
    }
    process.exitCode = 1
  })
}

module.exports = { platformHarborCli }
