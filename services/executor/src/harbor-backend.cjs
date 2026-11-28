// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
const path = require('node:path')
const fs = require('node:fs/promises')
const { createHash } = require('node:crypto')
const { existsSync } = require('node:fs')
const { HarborTraceDelivery } = require('./harbor-traces.cjs')
const { benchmarkRuntime } = require('./environment/datasets/harbor.cjs')
const { isHostOpenCodeAgent } = require('./environment/protocol.cjs')

class HarborExecutionBackend {
  constructor(baseDir, runProcess, options) {
    this.root = path.join(baseDir, 'workspaces', 'harbor')
    this.harnessCache = path.join(baseDir, 'harness-cache')
    this.runProcess = runProcess
    this.resolveHostModel = options?.resolveHostModel
    this.openCodeConnections = new WeakMap()
    this.openCodeDiscovery = Promise.resolve()
    this.script = [path.join(__dirname, 'harbor', 'benchmark.py'), path.join(__dirname, '../../harbor/benchmark.py')].find(existsSync)
    if (options?.getApiKey && this.script) {
      this.traces = new HarborTraceDelivery({
        ...options, baseDir, runProcess, script: path.join(path.dirname(this.script), 'atif_trace.py'),
      })
      this.traces.kick()
    }
  }

  async prepare(task, context) {
    const work = path.join(this.root, context.runId)
    await fs.mkdir(this.root, { recursive: true })
    await fs.mkdir(work, { mode: 0o700 })
    const handle = { backendKey: 'harbor', runId: context.runId, opaque: { work } }
    await context.persist(handle)
    const bundle = path.join(work, 'task.zip')
    await fs.writeFile(bundle, Buffer.from(task.workspace.bundle, 'base64'), { flag: 'wx' })
    const args = [this.script, 'prepare-answer', bundle, work, handle.runId, '--harness-cache', this.harnessCache]
    if (isHostOpenCodeAgent(task.agentConfig?.agent)) {
      const discovery = this.openCodeDiscovery.then(() => {
        context.signal?.throwIfAborted()
        return this.resolveHostModel?.(task.agentConfig.agent, task.agentConfig.model, context.signal, task.task.instruction)
      })
      this.openCodeDiscovery = discovery.then(() => {}, () => {})
      const connection = await discovery
      if (!connection?.hostOpenCode?.profile) throw new Error('无法准备所选本机 OpenCode 的沙箱挂载配置')
      const descriptor = path.join(work, 'opencode-client.json')
      const { profile, executable, version, agent } = connection.hostOpenCode
      await fs.writeFile(descriptor, JSON.stringify({ profile, executable, version, agent }), { mode: 0o600, flag: 'wx' })
      this.openCodeConnections.set(handle, connection)
      args.push('--opencode-config', descriptor)
    }
    if (task.agentConfig?.agent === 'xiaoo') {
      const { stdout } = await this.runProcess('which', ['xiaoo'], {
        signal: context.signal, timeoutMs: 5000, maxOutputBytes: 4096, errorCode: 'HARBOR_PREPARE_FAILED',
      })
      const executable = stdout.trim()
      if (!path.isAbsolute(executable)) throw new Error('无法定位客户端已安装的 xiaoO 程序')
      const descriptor = path.join(work, 'xiaoo-client.json')
      await fs.writeFile(descriptor, JSON.stringify({ executable, agent: 'defaultagent' }), { mode: 0o600, flag: 'wx' })
      args.push('--xiaoo-config', descriptor)
    }
    const runtime = benchmarkRuntime()
    try {
      const prepared = await this.runProcess(runtime.python, args, {
        env: { ...process.env, PATH: runtime.path },
        signal: context.signal, killProcessGroup: true, maxOutputBytes: 65536, errorCode: 'HARBOR_PREPARE_FAILED',
      })
      for (const warning of (prepared?.stderr || '').split('\n')) {
        if (warning.startsWith('已跳过 OpenCode 命令链接 ')) console.warn(warning)
        if (warning.startsWith('[Harbor image] ')) console.info(warning)
      }
    } catch (error) {
      const hint = /^ValueError: (OpenCode 命令 \/[A-Za-z][A-Za-z0-9_:-]{0,79} 无法使用：[^\r\n]+)$/m.exec(error.stderr || '')
      if (hint) error.message = hint[1]
      throw error
    }
    return handle
  }

  async runAgent(handle, input, context) {
    const work = handle.opaque.work
    const clientRun = path.join(work, 'client', handle.runId)
    const queueTrace = async agent => {
      const format = agent === 'jiuwenswarm' ? 'jiuwen' : agent === 'xiaoo' ? 'xiaoo' : 'atif'
      const source = format === 'atif' ? 'submission/trajectory.json' : `${format}-trace.otlp.json`
      const harborTraceStatus = await this.traces?.enqueue(handle.runId, path.join(clientRun, source), format)
      return harborTraceStatus ? { harborTraceStatus } : {}
    }
    try {
      const local = isHostOpenCodeAgent(input.agent)
      const connection = local ? this.openCodeConnections.get(handle)
        : await this.resolveHostModel?.(input.agent, input.model, context.signal, input.input)
      if (local && !connection) {
        throw new Error('本机 OpenCode Agent 未通过执行前检查')
      }
      const openCode = connection?.hostOpenCode
      const sandboxOpenCode = openCode && {
        version: openCode.version, agent: openCode.agent, definition: openCode.definition,
        command: openCode.command, commandAgent: openCode.commandAgent,
      }
      const args = [this.script, 'answer-bundle', path.join(work, 'task.zip'), work, handle.runId, '--prepared']
      if (this.resolveHostModel && input.agent === 'xiaoo') args.push('--use-host-xiaoo-model')
      const runtime = benchmarkRuntime()
      await this.runProcess(runtime.python, args, {
        signal: context.signal, killProcessGroup: true, maxOutputBytes: 65536,
        env: {
          ...process.env,
          PATH: runtime.path,
          ...(input.agent === 'jiuwenswarm-enterprise' && { INSIGHT_HARBOR_ENTERPRISE_AGENT: input.nativeAgent || '' }),
          ...(connection && {
            ...(sandboxOpenCode && { INSIGHT_HARBOR_OPENCODE: JSON.stringify(sandboxOpenCode) }),
            INSIGHT_HARBOR_MODEL_CONFIG: JSON.stringify({
              agent: input.agent, model: input.model, provider: connection.provider, apiFormat: connection.apiFormat,
            }),
            INSIGHT_HARBOR_MODEL_BASE_URL: connection.baseURL ?? '',
            INSIGHT_HARBOR_MODEL_API_KEY: connection.apiKey ?? '',
          }),
        },
      })
    } catch (error) {
      if (input.agent === 'jiuwenswarm') error.runFacts = await queueTrace(input.agent)
      throw error
    }
    const receipt = JSON.parse(await fs.readFile(path.join(clientRun, 'run.json'), 'utf8'))
    if (receipt.agent === 'jiuwenswarm-enterprise') {
      const reference = await fs.readFile(path.join(clientRun, 'enterprise-session.json'), 'utf8')
        .then(JSON.parse).catch(() => null)
      const matchesTrial = reference?.trialId === receipt.trialId
        && typeof reference?.sessionId === 'string' && /^web_[A-Za-z0-9_-]{1,124}$/.test(reference.sessionId)
        && typeof reference?.requestId === 'string'
        && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(reference.requestId)
      return { trialId: receipt.trialId, exitCode: 0, ...(matchesTrial
        ? { jiuwenSessionId: reference.sessionId, jiuwenRequestId: reference.requestId }
        : {}) }
    }
    return { trialId: receipt.trialId, exitCode: 0, ...await queueTrace(receipt.agent) }
  }

  async collect(handle, contract) {
    const bytes = await fs.readFile(path.join(handle.opaque.work, 'answer.zip'))
    return { name: contract.name, mediaType: contract.mediaType, bytes, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }
  }

  // The runner signals the process group before cleaning its workspace.
  async cancel() {}
  async close(handle) {
    await fs.rm(path.join(this.root, handle.runId), { recursive: true, force: true })
    return { status: 'succeeded' }
  }
  recover(record, context) { return this.close({ runId: context.runId }) }
}

module.exports = { HarborExecutionBackend }
