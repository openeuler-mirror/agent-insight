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

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
function toMsTimestamp(v) {
  if (v == null) return null
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "string") {
    const s = v.trim()
    if (!s) return null
    if (/^\d+$/.test(s)) {
      const n = Number(s)
      return Number.isFinite(n) ? n : null
    }
    const t = Date.parse(s)
    return Number.isFinite(t) ? t : null
  }
  return null
}

function usageTotalsFromTokens(tokens) {
  const input = Number(tokens?.input ?? 0) || 0
  const rawOutput = Number(tokens?.output ?? 0) || 0
  const reasoning = Number(tokens?.reasoning ?? 0) || 0
  const cacheRead = Number(tokens?.cache?.read ?? 0) || 0
  const cacheWrite = Number(tokens?.cache?.write ?? 0) || 0
  const output = reasoning > 0 && rawOutput < reasoning ? rawOutput + reasoning : rawOutput
  return { input, output, reasoning, cacheRead, cacheWrite, total: input + output + reasoning + cacheRead + cacheWrite }
}

function pickFirstString(...values) {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim()
  }
  return ""
}

function extractSessionIdFromText(text) {
  if (typeof text !== "string" || !text) return ""
  const patterns = [
    /<task_metadata>[\s\S]*?session_id:\s*(ses_[A-Za-z0-9_-]+)/i,
    /session_id:\s*(ses_[A-Za-z0-9_-]+)/i,
    /sessionID:\s*(ses_[A-Za-z0-9_-]+)/i,
    /sessionId:\s*(ses_[A-Za-z0-9_-]+)/i,
    /task\(\s*session_id\s*=\s*["'](ses_[A-Za-z0-9_-]+)["']/i,
    /task_id:\s*(ses_[A-Za-z0-9_-]+)/i,
  ]
  for (const re of patterns) {
    const m = text.match(re)
    if (m?.[1]) return m[1]
  }
  return ""
}

function partIdentity(part) {
  if (!part) return ""
  const type = String(part.type || "").toLowerCase()
  if (type === "tool") {
    const callId = pickFirstString(part.callID, part.callId, part.call_id, part.state?.callID, part.state?.callId, part.state?.call_id)
    if (callId) return `tool-call:${callId}`
    const tool = pickFirstString(part.tool, part.name)
    const input = stableStringify(part.state?.input || part.input || {})
    if (tool) return `tool:${tool}:${input}`
  }
  return pickFirstString(part.id) || stableStringify(part)
}

function stableStringify(value) {
  if (value == null) return ""
  if (typeof value === "string") return value
  try {
    const seen = new WeakSet()
    return JSON.stringify(value, (_key, v) => {
      if (v && typeof v === "object") {
        if (seen.has(v)) return "[Circular]"
        seen.add(v)
        if (!Array.isArray(v)) {
          const out = {}
          for (const k of Object.keys(v).sort()) out[k] = v[k]
          return out
        }
      }
      return v
    })
  } catch {
    return String(value)
  }
}

function extractTaskChildSessionId(part) {
  if (!part || part.tool !== "task") return ""
  const state = part.state || {}
  const direct = pickFirstString(
    state.sessionID,
    state.sessionId,
    state.session_id,
    state.metadata?.sessionID,
    state.metadata?.sessionId,
    state.output?.sessionID,
    state.output?.sessionId,
    state.output?.session_id,
  )
  if (direct.startsWith("ses_")) return direct

  const candidates = [
    state.output,
    state.result,
    state.text,
    part.output,
    part.result,
    part.text,
  ]
  for (const c of candidates) {
    if (typeof c === "string") {
      const sid = extractSessionIdFromText(c)
      if (sid) return sid
    } else if (c && typeof c === "object") {
      const sid = pickFirstString(c.sessionID, c.sessionId, c.session_id)
      if (sid.startsWith("ses_")) return sid
      const fromJson = extractSessionIdFromText(JSON.stringify(c))
      if (fromJson) return fromJson
    }
  }
  return ""
}

function getSessionInfoFromEvent(record, event) {
  const props = event?.properties || {}
  const payload = event?.payload || {}
  const info = props.info || props.session || payload.info || payload.session || event?.info || event?.session || {}
  const sid = pickFirstString(
    info.id,
    info.sessionID,
    info.sessionId,
    info.session_id,
    props.sessionID,
    props.sessionId,
    props.session_id,
    payload.sessionID,
    payload.sessionId,
    payload.session_id,
    record?.sessionID,
  )
  const pid = pickFirstString(
    info.parentID,
    info.parentId,
    info.parent_id,
    props.parentID,
    props.parentId,
    props.parent_id,
    payload.parentID,
    payload.parentId,
    payload.parent_id,
  )
  const agent = pickFirstString(info.agent, info.name, props.agent, props.name, payload.agent, payload.name)
  return { sid, pid, agent }
}

function listJsonlFiles(spoolDir) {
  const out = []
  try {
    const days = fs.readdirSync(spoolDir, { withFileTypes: true }).filter((d) => d.isDirectory())
    for (const d of days) {
      const dir = path.join(spoolDir, d.name)
      const files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"))
      for (const f of files) out.push(path.join(dir, f))
    }
  } catch {}
  out.sort()
  return out
}

function createStateBuilder() {
  const sessions = new Map()
  const sessionParent = new Map()
  const sessionAgent = new Map()
  const children = new Map()

  const msgInfo = new Map()
  const msgParts = new Map()
  const partText = new Map()
  const partDeltas = new Map()
  const seenDeltaEventIds = new Set()
  const userTextByMsg = new Map()
  const sysPrompts = new Map()
  const inferenceByMessage = new Map()
  const inferenceErrors = new Map()
  const ensureSession = (sid) => {
    if (!sessions.has(sid)) sessions.set(sid, { sessionID: sid, messageIDs: new Set() })
    return sessions.get(sid)
  }

  const addChild = (pid, cid) => {
    if (!pid || !cid) return
    if (!children.has(pid)) children.set(pid, new Set())
    children.get(pid).add(cid)
  }

  function ingest(r) {
    const kind = r?.kind
    const recordSid = typeof r?.sessionID === "string" ? r.sessionID : ""
    if (kind === "llm.request" || kind === "llm.attempt") {
      const payload = r.payload || {}
      if (!recordSid || !payload.messageID || !payload.request_id) return
      const key = JSON.stringify([recordSid, payload.messageID])
      const current = inferenceByMessage.get(key) || { requestIds: new Set(), attempts: new Map() }
      current.requestIds.add(payload.request_id)
      if (kind === "llm.attempt" && payload.attempt_id) {
        const previous = current.attempts.get(payload.attempt_id) || {}
        current.attempts.set(payload.attempt_id, {
          ...previous,
          attempt_id: payload.attempt_id,
          request_id: payload.request_id,
          ...(payload.transport_request_id ? { transport_request_id: payload.transport_request_id } : {}),
          ...(payload.started_at ? { started_at: payload.started_at } : {}),
          ...(payload.completed_at ? { completed_at: payload.completed_at } : {}),
          ...(payload.state ? { state: payload.state } : {}),
          ...(payload.status_code ? { status_code: payload.status_code } : {}),
          ...(payload.error_type ? { error_type: payload.error_type } : {}),
          ...(payload.call_id ? { call_id: payload.call_id } : {}),
          ...(payload.upstream_request_id ? { upstream_request_id: payload.upstream_request_id,
            upstream_request_id_source: payload.upstream_request_id_source || 'model-response-header' } : {}),
        })
      }
      inferenceByMessage.set(key, current)
      return
    }
    if (kind === "system.prompt") {
      const { system, sha256, length } = r.payload || {}
      const capturedAt = toMsTimestamp(r.t)
      if (!recordSid || !Array.isArray(system) || capturedAt === null) return
      if (!sysPrompts.has(recordSid)) sysPrompts.set(recordSid, { textByHash: new Map(), captures: [] })
      const { textByHash, captures } = sysPrompts.get(recordSid)
      const content = textByHash.get(sha256) ?? system.join("\n")
      if (!content) return
      if (sha256) textByHash.set(sha256, content)
      captures.push({ content, sha256, length, capturedAt, providerID: r.providerID, modelID: r.modelID })
      return
    }

    if (kind === "chat.message") {
      const sid = r.sessionID
      if (!sid) return
      const mid = r?.payload?.messageID
      if (mid) userTextByMsg.set(mid, r?.payload?.text || "")
      ensureSession(sid)
      return
    }

    if (kind === "text.complete") {
      const sid = r.sessionID
      if (!sid) return
      const mid = r?.payload?.messageID
      const pid = r?.payload?.partID
      if (mid && pid) partText.set(`${mid}:${pid}`, r?.payload?.text || "")
      ensureSession(sid)
      return
    }

    if (kind !== "event") return
    const t = r?.payload?.type
    const ev = r?.payload?.event
    if (!t || !ev) return

    if (t === "session.error") {
      const sid = ev.properties?.sessionID || recordSid
      const error = ev.properties?.error
      const headers = error?.data?.responseHeaders || {}
      const responseHeaders = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))
      const id = responseHeaders.get('x-request-id') ?? responseHeaders.get('x-agent-insight-call-id')
      if (sid && /^[a-f0-9-]{36}$/.test(id || '')) inferenceErrors.set(JSON.stringify([sid, id]), error.data.message || 'Model request failed')
      return
    }

    if (t === "session.created" || t === "session.updated") {
      const { sid, pid, agent } = getSessionInfoFromEvent(r, ev)
      if (sid) {
        ensureSession(sid)
        if (pid && pid !== sid) {
          sessionParent.set(sid, pid)
          addChild(pid, sid)
        }
        if (agent) sessionAgent.set(sid, agent)
      }
      return
    }

    if (t === "message.updated") {
      const info = ev?.properties?.info
      const sid = info?.sessionID || ev?.properties?.sessionID || r.sessionID
      const mid = info?.id
      if (!sid || !mid) return
      ensureSession(sid).messageIDs.add(mid)
      msgInfo.set(mid, info)
      return
    }

    if (t === "message.part.updated") {
      const p = ev?.properties?.part
      // opencode actually nests messageID/sessionID INSIDE the part object,
      // not at the top-level properties. Fall back to the nested form so we
      // don't drop assistant text parts.
      const mid = ev?.properties?.messageID || p?.messageID
      const sid = ev?.properties?.sessionID || p?.sessionID || r.sessionID
      const pid = p?.id || ev?.properties?.partID
      if (!sid || !mid || !pid) return
      ensureSession(sid).messageIDs.add(mid)
      if (!msgParts.has(mid)) msgParts.set(mid, [])
      const arr = msgParts.get(mid)
      const nextPart = { ...p, id: pid }
      const nextKey = partIdentity(nextPart)
      const idx = arr.findIndex((x) => partIdentity(x) === nextKey)
      if (idx >= 0) {
        const previous = arr[idx]
        const state = nextPart.state
        const saved = previous.state
        // OpenCode's later session snapshot repeats the native result without the collector's local file evidence.
        if (nextPart.tool === 'skill' && nextPart.callID && nextPart.callID === previous.callID &&
            state?.status === 'completed' && saved?.status === 'completed' && !state.skillEvidence && saved.skillEvidence &&
            state.input?.id === saved.input?.id && state.output === saved.output &&
            state.time?.start === saved.time?.start && state.time?.end === saved.time?.end) {
          nextPart.state = { ...state, skillEvidence: saved.skillEvidence }
        }
        arr[idx] = { ...previous, ...nextPart }
      } else arr.push(nextPart)

      const childSid = extractTaskChildSessionId(p)
      if (childSid && childSid !== sid) {
        ensureSession(childSid)
        sessionParent.set(childSid, sid)
        addChild(sid, childSid)
        const subagentType = p?.state?.input?.subagent_type || p?.state?.input?.subagentType
        if (typeof subagentType === "string" && subagentType.trim() && !sessionAgent.has(childSid)) {
          sessionAgent.set(childSid, subagentType.trim())
        }
      }
      return
    }

    if (t === "message.part.delta") {
      const props = ev?.properties || {}
      const mid = props.messageID
      const sid = props.sessionID || r.sessionID
      // `partID` is optional on the wire. Keep a per-message bucket when it is
      // absent so a CLI stream is still reconstructable.
      const pid = typeof props.partID === "string" && props.partID ? props.partID : ""
      const field = typeof props.field === "string" && props.field ? props.field : "text"
      const delta = typeof props.delta === "string" ? props.delta : ""
      if (!sid || !mid || !delta) return
      const eventId = typeof ev?.id === "string" ? ev.id : ""
      if (eventId && seenDeltaEventIds.has(eventId)) return
      if (eventId) seenDeltaEventIds.add(eventId)
      ensureSession(sid).messageIDs.add(mid)
      const bucketId = pid || `delta-${field}`
      const key = `${mid}:${bucketId}:${field}`
      partDeltas.set(key, `${partDeltas.get(key) || ""}${delta}`)

      // CLI mode (`opencode run`) can exit before the deferred
      // `message.updated` / `message.part.updated` sync events are published,
      // while `message.part.delta` is emitted synchronously. Without these
      // synthetic shells the streamed answer (and its message) would be
      // dropped entirely by buildMessagesForSession(). A later real
      // part.updated/message.updated with the same ids merges/overrides them.
      if (!msgInfo.has(mid)) {
        msgInfo.set(mid, {
          id: mid,
          sessionID: sid,
          role: "assistant",
          time: { created: toMsTimestamp(r?.t) ?? Date.now() },
        })
      }
      if (!msgParts.has(mid)) msgParts.set(mid, [])
      const parts = msgParts.get(mid)
      if (!parts.some((part) => part?.id === bucketId)) {
        parts.push({
          id: bucketId,
          messageID: mid,
          sessionID: sid,
          // The delta protocol does not carry the part type (reasoning deltas
          // also use field="text"); default to text and let a real snapshot
          // correct it.
          type: "text",
          text: "",
        })
      }
      return
    }
  }

  function finish() {
    return { sessions, sessionParent, sessionAgent, children, msgInfo, msgParts, partText, partDeltas, userTextByMsg, sysPrompts, inferenceByMessage, inferenceErrors }
  }

  return { ingest, finish }
}

function buildState(records) {
  const builder = createStateBuilder()
  for (const record of records) builder.ingest(record)
  return builder.finish()
}

function resolvePartField(part, mid, partText, partDeltas, field = "text") {
  const key = `${mid}:${part.id}`
  const completed = field === "text" ? partText.get(key) : undefined
  if (typeof completed === "string" && completed) return completed

  const snapshot = typeof part?.[field] === "string" ? part[field] : ""
  const streamed = partDeltas.get(`${key}:${field}`) || ""
  if (!streamed) return snapshot
  if (!snapshot) return streamed
  if (snapshot === streamed || snapshot.includes(streamed)) return snapshot
  if (streamed.includes(snapshot)) return streamed
  return streamed.length >= snapshot.length ? streamed : snapshot
}

function collectTextPartContent(parts, mid, partText, partDeltas) {
  const buf = []
  for (const p of parts || []) {
    if ((p?.type || "").toLowerCase() !== "text") continue
    const out = resolvePartField(p, mid, partText, partDeltas)
    if (out) buf.push(out)
  }
  return buf.join("")
}

// Deltas without `partID` are accumulated in a synthetic `delta-<field>` part.
// When OpenCode later flushes the real part snapshot, it carries the same text
// already completed; keeping both would duplicate the answer in the transcript.
function isSyntheticDeltaPart(part) {
  return typeof part?.id === "string" && part.id.startsWith("delta-")
}

// Compare the streamed bucket with real `text` snapshots by content instead of
// assuming a snapshot always supersedes it: a partially published snapshot (or
// a reasoning-only snapshot, which cannot carry the answer) must not truncate
// the streamed answer.
function preferRealParts(parts, mid, partText, partDeltas) {
  const list = parts || []
  const syntheticParts = list.filter(isSyntheticDeltaPart)
  if (!syntheticParts.length) return list
  const realTextParts = list.filter((part) => !isSyntheticDeltaPart(part)
    && (part?.type || "").toLowerCase() === "text")
  if (!realTextParts.length) return list

  const dropped = new Set()
  for (const synthetic of syntheticParts) {
    const streamed = resolvePartField(synthetic, mid, partText, partDeltas)
    if (!streamed) { dropped.add(synthetic); continue }
    for (const real of realTextParts) {
      const snapshot = resolvePartField(real, mid, partText, partDeltas)
      if (!snapshot) continue
      // Snapshot already completed (or contains) the stream: the bucket is a
      // duplicate. Stream longer than the snapshot: the snapshot is stale, so
      // drop it and keep the complete stream.
      if (snapshot.includes(streamed)) dropped.add(synthetic)
      else if (streamed.includes(snapshot)) dropped.add(real)
    }
  }
  return dropped.size ? list.filter((part) => !dropped.has(part)) : list
}

// 上游是否真的给了 usage。全 0 的 token 对象（TUI 之外的部分版本、以及 CLI
// 退出时丢失 message.updated 后由占位逻辑补出来的空对象）不能当成"用量为 0"，
// 否则界面会把"未提供"显示成有效的 0。
function hasReportedTokenUsage(tokens) {
  if (!tokens || typeof tokens !== "object") return false
  const values = [tokens.input, tokens.output, tokens.reasoning, tokens.total, tokens.cache?.read, tokens.cache?.write]
  return values.some((value) => Number(value) > 0)
}

// CLI 模式可能丢掉带 tokens 的 message.updated，但 step-finish part 里带着同一份
// usage。把它作为 message 级 usage 的兜底来源。
function usageFromStepFinishParts(parts) {
  let found = false
  const sum = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  for (const p of parts || []) {
    if ((p?.type || "").toLowerCase() !== "step-finish") continue
    const t = p?.tokens
    if (!t || typeof t !== "object") continue
    found = true
    sum.input += Number(t.input || 0) || 0
    sum.output += Number(t.output || 0) || 0
    sum.reasoning += Number(t.reasoning || 0) || 0
    sum.cache.read += Number(t.cache?.read || 0) || 0
    sum.cache.write += Number(t.cache?.write || 0) || 0
  }
  if (!found || !hasReportedTokenUsage(sum)) return undefined
  return sum
}

function buildMessagesForSession(state, sid) {
  const { msgInfo, msgParts, partText, partDeltas, userTextByMsg } = state
  const messages = []

  for (const [mid, info] of msgInfo.entries()) {
    if (info?.sessionID !== sid) continue
    const role = info?.role
    const created = info?.time?.created
    const completed = info?.time?.completed
    const rawParts = preferRealParts(msgParts.get(mid) || [], mid, partText, partDeltas)

    let content = ""
    if (role === "user") {
      // chat.message runs before slash-command expansion, while the later text
      // part may contain the expanded routing prompt instead of what the user
      // typed. Its message id comes from output.message.id on current OpenCode.
      content = userTextByMsg.get(mid) || ""
      if (!content) content = collectTextPartContent(rawParts, mid, partText, partDeltas)
      if (!content && typeof info?.system === "string") content = info.system
    } else {
      content = collectTextPartContent(rawParts, mid, partText, partDeltas)
    }

    const tool_calls = []
    for (const p of rawParts) {
      if ((p?.type || "").toLowerCase() !== "tool") continue
      const callID = p?.callID || p?.callId || p?.id
      const tool = p?.tool
      const st = p?.state || {}
      const state = st?.status || st?.state || ""
      const args = st?.input
      tool_calls.push({
        id: callID,
        type: "function",
        function: { name: tool, arguments: typeof args === "string" ? args : JSON.stringify(args || {}) },
        state,
        ...(st.time ? { timing: { started_at: toMsTimestamp(st.time.start), completed_at: toMsTimestamp(st.time.end) } } : {}),
        output: st?.output,
      })
    }

    const tokens = hasReportedTokenUsage(info?.tokens)
      ? info.tokens
      : usageFromStepFinishParts(rawParts)
    const u = tokens
      ? {
          input: tokens.input,
          output: tokens.output,
          reasoning: tokens.reasoning,
          cache: tokens.cache,
          total: usageTotalsFromTokens(tokens).total,
        }
      : undefined

    // Preserve the raw part structure so downstream can distinguish
    //   text / reasoning / tool / patch / step-start / step-finish / compaction
    // and so compaction-trigger user messages (which carry only a "compaction"
    // part with no text) are not silently dropped. messageID/sessionID on each
    // part are redundant with the enclosing message — strip them.
    const partsOut = rawParts.length
      ? rawParts.map((p) => {
          const { messageID: _mid, sessionID: _sid, ...rest } = p || {}
          // For text and reasoning parts, preserve deltas when interruption
          // prevents OpenCode from emitting a final part snapshot.
          const partType = (rest?.type || "").toLowerCase()
          if (partType === "text" || partType === "reasoning") {
            const resolvedText = resolvePartField(rest, mid, partText, partDeltas)
            if (resolvedText) rest.text = resolvedText
          }
          return rest
        })
      : undefined

    const m = {
      role,
      content,
      messageID: mid,
      parts: partsOut,
      tool_calls: tool_calls.length ? tool_calls : undefined,
      usage: u,
      timestamp: created != null ? new Date(created).toISOString() : undefined,
      timeInfo: { created, completed },
      agent: info?.agent,
      modelID: info?.modelID,
      providerID: info?.providerID,
      cost: info?.cost,
      // Compaction signal lives here:
      //   mode === "compaction" + summary === true  →  this is a compaction-summary
      //   message and the prior context should be folded behind it.
      mode: info?.mode,
      // opencode overloads `info.summary`:
      //   - boolean `true`  → compaction marker we want
      //   - object `{diffs: [...]}` → per-turn file-diff summary (can be ~80KB);
      //     not needed for prompt rendering, and shipping it would balloon the
      //     upload payload, so drop it. If we ever want a diff-aware trace view
      //     it should go through its own channel.
      summary: info?.summary === true ? true : undefined,
      finish: info?.finish,
      ...(['llm', 'user'].includes(info?.trace_kind) ? { trace_kind: info.trace_kind } : {}),
      ...(info?.error ? { status: 'error', error_summary: typeof info.error === 'string' ? info.error : info.error.message || info.error.data?.message || 'Model request failed' } : {}),
      variant: info?.variant,
    }
    const inference = state.inferenceByMessage?.get(JSON.stringify([sid, mid]))
    if (role === "assistant" && inference?.requestIds.size === 1) {
      m.trace_kind = "llm"
      m.inference_request_id = [...inference.requestIds][0]
      m.inference_session_id = sid
      m.inference_attempts = [...inference.attempts.values()].sort((a, b) =>
        (toMsTimestamp(a.started_at) || 0) - (toMsTimestamp(b.started_at) || 0) || String(a.call_id).localeCompare(String(b.call_id)))
      const callIds = [...new Set(m.inference_attempts.map(attempt => attempt.call_id).filter(Boolean))]
      if (callIds.length) m.inference_call_ids = callIds
      const upstreamIds = [...new Map(m.inference_attempts
        .filter(attempt => attempt.call_id && attempt.upstream_request_id)
        .map(attempt => [`${attempt.call_id}\u0000${attempt.upstream_request_id}`, {
          call_id: attempt.call_id,
          request_id: attempt.upstream_request_id,
          source: attempt.upstream_request_id_source || 'model-response-header',
        }])).values()]
      if (upstreamIds.length) m.inference_upstream_request_ids = upstreamIds
      if (!m.error_summary && !m.content && !m.tool_calls?.length) {
        const errors = callIds.map(id => state.inferenceErrors?.get(JSON.stringify([sid, id]))).filter(Boolean)
        if (errors.length === 1) { m.status = 'error'; m.error_summary = errors[0] }
      }
    }
    messages.push(m)
  }

  messages.sort((a, b) => (toMsTimestamp(a.timeInfo?.created) || 0) - (toMsTimestamp(b.timeInfo?.created) || 0))
  return messages
}

function inferenceText(value) {
  return typeof value === 'string' && value.length <= 512 && value && !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined
}

const inferenceHash = value => createHash('sha256').update(value).digest('hex')
const inferenceIdentity = (sid, mid) => 'oc_' + inferenceHash(JSON.stringify([sid, mid])).slice(0, 32)

function applyInferenceGatewayRecords(state, directory) {
  const transportProofs = new Map()
  const provenMessages = new Set()
  for (const [key, inference] of state.inferenceByMessage) {
    const [sid, mid] = JSON.parse(key)
    const info = state.msgInfo.get(mid)
    const expected = inferenceIdentity(sid, mid)
    if (info?.role !== 'assistant' || info.sessionID !== sid || inference.requestIds.size !== 1 || !inference.requestIds.has(expected)) continue
    for (const attempt of inference.attempts.values()) {
      if (attempt.call_id) provenMessages.add(JSON.stringify([sid, attempt.call_id]))
      if (!attempt.transport_request_id || !attempt.attempt_id || attempt.request_id !== expected) continue
      const proofKey = JSON.stringify([sid, attempt.transport_request_id, attempt.attempt_id])
      const owners = transportProofs.get(proofKey) || new Set()
      owners.add(mid)
      transportProofs.set(proofKey, owners)
    }
  }
  state.inferenceUnassigned = new Map()
  for (const sid of state.sessions.keys()) {
    const folder = path.join(directory, inferenceHash(sid))
    let files
    try { files = fs.readdirSync(folder, { withFileTypes: true }) } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      continue
    }
    for (const file of files) {
      if (!file.isFile() || !/^[a-f0-9-]{36}\.json$/i.test(file.name)) continue
      let call
      try { call = JSON.parse(fs.readFileSync(path.join(folder, file.name), 'utf8')) } catch { continue }
      if (call?.agent !== 'opencode' || call.session_id !== sid || toMsTimestamp(call.started_at) === null ||
        file.name !== call.call_id + '.json' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(call.call_id)) continue
      const attemptId = inferenceText(call.attempt_id)
      const transportRequestId = inferenceText(call.request_id)
      const owners = !call.message_id && transportProofs.get(JSON.stringify([sid, transportRequestId, attemptId]))
      const lateMessageId = owners?.size === 1 ? [...owners][0] : undefined
      const mid = inferenceText(call.message_id) || lateMessageId
      const info = state.msgInfo.get(mid)
      const expected = inferenceIdentity(sid, mid)
      const upstreamRequestId = inferenceText(call.upstream_request_id)
      const metadata = {
        call_id: call.call_id, started_at: call.started_at, completed_at: toMsTimestamp(call.completed_at) === null ? undefined : call.completed_at,
        status_code: Number.isInteger(call.status_code) ? call.status_code : undefined,
        state: inferenceText(call.state), error_type: inferenceText(call.error_type),
        ...(upstreamRequestId && { upstream_request_id: upstreamRequestId, upstream_request_id_source: 'model-response-header' }),
      }
      if (info?.role === 'assistant' && info.sessionID === sid && attemptId && (transportRequestId === expected || lateMessageId)) {
        const key = JSON.stringify([sid, mid])
        const current = state.inferenceByMessage.get(key) || { requestIds: new Set(), attempts: new Map() }
        current.requestIds.add(expected)
        const previous = current.attempts.get(attemptId)
        const attemptKey = previous?.call_id && previous.call_id !== call.call_id ? attemptId + ':' + call.call_id : attemptId
        current.attempts.set(attemptKey, { ...current.attempts.get(attemptKey), ...metadata,
          request_id: expected, ...(lateMessageId && { transport_request_id: transportRequestId }), attempt_id: attemptId })
        state.inferenceByMessage.set(key, current)
      } else if (!provenMessages.has(JSON.stringify([sid, call.call_id]))) {
        const unassigned = state.inferenceUnassigned.get(sid) || []
        unassigned.push({ ...metadata, request_id: transportRequestId, attempt_id: attemptId, reason: 'missing_message_anchor' })
        state.inferenceUnassigned.set(sid, unassigned)
      }
    }
  }
}

function mergeGraph(state, rootSid) {
  const { children, sessionAgent, sysPrompts } = state
  const merged = []
  const stack = [rootSid]
  const seen = new Set()
  while (stack.length) {
    const sid = stack.pop()
    if (!sid || seen.has(sid)) continue
    seen.add(sid)
    const unassigned = state.inferenceUnassigned?.get(sid)
    for (const call of unassigned || []) merged.push({ role: 'system', content: '', inference_session_id: sid,
      timeInfo: { created: toMsTimestamp(call.started_at) }, inference_unassigned_calls: [call],
      ...(sid !== rootSid && { subagent_session_id: sid }) })

    const sysEntries = sysPrompts.get(sid)?.captures ?? []
    const sysMessages = sysEntries.map(entry => ({
      role: "system",
      content: entry.content,
      trace_id: rootSid,
      timeInfo: { created: entry.capturedAt },
      system_prompt_sha256: entry.sha256,
      system_prompt_length: entry.length,
      system_prompt_modelID: entry.modelID,
      system_prompt_providerID: entry.providerID,
      ...(sid !== rootSid && { subagent_name: sessionAgent.get(sid) || sid, subagent_session_id: sid }),
    })).sort((a, b) => a.timeInfo.created - b.timeInfo.created)

    const msgs = buildMessagesForSession(state, sid).map((m) => ({ ...m, trace_id: rootSid }))
    if (sid === rootSid) {
      merged.push(...sysMessages, ...msgs)
    } else {
      const name = sessionAgent.get(sid) || sid
      merged.push(...sysMessages)
      for (const m of msgs) {
        if (m.role === "user") merged.push({ ...m, role: "opencode", subagent_name: name, subagent_session_id: sid })
        else merged.push({ ...m, role: "subagent", subagent_name: name, subagent_session_id: sid })
      }
    }

    const next = children.get(sid)
    if (next) for (const c of Array.from(next)) stack.push(c)
  }
  return merged
}

export {
  applyInferenceGatewayRecords, createStateBuilder, mergeGraph, listJsonlFiles, extractTaskChildSessionId };
