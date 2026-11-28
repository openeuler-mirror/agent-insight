// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
const { execFile } = require('node:child_process')
const { existsSync, realpathSync } = require('node:fs')
const path = require('node:path')
const { promisify } = require('node:util')
const { runtimeBootstrap, installBenchmarkRuntime } = require('../benchmark-runtime.cjs')
const { harborAgentForTarget } = require('../protocol.cjs')
const { isHostOpenCodeAgent } = require('../opencode-tools.cjs')
const run = promisify(execFile)
const adapterDirs = ['../../harbor', '../../../../harbor'].map(dir => path.resolve(__dirname, dir))
const customAgents = new Map([
  ['opencode-v2', ['opencode_v2', 'OpenCodeV2']],
  ['opencode-host', ['opencode_v2', 'OpenCodeMounted']],
  ['jiuwenswarm', ['jiuwen_agent', 'JiuwenSwarm']],
  ['jiuwenswarm-enterprise', ['jiuwen_enterprise_agent', 'JiuwenEnterprise']],
  ['xiaoo', ['xiaoo_agent', 'XiaoO']],
])

function benchmarkRuntime() {
  const root = process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME
  if (root) {
    try {
      const cli = realpathSync(path.join(root, 'bin', 'harbor'))
      const bin = path.dirname(cli)
      const python = path.join(bin, 'python')
      if (existsSync(python)) return { cli, python, path: [bin, process.env.PATH].filter(Boolean).join(path.delimiter) }
    } catch {}
  }
  return { cli: 'harbor', python: 'python3', path: process.env.PATH }
}

function unavailable(message) {
  return { issues: [{ code: 'HARBOR_ENVIRONMENT_UNAVAILABLE', message }], prepare: [] }
}

async function checkEnvironment(context, services) {
  const legacy = context.platform === 'harbor'
  const agent = legacy ? context.agent : harborAgentForTarget(context.platform, context.agent)
  if (!agent) return unavailable('所选 Agent 尚未接入 Benchmark 执行环境。请选择其他 Agent。')

  const local = isHostOpenCodeAgent(agent)
  if (local) {
    const version = ['darwin', 'linux'].includes(process.platform)
      && await run('opencode', ['--version'], { timeout: 5000 })
        .then(({ stdout }) => stdout.trim().replace(/^(?:opencode\s+)?v?/, ''), () => '')
    if (!version || !version.startsWith('2.')) return unavailable('该客户端需要可运行的 OpenCode v2 才能执行 Benchmark。')
    if (!legacy) {
      const issues = await services.checkHarborOpenCode(agent, context.model, version)
      if (issues.length) return { issues, prepare: [] }
    }
  } else if (!legacy && customAgents.has(agent)) {
    const issues = await services.checkAgent(context.platform === 'openjiuwen' ? { ...context, platform: 'jiuwenswarm' } : context)
    if (issues.length) return { issues, prepare: [] }
  }
  const dockerReady = await run('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 5000 })
    .then(() => true, () => false)
  if (!dockerReady) return unavailable('无法连接执行机的 Docker。请启动 Docker 并确认客户端账号有访问权限。')

  const runtime = benchmarkRuntime()
  const probeEnv = { ...process.env, LITELLM_LOCAL_MODEL_COST_MAP: 'True' }
  try {
    await run(runtime.cli, ['--version'], { timeout: 5000, env: probeEnv })
    await run(runtime.python, ['-c', 'import tomllib; from hashlib import file_digest'], { timeout: 5000 })
  } catch (error) {
    if (runtime.cli === 'harbor' && error.code === 'ENOENT' && error.path === runtime.cli && runtimeBootstrap()) {
      return { issues: [], prepare: ['benchmark-runtime'], durationHint: 'first_install_minutes' }
    }
    return unavailable('Benchmark 执行组件不可用。请检查 Harbor、Python 3.12 或以上版本，或安装 uv。')
  }

  const custom = customAgents.get(local ? 'opencode-host' : agent)
  if (custom) {
    const [module, className] = custom
    const adapterDir = adapterDirs.find(dir => existsSync(path.join(dir, module + '.py')))
    if (!adapterDir) return unavailable('客户端缺少所选 Agent 的 Benchmark 执行适配，请更新客户端。')
    const env = { ...probeEnv, PYTHONPATH: [adapterDir, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) }
    try {
      await run(runtime.cli, ['agent', 'schema', module + ':' + className, '--json'], { timeout: 5000, env })
    } catch {
      return unavailable('所选 Agent 的 Benchmark 执行适配无法加载，请检查客户端组件版本。')
    }
    if (agent === 'jiuwenswarm-enterprise') {
      const script = 'import sys; from enterprise_rail.bridge import post; from enterprise_rail.client_config import configuration; c=configuration(); assert (not sys.argv[1] or c["agentId"] == sys.argv[1]) and post(c["url"], c["clientToken"], "ready", {}, 3).get("version") == 1'
      try {
        await run(runtime.python, ['-c', script, legacy ? '' : context.agent], { timeout: 4500, env })
      } catch {
        return unavailable('所选企业 Agent 未绑定到 Benchmark 工具桥，或工具桥不可用。')
      }
    }
  } else if (!['claude-code', 'opencode', 'codex'].includes(agent)) {
    return unavailable('所选 Agent 尚未接入 Benchmark 执行环境。')
  } else {
    const supported = await run(runtime.cli, ['agent', 'schema', agent, '--json'], { timeout: 5000, env: probeEnv })
      .then(() => true, () => false)
    if (!supported) return unavailable('当前 Benchmark 运行时缺少所选 Agent 的执行适配。')
  }
  return { issues: [], prepare: [] }
}

async function prepareEnvironment(_context, { signal }, _report, prepare) {
  if (prepare.includes('benchmark-runtime')) await installBenchmarkRuntime(signal)
}

module.exports = { benchmarkRuntime, checkEnvironment, prepareEnvironment }
