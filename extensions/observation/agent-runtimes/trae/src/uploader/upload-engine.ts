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

import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { captureScope, nativeConnection, setupConnection } from '../connection'
import type { TraeConfig } from '../extension'
import { encodeTraeTrace } from './otlp'
import type { CheckpointState, SpoolReader } from './spool'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const maxBatchBytes = 2 * 1024 * 1024
const maxBatchSpans = 500

function* batches(payload: ReturnType<typeof encodeTraeTrace>) {
  for (const { scopeSpans, ...resource } of payload.resourceSpans) {
    for (const { spans, ...scope } of scopeSpans) {
      const serialize = (spans: typeof scopeSpans[number]['spans']) =>
        JSON.stringify({ resourceSpans: [{ ...resource, scopeSpans: [{ ...scope, spans }] }] })
      let chunk: typeof scopeSpans[number]['spans'] = []
      const envelopeBytes = Buffer.byteLength(serialize([]))
      let length = envelopeBytes
      for (const span of spans) {
        const json = JSON.stringify(span)
        const bytes = Buffer.byteLength(json) + 1
        if (chunk.length && (length + bytes > maxBatchBytes || chunk.length === maxBatchSpans)) {
          yield serialize(chunk)
          chunk = []
          length = envelopeBytes
        }
        chunk.push(span)
        length += bytes
      }
      if (chunk.length) yield serialize(chunk)
    }
  }
}

export class UploadEngine {
  private checkpointFile: string
  private consecutiveFailures = 0
  private disposed = false
  private flushing?: Promise<void>
  private maxContentLength: number

  constructor(
    private readonly spoolReader: SpoolReader, private readonly log: (msg: string) => void,
    private readonly getConfig: () => TraeConfig,
  ) {
    this.checkpointFile = path.join(spoolReader.getSpoolDir(), '.upload-checkpoints.json')
    const length = Number(process.env.AGENT_INSIGHT_TRAE_MAX_CONTENT_LENGTH ?? 20_000)
    this.maxContentLength = Number.isSafeInteger(length) && length >= 3 ? Math.min(length, 20_000) : 20_000
  }

  private loadCheckpoint(): CheckpointState {
    try {
      return Object.assign(Object.create(null), JSON.parse(fs.readFileSync(this.checkpointFile, 'utf8')))
    } catch {
      return Object.create(null)
    }
  }

  private saveCheckpoint(state: CheckpointState) {
    const temporary = this.checkpointFile + '.' + randomUUID() + '.tmp'
    try {
      fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
      fs.renameSync(temporary, this.checkpointFile)
    } catch {
      this.log('TRAE_CHECKPOINT_WRITE_FAILED')
    } finally {
      try { fs.rmSync(temporary, { force: true }) } catch {}
    }
  }

  private async post(url: string, key: string, body: string, timeout: number) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': digest(body) },
        body, signal: AbortSignal.timeout(timeout), redirect: 'error',
      })
      await response.body?.cancel().catch(() => undefined)
      return response.status
    } catch {
      return 0
    }
  }

  uploadAll(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.flushing ??= this.flush().finally(() => { this.flushing = undefined })
    return this.flushing
  }

  private async flush() {
    const { host, apiKey, endpoint, spoolDir, enabled, maxRetries, retryBaseDelayMs, requestTimeoutMs, modelName } = this.getConfig()
    if (!enabled || !apiKey) return
    const connection = endpoint ? nativeConnection(endpoint, apiKey) : host ? setupConnection({
      AGENT_INSIGHT_PLATFORM_URL: /^https?:\/\//u.test(host) ? host : 'http://' + host, AGENT_INSIGHT_CAPTURE_TOKEN: apiKey,
    }) : undefined
    if (!connection || endpoint && (!spoolDir || path.resolve(spoolDir) !== path.resolve(this.spoolReader.getSpoolDir()))) return
    const scope = captureScope(connection)
    const checkpoint = this.loadCheckpoint()
    let changed = false
    try {
      for await (const batch of this.spoolReader.batches()) {
        const { sessions, confirm } = batch
        const rootIds = batch.rootId ? [batch.rootId] : [...sessions].filter(([, state]) => !state.subagentOf).map(([id]) => id)
        let accepted = rootIds.length > 0
        for (const sessionId of rootIds) {
          if (this.disposed) return
          const payload = encodeTraeTrace(scope, sessionId, sessions, { maxContentLength: this.maxContentLength, modelName })
          const bodies = [...batches(payload)]
          if (!bodies.length) { accepted = false; continue }
          const signature = digest(JSON.stringify(bodies.map(digest)))
          if (checkpoint[sessionId]?.signature === signature) continue
          let status = 0
          for (const body of bodies) {
            for (let attempt = 0; attempt < Math.max(1, maxRetries) && !this.disposed; attempt++) {
              if (attempt) {
                const backoff = retryBaseDelayMs * 2 ** (attempt - 1 + Math.min(this.consecutiveFailures, 10))
                const delay = Math.min(backoff, 300000)
                await new Promise(resolve => setTimeout(resolve, delay + Math.random() * delay * 0.1))
                if (this.disposed) return
              }
              status = await this.post(connection.endpoint, connection.apiKey, body, requestTimeoutMs)
              if (status === 200 || status >= 400 && status < 500 && status !== 408 && status !== 429) break
            }
            if (status !== 200) break
          }
          if (status !== 200) {
            this.consecutiveFailures++
            this.log('TRAE_UPLOAD_FAILED: status=' + status)
            accepted = false
            if (status === 0 || status === 408 || status === 429 || status >= 500) return
            continue
          }
          this.consecutiveFailures = 0
          checkpoint[sessionId] = { signature, uploadedAt: new Date().toISOString() }
          changed = true
          this.log('uploaded session=' + sessionId)
        }
        if (accepted && confirm) await confirm()
      }
    } finally {
      if (changed) {
        const keepAfter = Date.now() - 30 * 86400000
        for (const id of Object.keys(checkpoint)) if (Date.parse(checkpoint[id].uploadedAt) < keepAfter) delete checkpoint[id]
        this.saveCheckpoint(checkpoint)
      }
    }
  }

  dispose() {
    this.disposed = true
  }
}
