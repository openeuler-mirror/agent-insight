// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
const { spawnSync } = require('node:child_process')
const fs = require('node:fs/promises')
const { existsSync } = require('node:fs')
const path = require('node:path')
const { command } = require('../xgovernor/dependency-manager.cjs')
const { loadProjectConfig, packageEnvironment } = require('../project-config.cjs')

const VERSION = '0.27.0'
const installedBootstrap = path.resolve(__dirname, '../../lib/fi-python-runtime.cjs')
const { resolveBootstrapPython } = require(existsSync(installedBootstrap)
  ? installedBootstrap : path.resolve(__dirname, '../../../../scripts/lib/fi-python-runtime.cjs'))

function runtimeBootstrap() {
  if (!process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME || !['darwin', 'linux'].includes(process.platform)) return null
  const uv = spawnSync('uv', ['--version'], { stdio: 'ignore', timeout: 3000 }).status === 0
  if (uv) return { uv }
  const python = resolveBootstrapPython({
    minimumMinor: 12,
    runner: (file, args, options) => spawnSync(file, args, { ...options, timeout: 3000 }),
  })
  return python ? { python: python.executable } : null
}

async function installBenchmarkRuntime(signal) {
  const root = process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME
  const bootstrap = runtimeBootstrap()
  if (!bootstrap) throw Object.assign(new Error('请在执行机安装 Python 3.12 或以上版本，或安装 uv，再次点击“下一步”。'), { code: 'ENVIRONMENT_BENCHMARK_BOOTSTRAP_UNAVAILABLE' })
  const destination = path.join(root, 'bin', 'harbor')
  const readVersion = file => command(file, ['--version'], {
    signal, timeoutMs: 15_000, env: { ...process.env, LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
  })
  const valid = file => readVersion(file).then(version => version === VERSION, () => false)
  if (await valid(destination)) return
  let staging
  let pending
  try {
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
    staging = await fs.mkdtemp(path.join(root, `runtime-${VERSION}-`))
    const python = path.join(staging, 'bin', 'python')
    const env = { ...process.env, ...packageEnvironment(loadProjectConfig('executor').mirrors.common) }
    const options = { signal, env, timeoutMs: 10 * 60 * 1000 }
    const requirement = `harbor==${VERSION}`
    if (bootstrap.uv) {
      await command('uv', ['venv', '--python', '3.12', staging], options)
      await command('uv', ['pip', 'install', '--python', python, requirement], options)
    } else {
      await command(bootstrap.python, ['-m', 'venv', staging], options)
      await command(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', requirement], options)
    }
    const installed = path.join(staging, 'bin', 'harbor')
    if (await readVersion(installed) !== VERSION) throw new Error('执行组件安装后的版本检查失败')
    signal?.throwIfAborted()
    try {
      await fs.symlink(installed, destination)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (await valid(destination)) return
      pending = path.join(root, `${path.basename(staging)}.link`)
      await fs.symlink(installed, pending)
      await fs.rename(pending, destination)
    }
    staging = undefined
  } catch (error) {
    signal?.throwIfAborted()
    await fs.appendFile(path.join(root, 'setup.log'), `${new Date().toISOString()} ${error.message}\n`, { mode: 0o600 }).catch(() => {})
    throw Object.assign(new Error('Benchmark 执行组件安装失败。请检查执行机网络、软件源、磁盘空间和目录权限，再次点击“下一步”。'), { code: 'ENVIRONMENT_BENCHMARK_INSTALL_FAILED' })
  } finally {
    if (pending) await fs.rm(pending, { force: true }).catch(() => {})
    if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

module.exports = { runtimeBootstrap, installBenchmarkRuntime }
