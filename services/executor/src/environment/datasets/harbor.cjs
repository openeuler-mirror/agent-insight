// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
const { execFile } = require('node:child_process')
const { existsSync } = require('node:fs')
const path = require('node:path')
const { promisify } = require('node:util')
const { benchmarkRuntime, runtimeBootstrap, installBenchmarkRuntime } = require('../benchmark-runtime.cjs')
const { harborAgentForTarget, isHostOpenCodeAgent, supportsHarborReliability } = require('../protocol.cjs')
const run = promisify(execFile)
const adapterDirs = ['../../harbor', '../../../../harbor'].map(dir => path.resolve(__dirname, dir))
const customAgents = new Map([
  ['opencode-v2', ['opencode_v2', 'OpenCodeV2']],
  ['opencode-host', ['opencode_v2', 'OpenCodeMounted']],
  ['jiuwenswarm', ['jiuwen_agent', 'JiuwenSwarm']],
  ['jiuwenswarm-enterprise', ['jiuwen_enterprise_agent', 'JiuwenEnterprise']],
  ['xiaoo', ['xiaoo_agent', 'XiaoO']],
])

function unavailable(message) {
  return { issues: [{ code: 'HARBOR_ENVIRONMENT_UNAVAILABLE', message }], prepare: [] }
}

async function checkEnvironment(context, services) {
  const legacy = context.platform === 'harbor'
  const agent = legacy ? context.agent : harborAgentForTarget(context.platform, context.agent)
  if (!agent) return unavailable('所选 Agent 尚未接入 Benchmark 执行环境。请选择其他 Agent。')

  const wanted = context.experiment?.reliability?.catalogVersion
  if (wanted && !supportsHarborReliability(agent)) return unavailable('可靠性评测支持本机 OpenCode 和 xiaoO。')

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

  const runtime = await benchmarkRuntime(services.signal)
  if (!runtime) {
    if (runtimeBootstrap()) {
      return { issues: [], prepare: ['benchmark-runtime'], durationHint: 'first_install_minutes' }
    }
    return unavailable('Benchmark 执行环境需要安装或修复，执行机需提供 uv 或 Python 3.12 及以上版本。')
  }

  const probeEnv = { ...process.env, LITELLM_LOCAL_MODEL_COST_MAP: 'True' }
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
    if (wanted) {
      if (agent === 'xiaoo') {
        const hasBridge = existsSync(path.join(adapterDir, 'reliability', 'xiaoo', 'plugin.json'))
        const hasAdapter = hasBridge && await run(runtime.cli, ['agent', 'schema', 'reliability.agents:ReliableXiaoOMounted', '--json'], { timeout: 5000, env })
          .then(() => true, () => false)
        if (!hasAdapter) return unavailable('客户端缺少 xiaoO 的可靠性评测组件，请升级客户端。')
      }
      if (!existsSync(path.join(adapterDir, 'reliability', '__init__.py'))) return unavailable('客户端缺少可靠性扰动组件，请升级客户端。')
      const version = await run(runtime.python, [path.join(adapterDir, 'benchmark.py'), 'reliability-catalog'], { timeout: 10_000, env })
        .then(({ stdout }) => JSON.parse(stdout.trim().split('\n').at(-1)).version, () => '')
      if (version !== wanted) return unavailable('客户端的可靠性扰动组件与平台版本不一致，请升级客户端。')
    }
    if (agent === 'jiuwenswarm-enterprise') {
      const script = 'import sys; from enterprise_rail.bridge import RELAY_VERSION, post; from enterprise_rail.client_config import configuration; c=configuration(); assert (not sys.argv[1] or c["agentId"] == sys.argv[1]) and post(c["url"], c["clientToken"], "ready", {}, 3).get("version") == RELAY_VERSION'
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

module.exports = { checkEnvironment, prepareEnvironment }
