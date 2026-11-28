// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
const fs = require('node:fs/promises')
const { existsSync } = require('node:fs')
const { createHash } = require('node:crypto')
const path = require('node:path')

const RETRY_INTERVAL_MS = 15_000
const MAX_AGE_MS = 7 * 24 * 60 * 60_000
const MAX_NATIVE_TRACE_BYTES = 32 * 1024 * 1024
const RUN_ID = /^[A-Za-z0-9_-]{1,160}$/
const transport = [
  path.join(__dirname, 'vendor', 'trace-transport.cjs'),
  path.join(__dirname, '../../../scripts/agent-trace-collectors/shared/trace-transport.cjs'),
].find(existsSync)

function bindXiaooTrace(payload, sessionId, redactValue) {
  const [group] = payload.resourceSpans || []
  if (payload.resourceSpans?.length !== 1 || !group?.scopeSpans?.some(scope => scope.spans?.length)) {
    throw new Error('xiaoO Trace must contain one resource with spans')
  }
  const hash = (value, size) => createHash('sha256').update(value).digest('hex').slice(0, size)
  const attribute = (key, value) => ({ key, value: { stringValue: value } })
  const sessionKeys = new Set(['session.id', 'witty.session.id', 'agent.insight.client_id'])
  const sessionAttributes = (attrs = []) => [
    ...attrs.filter(({ key }) => !sessionKeys.has(key)),
    attribute('session.id', sessionId),
    attribute('witty.session.id', sessionId),
  ]
  group.resource = { attributes: [
    ...sessionAttributes(group.resource?.attributes).filter(({ key }) => key !== 'service.name'),
    attribute('service.name', 'harbor'),
  ] }
  const traceId = hash(sessionId, 32)
  const spanId = native => {
    if (typeof native !== 'string' || !/^[a-f0-9]{16}$/i.test(native)) throw new Error('Invalid xiaoO span ID')
    return hash(`${sessionId}:${native}`, 16)
  }
  const toolPayloadKeys = new Set([
    'tool.arguments', 'tool.output', 'input.value', 'output.value', 'witty.tool.input', 'witty.tool.output',
  ])
  for (const scope of group.scopeSpans) {
    for (const span of scope.spans) {
      span.traceId = traceId
      span.spanId = spanId(span.spanId)
      if (span.parentSpanId) span.parentSpanId = spanId(span.parentSpanId)
      span.attributes = sessionAttributes(span.attributes)
      if (span.attributes.some(({ key, value }) => key === 'gen_ai.span.kind' && value?.stringValue === 'tool')) {
        for (const { key, value } of span.attributes) {
          const raw = value?.stringValue
          if (!toolPayloadKeys.has(key) || typeof raw !== 'string' || !/^\s*[{\[]/.test(raw)) continue
          try {
            value.stringValue = JSON.stringify(redactValue(JSON.parse(raw)))
          } catch {
            value.stringValue = '[Truncated or invalid tool data]'
          }
        }
      }
    }
  }
  return { resourceSpans: [group] }
}

function jiuwenTraceId(payload) {
  const ids = new Set()
  for (const resource of payload.resourceSpans) {
    if (!resource.resource?.attributes?.some(({ key, value }) => key === 'service.name' && value?.stringValue === 'jiuwenswarm')) {
      throw new Error('Invalid JiuwenSwarm OTLP resource')
    }
    for (const scope of resource.scopeSpans || []) {
      for (const span of scope.spans || []) ids.add(span.traceId)
    }
  }
  const [id] = ids
  if (ids.size !== 1 || typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) {
    throw new Error('JiuwenSwarm Trace must contain one native trace ID')
  }
  return `jiuwen-${id}`
}

class HarborTraceDelivery {
  constructor({ baseDir, script, callback, getApiKey, insightBaseUrl, runProcess, fetchImpl = fetch, logError, agentInsightHome, clientId, deviceCredential }) {
    this.root = path.join(baseDir, 'harbor-traces')
    this.script = script
    this.callback = callback
    this.getApiKey = getApiKey || (() => null)
    this.insightBaseUrl = insightBaseUrl.replace(/\/$/, '')
    this.agentInsightHome = agentInsightHome
    this.clientId = clientId
    this.deviceCredential = deviceCredential
    this.endpoint = `${insightBaseUrl.replace(/\/$/, '')}/api/ingest/otel/v1/traces`
    this.runProcess = runProcess
    this.fetch = fetchImpl
    this.logError = logError
    this.controller = new AbortController()
    this.timer = setInterval(() => this.kick(), RETRY_INTERVAL_MS)
    this.timer.unref?.()
  }

  async prepareOpenCode(runId, collector) {
    if (!this.agentInsightHome || !/^erun_[0-9a-f]{32}$/.test(runId)) return null
    const uploader = path.join(this.agentInsightHome, 'opencode_uploader_client.js')
    const registered = await fs.readFile(path.join(this.agentInsightHome, 'client/config.json'), 'utf8')
      .then(JSON.parse).catch(() => null)
    if (!existsSync(uploader) || !registered?.deviceCredential || registered.deviceCredential !== this.deviceCredential
      || registered.clientId !== this.clientId
      || typeof registered.insightBaseUrl !== 'string'
      || registered.insightBaseUrl.replace(/\/$/, '') !== this.insightBaseUrl) return null

    const directory = path.join(this.root, runId)
    const sessionId = `ses_ih_${runId.slice(5)}`
    const spool = path.join(directory, 'spool')
    const env = {
      AGENT_INSIGHT_HOME: this.agentInsightHome,
      AGENT_INSIGHT_HOST: this.insightBaseUrl,
      AGENT_INSIGHT_API_KEY: '',
      AGENT_INSIGHT_OPENCODE_UPLOADER: uploader,
      AGENT_INSIGHT_OPENCODE_SPOOL_DIR: spool,
      AGENT_INSIGHT_OPENCODE_CHECKPOINT: path.join(directory, 'checkpoint.json'),
      AGENT_INSIGHT_OPENCODE_OTEL_ENABLE: 'true',
      AGENT_INSIGHT_UPLOADER_RECHECK_ONLY: '1',
      AGENT_INSIGHT_UPLOADER_FORCE_SESSION: sessionId,
    }
    await fs.mkdir(spool, { recursive: true, mode: 0o700 })
    const marker = path.join(directory, 'opencode.json')
    await fs.writeFile(marker + '.pending', JSON.stringify({ sessionId, env }), { mode: 0o600 })
    await fs.rename(marker + '.pending', marker)
    return { collector, sessionId, env }
  }

  async deliverOpenCode(runId, directory, marker) {
    const { sessionId, env } = JSON.parse(await fs.readFile(marker, 'utf8'))
    const stat = await fs.stat(marker)
    const report = async (harborTraceStatus, traceId) => {
      try {
        await this.callback.progress({ runId }, 'agent_running', {
          harborTraceStatus, ...(traceId ? { traceId } : {}),
        })
      } catch (error) {
        if (error.status !== 404 && error.code !== 'EXPERIMENT_CANCELLED') throw error
      }
    }
    if (Date.now() - stat.mtimeMs > MAX_AGE_MS) {
      await report('upload_failed')
      await fs.rm(directory, { recursive: true, force: true })
      return
    }
    const checkpoint = async () => {
      const value = await fs.readFile(env.AGENT_INSIGHT_OPENCODE_CHECKPOINT, 'utf8').then(JSON.parse).catch(() => null)
      // The installed uploader checkpoints the CLI-completed bit only after a successful response.
      const signature = value?.[sessionId]
      return typeof signature === 'string' && signature.split('|')[4] === '1'
    }
    if (!(await checkpoint())) {
      await this.runProcess(process.execPath, [env.AGENT_INSIGHT_OPENCODE_UPLOADER], {
        signal: this.controller.signal, timeoutMs: 30000, killProcessGroup: true, maxOutputBytes: 4096,
        env: { ...process.env, ...env, AGENT_INSIGHT_UPLOADER_SPOOL_FILE: '',
          AGENT_INSIGHT_UPLOADER_FORCE: '1', AGENT_INSIGHT_UPLOADER_NO_MAIN: '0' },
      })
    }
    if (await checkpoint()) {
      await report('accepted', sessionId)
      // Detached collector uploads use the same checkpoint even after the CLI exits.
      await fs.rename(marker, path.join(directory, 'opencode.accepted'))
    }
  }

  async enqueue(runId, trajectoryFile, format = 'atif') {
    if (!RUN_ID.test(runId)) return 'queue_failed'
    let staging
    try {
      const stat = await fs.lstat(trajectoryFile).catch(error => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      const native = format === 'xiaoo' || format === 'jiuwen'
      if (!stat?.isFile()) return native ? 'missing_trace' : 'missing_atif'
      if (!this.getApiKey()) return 'missing_key'
      if (native && stat.size > MAX_NATIVE_TRACE_BYTES) return 'queue_failed'
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
      staging = await fs.mkdtemp(path.join(this.root, '.trace-'))
      await fs.copyFile(trajectoryFile, path.join(staging, native ? `${format}-trace.otlp.json` : 'trajectory.json'))
      if (!native) {
        const resultPath = path.join(path.dirname(trajectoryFile), 'result.json')
        if (existsSync(resultPath)) {
          const { agent_execution: timing } = JSON.parse(await fs.readFile(resultPath, 'utf8'))
          if (timing) await fs.writeFile(path.join(staging, 'agent-execution.json'), JSON.stringify({
            started_at: timing.started_at, finished_at: timing.finished_at,
          }), { mode: 0o600 })
        }
      }
      await fs.rename(staging, path.join(this.root, runId))
      this.kick()
      return 'queued'
    } catch {
      return 'queue_failed'
    } finally {
      if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
    }
  }

  kick() {
    if (this.pending || this.controller.signal.aborted) return
    this.pending = this.flush().catch(() => this.logError?.('Harbor Trace 队列读取失败')).finally(() => {
      this.pending = null
    })
  }

  async flush() {
    const runs = await fs.readdir(this.root).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    if (!runs.length) return
    const { acquireProcessLock, releaseProcessLock } = require(transport)
    const lock = await acquireProcessLock(path.join(this.root, 'uploader.lock'))
    if (!lock) return
    try {
      for (const runId of runs.filter(value => RUN_ID.test(value))) {
        if (this.controller.signal.aborted) return
        await this.deliver(runId).catch(() => this.logError?.(`Harbor Trace 待重试 · ${runId}`))
      }
    } finally {
      await releaseProcessLock(lock)
    }
  }

  async deliver(runId) {
    const directory = path.join(this.root, runId)
    const opencode = path.join(directory, 'opencode.json')
    if (existsSync(opencode)) return this.deliverOpenCode(runId, directory, opencode)
    const acceptedOpenCode = path.join(directory, 'opencode.accepted')
    if (existsSync(acceptedOpenCode)) {
      if (Date.now() - (await fs.stat(acceptedOpenCode)).mtimeMs > MAX_AGE_MS) {
        await fs.rm(directory, { recursive: true, force: true })
      }
      return
    }
    let traceId = `harbor:${runId}`
    const xiaoo = path.join(directory, 'xiaoo-trace.otlp.json')
    const jiuwen = path.join(directory, 'jiuwen-trace.otlp.json')
    const isJiuwen = existsSync(jiuwen)
    const isXiaoo = existsSync(xiaoo)
    const native = isJiuwen || isXiaoo
    const source = isJiuwen ? jiuwen : isXiaoo ? xiaoo : path.join(directory, 'trajectory.json')
    const payload = path.join(directory, native ? 'trace.otlp.json' : 'trace.pb')
    const acknowledged = path.join(directory, 'accepted')
    const signal = this.controller.signal
    const report = async (harborTraceStatus) => {
      try {
        await this.callback.progress({ runId }, 'agent_running', {
          harborTraceStatus,
          ...(harborTraceStatus === 'accepted' ? { traceId } : {}),
        })
      } catch (error) {
        if (error.status !== 404 && error.code !== 'EXPERIMENT_CANCELLED') throw error
      }
      await fs.rm(directory, { recursive: true, force: true })
    }
    if (existsSync(acknowledged)) {
      if (isJiuwen) traceId = await fs.readFile(acknowledged, 'utf8')
      return report('accepted')
    }
    const stat = await fs.stat(source)
    if (Date.now() - stat.mtimeMs > MAX_AGE_MS) return report('upload_failed')
    const key = this.getApiKey()
    if (!key) return
    if (!existsSync(payload)) {
      const pending = path.join(directory, 'trace.pending')
      try {
        const { redactValue } = require(transport)
        const options = { signal, timeoutMs: 60_000, killProcessGroup: true, maxOutputBytes: 4096 }
        if (isJiuwen) {
          const otlp = JSON.parse(await fs.readFile(source, 'utf8'))
          jiuwenTraceId(otlp)
          await fs.writeFile(pending, JSON.stringify(redactValue(otlp)), { mode: 0o600 })
        } else if (isXiaoo) {
          const otlp = bindXiaooTrace(JSON.parse(await fs.readFile(source, 'utf8')), traceId, redactValue)
          await fs.writeFile(pending, JSON.stringify(redactValue(otlp)), { mode: 0o600 })
        } else {
          const redacted = path.join(directory, 'redacted.json')
          const trajectory = JSON.parse(await fs.readFile(source, 'utf8'))
          await fs.writeFile(redacted, JSON.stringify(redactValue(trajectory)), { mode: 0o600 })
          const timing = path.join(directory, 'agent-execution.json')
          await this.runProcess('uv', [
            'run', '--no-project', '--python', '>=3.12', '--with', 'harbor-atif2otel==0.1.1',
            'python', '-I', this.script, redacted, pending, traceId,
            ...(existsSync(timing) ? [timing] : []),
          ], options)
        }
        await fs.rename(pending, payload)
      } catch {
        if (!signal.aborted) await report('conversion_failed')
        return
      }
    }
    const body = await fs.readFile(payload)
    if (isJiuwen) traceId = jiuwenTraceId(JSON.parse(body.toString('utf8')))
    const response = await this.fetch(this.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: { 'content-type': native ? 'application/json' : 'application/x-protobuf', 'x-witty-api-key': key },
      body,
    })
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      await response.body?.cancel()
      throw new Error('temporary OTLP upload failure')
    }
    const accepted = response.ok ? await response.json() : null
    if (!response.ok) await response.body?.cancel()
    const stored = accepted?.status === 'accepted'
      && (accepted.sessions?.includes(traceId) || (!isJiuwen && accepted.deduplicated > 0))
    if (isJiuwen && !stored && accepted?.framework === 'jiuwenswarm' && accepted.received > 0) {
      throw new Error('JiuwenSwarm Trace is awaiting persistence')
    }
    if (stored) {
      const pending = path.join(directory, 'accepted.pending')
      await fs.writeFile(pending, traceId, { mode: 0o600 })
      await fs.rename(pending, acknowledged)
    }
    await report(stored ? 'accepted' : 'upload_failed')
  }

  close() {
    clearInterval(this.timer)
    this.controller.abort()
    return this.pending
  }
}

module.exports = { HarborTraceDelivery }
