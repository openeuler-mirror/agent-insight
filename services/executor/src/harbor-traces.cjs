// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
const fs = require('node:fs/promises')
const { existsSync } = require('node:fs')
const { createHash } = require('node:crypto')
const path = require('node:path')
const os = require('node:os')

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

function jiuwenNativeTraceId(payload) {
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
  return id
}

class HarborTraceDelivery {
  constructor({ baseDir, script, callback, getApiKey, insightBaseUrl, runProcess, fetchImpl = fetch, logError, loadRequest }) {
    this.root = path.join(baseDir, 'harbor-traces')
    this.script = script
    this.callback = callback
    this.loadRequest = loadRequest
    this.getApiKey = getApiKey || (() => null)
    this.endpoint = `${insightBaseUrl.replace(/\/$/, '')}/api/ingest/otel/v1/traces`
    this.runProcess = runProcess
    this.fetch = fetchImpl
    this.logError = logError
    this.controller = new AbortController()
    this.timer = setInterval(() => this.kick(), RETRY_INTERVAL_MS)
    this.timer.unref?.()
  }

  async enqueue(runId, trajectoryFile, format = 'atif', { leaderRunId, resultPath } = {}) {
    if (!RUN_ID.test(runId) || (leaderRunId && !RUN_ID.test(leaderRunId))) return 'queue_failed'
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
      const destination = path.join(this.root, runId)
      if (existsSync(destination)) return 'queued'
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
      staging = await fs.mkdtemp(path.join(this.root, '.trace-'))
      await fs.copyFile(trajectoryFile, path.join(staging, native ? `${format}-trace.otlp.json` : 'trajectory.json'))
      if (leaderRunId) {
        await fs.writeFile(path.join(staging, 'leader'), leaderRunId, { mode: 0o600 })
      }
      if (!native) {
        // 作答包和批跑可以提供 result.json，拒收的作答从 Trial 上一级目录查找。
        resultPath ||= [path.dirname(trajectoryFile), path.dirname(path.dirname(trajectoryFile))]
          .map(directory => path.join(directory, 'result.json')).find(file => existsSync(file))
        if (resultPath && existsSync(resultPath)) {
          const { agent_execution: timing } = JSON.parse(await fs.readFile(resultPath, 'utf8'))
          if (timing) await fs.writeFile(path.join(staging, 'agent-execution.json'), JSON.stringify({
            started_at: timing.started_at, finished_at: timing.finished_at,
          }), { mode: 0o600 })
        }
      }
      await fs.rename(staging, destination)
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
    const leader = await fs.readFile(path.join(directory, 'leader'), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    const report = async (harborTraceStatus) => {
      const request = await this.loadRequest?.(leader || runId)
      if (!leader || request?.runId === leader) {
        try {
          await this.callback.progress(request || { runId }, 'agent_running', {
            harborTraceStatus,
            ...(harborTraceStatus === 'accepted' ? { traceId } : {}),
          }, leader ? runId : undefined)
        } catch (error) {
          if (error.status !== 404 && error.code !== 'EXPERIMENT_CANCELLED'
            && (!leader || ![401, 403, 409].includes(error.status))) throw error
        }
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
          jiuwenNativeTraceId(otlp)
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
          ], {
            ...options,
            // Service launchers can omit uv's per-user installation directory.
            env: { ...process.env, PATH: [process.env.PATH, path.join(os.homedir(), '.local', 'bin')].filter(Boolean).join(path.delimiter) },
          })
        }
        await fs.rename(pending, payload)
      } catch (error) {
        if (!signal.aborted) {
          // 记录原因：首次转换要下载 harbor-atif2otel，超时或网络失败时否则无从排查。
          this.logError?.(`Harbor Trace 转换失败 · ${runId}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500))
          await report('conversion_failed')
        }
        return
      }
    }
    const body = await fs.readFile(payload)
    const nativeTraceId = isJiuwen ? jiuwenNativeTraceId(JSON.parse(body.toString('utf8'))) : null
    if (nativeTraceId) traceId = `jiuwen-${nativeTraceId}`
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
    const sessions = Array.isArray(accepted?.sessions) ? accepted.sessions : []
    const stored = accepted?.status === 'accepted'
      && (sessions.includes(traceId) || (nativeTraceId !== null && sessions.includes(nativeTraceId))
        || (!isJiuwen && accepted.deduplicated > 0))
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
