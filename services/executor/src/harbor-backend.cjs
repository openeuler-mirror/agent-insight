// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
const path = require('node:path')
const fs = require('node:fs/promises')
const { createHash } = require('node:crypto')
const { existsSync } = require('node:fs')
const { HarborTraceDelivery } = require('./harbor-traces.cjs')
const { installBenchmarkRuntime } = require('./environment/benchmark-runtime.cjs')
const { isHostOpenCodeAgent } = require('./environment/protocol.cjs')

const { benchmarkDiagnostic } = require('./execution-protocol.cjs')

/** The single Harbor trial directory of a run, or null. */
async function trialDirectory(clientRun) {
  try {
    const directory = path.join(clientRun, 'job')
    const entries = await fs.readdir(directory, { withFileTypes: true })
    const trials = entries.filter(entry => entry.isDirectory())
    return trials.length === 1 ? path.join(directory, trials[0].name) : null
  } catch {
    return null
  }
}

async function trialException(clientRun) {
  try {
    const trial = await trialDirectory(clientRun)
    if (!trial) return null
    const file = path.join(trial, 'result.json')
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null
    return JSON.parse(await fs.readFile(file, 'utf8')).exception_info
  } catch {
    return null
  }
}

function describeProcessFailure(error, stage, exception) {
  if (error.timedOut || !['HARBOR_PREPARE_FAILED', 'PROCESS_FAILED'].includes(error.code)) return
  const diagnostic = benchmarkDiagnostic(error.stderr || error.message, stage, exception)
  Object.assign(error, diagnostic || {
    code: stage === 'prepare' ? 'WORKSPACE_PREPARE_FAILED' : 'AGENT_EXECUTION_FAILED',
    message: stage === 'prepare' ? '准备执行环境失败，客户端未提供可展示的具体原因' : '作答执行失败，客户端未提供可展示的具体原因',
  })
}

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
    const runtime = await installBenchmarkRuntime(context.signal)
    const work = path.join(this.root, context.runId)
    await fs.mkdir(this.root, { recursive: true })
    await fs.mkdir(work, { mode: 0o700 })
    const handle = { backendKey: 'harbor', runId: context.runId, opaque: { work, runtime } }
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
    try {
      const prepared = await this.runProcess(runtime.python, args, {
        signal: context.signal, killProcessGroup: true, maxOutputBytes: 65536, errorCode: 'HARBOR_PREPARE_FAILED',
      })
      for (const warning of (prepared?.stderr || '').split('\n')) {
        if (warning.startsWith('已跳过 OpenCode 命令链接 ')) console.warn(warning)
        if (warning.startsWith('[Harbor image] ')) console.info(warning)
      }
    } catch (error) {
      describeProcessFailure(error, 'prepare')
      throw error
    }
    return handle
  }

  async runAgent(handle, input, context) {
    const { work, runtime } = handle.opaque
    const clientRun = path.join(work, 'client', handle.runId)
    const queueTrace = async (agent, trajectory) => {
      const format = agent === 'jiuwenswarm' ? 'jiuwen' : agent === 'xiaoo' ? 'xiaoo' : 'atif'
      const source = format === 'atif' ? 'submission/trajectory.json' : `${format}-trace.otlp.json`
      const harborTraceStatus = await this.traces?.enqueue(handle.runId, trajectory || path.join(clientRun, source), format)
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
      const args = [this.script, 'answer-bundle', path.join(work, 'task.zip'), work, handle.runId, '--prepared', '--harbor-cli', runtime.cli]
      if (input.agent === 'xiaoo') args.push('--use-host-xiaoo-model')
      await this.runProcess(runtime.python, args, {
        signal: context.signal, killProcessGroup: true, maxOutputBytes: 65536,
        env: {
          ...process.env,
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
      if (error.code === 'PROCESS_FAILED') describeProcessFailure(error, 'execution', await trialException(clientRun))
      if (input.agent === 'jiuwenswarm') error.runFacts = await queueTrace(input.agent)
      else if (!['xiaoo', 'jiuwenswarm-enterprise'].includes(input.agent)) {
        // 作答被拒收时没有提交物，但 Harbor 仍写出了本次作答的 ATIF 轨迹；照常上传，便于查看失败前做了什么。
        const trial = await trialDirectory(clientRun)
        const trajectory = trial && path.join(trial, 'agent', 'trajectory.json')
        if (trajectory && existsSync(trajectory)) error.runFacts = await queueTrace(input.agent, trajectory)
      }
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
