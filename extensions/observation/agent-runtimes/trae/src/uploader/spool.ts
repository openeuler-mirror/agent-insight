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

import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { randomUUID } from 'node:crypto'

export interface SpoolEvent {
  t: string; kind: string; sessionID: string
  trace_id?: string; parent_id?: string; payload: any; __sourceFile?: string
  agent_id?: string; agent_type?: string
  // AC8: Skill 调用相关字段
  skill_name?: string; skill_version?: string; trigger_mode?: string
  // AC18: MCP 调用相关字段
  mcp_server_name?: string; mcp_tool_name?: string
  // AC16: 模型切换相关
  model_name?: string; provider?: string
}

export interface CheckpointState {
  [sessionId: string]: { signature: string; uploadedAt: string }
}

export interface SessionState {
  start: SpoolEvent | null
  prompts: SpoolEvent[]
  ends: SpoolEvent[]
  tools: SpoolEvent[]
  llms: SpoolEvent[]
  subagentOf: string
  subSessions: string[]
  modelSequence: string[]
  // AC8: Skill 调用集合
  skills: SpoolEvent[]
  // AC18: MCP 调用集合
  mcps: SpoolEvent[]
  // AC7: 多层嵌套支持
  idleAt: number
  events: SpoolEvent[]
}

interface ReadFile {
  inode: number
  size: number
  offset: number
  events: SpoolEvent[]
}

interface SpoolBatch {
  rootId?: string
  sessions: Map<string, SessionState>
  confirm?: () => Promise<void>
}

interface ManagedFile {
  file: string
  info: fs.Stats
  acknowledge: boolean
}

interface SessionIdentity {
  id: string
  parentId: string
}

type ManagedSession = ManagedFile & SessionIdentity

const legacyMacTime = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.3NZ$/
const managedFile = /^[a-f0-9]{64}\.jsonl$/
const maxLegacyLineBytes = 256 * 1024
const ackPath = (file: string) => file.slice(0, -'.jsonl'.length) + '.ack'

function observedParent(event: SpoolEvent): string | undefined {
  if (event.kind === 'agent.session.start' || event.kind === 'agent.subagent.start' || event.kind === 'agent.subagent.end') {
    const parent = event.payload?.parent_session_id || event.parent_id
    return typeof parent === 'string' ? parent : undefined
  }
}

export class SpoolReader {
  private spoolDir: string
  private recent = new Map<string, ReadFile>()
  private managedIdentities = new Map<string, { inode: number; size: number; identity?: SessionIdentity }>()
  private legacy = new Map<string, ReadFile>()
  private legacySessions = new Map<string, SessionState>()

  constructor(spoolDir?: string) {
    this.spoolDir = spoolDir || path.join(os.homedir(), '.agent-insight', 'otel_data', 'trae')
  }

  getSpoolDir(): string { return this.spoolDir }

  listJsonlFiles(): string[] {
    const out: string[] = []
    try {
      if (!fs.existsSync(this.spoolDir)) return out
      const walkDir = (dir: string) => {
        try {
          const entries = fs.readdirSync(dir, { withFileTypes: true })
          for (const e of entries) {
            const fullPath = path.join(dir, e.name)
            if (e.name.startsWith('_debug')) continue
            if (e.isDirectory()) walkDir(fullPath)
            else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(fullPath)
          }
        } catch {}
      }
      walkDir(this.spoolDir)
    } catch {}
    out.sort()
    return out
  }

  async readNewEvents(file: string, offset: number, end: number) {
    const events: SpoolEvent[] = []
    let next = offset
    let line: Buffer = Buffer.alloc(0)
    let tooLarge = false
    if (offset >= end) return { events, offset: next }
    const input = fs.createReadStream(file, { start: offset, end: end - 1, highWaterMark: 32 * 1024 })
    for await (const chunk of input) {
      const data = chunk as Buffer
      let start = 0
      for (let i = data.indexOf(10, start); i >= 0; i = data.indexOf(10, start)) {
        const part = data.subarray(start, i)
        if (!tooLarge && line.length + part.length <= maxLegacyLineBytes) {
          try {
            const event = JSON.parse(Buffer.concat([line, part]).toString('utf8')) as SpoolEvent
            if (typeof event.sessionID === 'string' && typeof event.t === 'string' && typeof event.kind === 'string') {
              event.t = event.t.replace(legacyMacTime, '$1.000Z')
              if (Number.isFinite(Date.parse(event.t))) events.push(event)
            }
          } catch { /* An invalid line does not block later events. */ }
        }
        next += i - start + 1 + line.length
        start = i + 1
        line = Buffer.alloc(0)
        tooLarge = false
      }
      const part = data.subarray(start)
      if (!tooLarge && line.length + part.length <= maxLegacyLineBytes) {
        line = Buffer.concat([line, part])
      } else {
        next += line.length + part.length
        line = Buffer.alloc(0)
        tooLarge = true
      }
    }
    return { events, offset: next }
  }

  private async readFile(file: string, info: fs.Stats, cache: Map<string, ReadFile>) {
    let previous = cache.get(file)
    if (previous && (previous.inode !== info.ino || previous.size > info.size)) previous = undefined
    if (previous && previous.size === info.size) return previous
    const added = await this.readNewEvents(file, previous?.offset ?? 0, info.size)
    const next = { inode: info.ino, size: info.size, offset: added.offset,
      events: previous ? previous.events.concat(added.events) : added.events }
    cache.delete(file)
    cache.set(file, next)
    return next
  }

  private async receipt(file: string, inode: number, bytes: number) {
    try {
      return (await fs.promises.readFile(file, 'utf8')) === inode + ':' + bytes
    } catch {
      return false
    }
  }

  private async confirm(file: string, value: string) {
    const temporary = file + '.' + randomUUID() + '.tmp'
    try {
      await fs.promises.writeFile(temporary, value, { mode: 0o600, flag: 'wx' })
      await fs.promises.rename(temporary, file)
    } finally {
      await fs.promises.rm(temporary, { force: true })
    }
  }

  private async currentFile(file: string) {
    return fs.promises.stat(file).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.recent.delete(file)
    })
  }

  private async readManaged({ file, info }: ManagedFile) {
    try {
      const current = await this.currentFile(file)
      if (!current || current.ino !== info.ino || current.size < info.size) return
      const contents = await this.readFile(file, info, this.recent)
      if (this.recent.size > 2) this.recent.delete(this.recent.keys().next().value!)
      return contents
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.recent.delete(file)
    }
  }

  private async managedIdentity(snapshot: ManagedFile) {
    const { file, info } = snapshot
    const previous = this.managedIdentities.get(file)
    if (previous?.inode === info.ino && previous.size === info.size) return previous.identity
    const contents = await this.readManaged(snapshot)
    if (!contents) return
    const id = contents.events[0]?.sessionID
    const identity = id && contents.events.every(event => event.sessionID === id)
      ? { id, parentId: contents.events.reduce((parent, event) => observedParent(event) || parent, '') }
      : undefined
    this.managedIdentities.set(file, { inode: info.ino, size: info.size, identity })
    return identity
  }

  private async *managedBatches(files: string[]): AsyncGenerator<SpoolBatch> {
    const snapshots: ManagedFile[] = []
    for (const file of files) {
      const info = await this.currentFile(file)
      if (info) snapshots.push({ file, info, acknowledge: !(await this.receipt(ackPath(file), info.ino, info.size)) })
    }
    if (!snapshots.some(file => file.acknowledge)) return
    const known = new Map<string, ManagedSession>()
    for (const snapshot of snapshots) {
      const identity = await this.managedIdentity(snapshot)
      if (identity) known.set(identity.id, { ...snapshot, ...identity })
    }

    const groups = new Map<string, Map<string, ManagedSession>>()
    for (const session of known.values()) {
      const family = [session]
      const visited = new Set([session.id])
      let ancestor: ManagedSession | undefined = session
      while (ancestor?.parentId) {
        const parentId: string = ancestor.parentId
        ancestor = visited.has(parentId) ? undefined : known.get(parentId)
        if (ancestor) {
          visited.add(ancestor.id)
          family.push(ancestor)
        }
      }
      if (!ancestor) continue
      const group = groups.get(ancestor.id) ?? new Map<string, ManagedSession>()
      for (const member of family.reverse()) group.set(member.id, member)
      groups.set(ancestor.id, group)
    }

    for (const [rootId, members] of groups) {
      if (![...members.values()].some(member => member.acknowledge)) continue
      const events: SpoolEvent[] = []
      const receipts: ManagedSession[] = []
      let intact = true
      for (const member of members.values()) {
        const contents = await this.readManaged(member)
        if (!contents) {
          intact = false
          break
        }
        for (const event of contents.events) events.push(event)
        if (member.acknowledge && contents.offset === member.info.size) receipts.push(member)
      }
      if (!intact) continue
      const confirm = receipts.length ? async () => {
        for (const { file, info } of receipts) await this.confirm(ackPath(file), info.ino + ':' + info.size)
      } : undefined
      yield { rootId, sessions: this.buildSessionState(events), confirm }
    }
  }

  async *batches(): AsyncGenerator<SpoolBatch> {
    const files = this.listJsonlFiles()
    const available = new Set(files)
    let legacyChanged = false
    for (const cache of [this.recent, this.legacy, this.managedIdentities]) {
      for (const file of cache.keys()) {
        if (!available.has(file)) {
          cache.delete(file)
          if (cache === this.legacy) legacyChanged = true
        }
      }
    }
    const prefix = path.join(this.spoolDir, 'queue')
    for (const file of files.filter(file => path.dirname(file) !== prefix || !managedFile.test(path.basename(file)))) {
      try {
        const info = await fs.promises.stat(file)
        const previous = this.legacy.get(file)
        if ((await this.readFile(file, info, this.legacy)) !== previous) legacyChanged = true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        if (this.legacy.delete(file)) legacyChanged = true
      }
    }
    if (legacyChanged) {
      this.legacySessions = this.buildSessionState([...this.legacy.values()].flatMap(file => file.events))
    }
    if (this.legacySessions.size) yield { sessions: this.legacySessions }
    yield* this.managedBatches(files.filter(file => path.dirname(file) === prefix && managedFile.test(path.basename(file))))
  }

  buildSessionState(events: SpoolEvent[]): Map<string, SessionState> {
    const sessions = new Map<string, SessionState>()
    for (const ev of events) {
      const sid = ev.sessionID
      if (!sid) continue
      if (!sessions.has(sid)) {
        sessions.set(sid, { start: null, prompts: [], ends: [], tools: [], llms: [], subagentOf: '', subSessions: [], modelSequence: [], skills: [], mcps: [], idleAt: 0, events: [] })
      }
      const state = sessions.get(sid)!
      // AC7: 记录所有事件用于会话完成检测
      state.events.push(ev)

      state.subagentOf = observedParent(ev) || state.subagentOf
      if (ev.kind === 'agent.session.start' || ev.kind === 'agent.subagent.start') state.start = ev
      else if (ev.kind === 'agent.prompt') state.prompts.push(ev)
      else if (ev.kind === 'agent.response') state.ends.push(ev)
      else if (ev.kind === 'tool.call.start' || ev.kind === 'tool.call.end') state.tools.push(ev)
      else if (ev.kind === 'llm.call') {
        state.llms.push(ev)
        if (ev.payload?.model && !state.modelSequence.includes(ev.payload.model)) {
          state.modelSequence.push(ev.payload.model)
        }
      }
      // AC8: Skill 调用事件
      else if (ev.kind === 'skill.call.start' || ev.kind === 'skill.call.end') state.skills.push(ev)
      // AC18: MCP 调用事件
      else if (ev.kind === 'mcp.call.start' || ev.kind === 'mcp.call.end') state.mcps.push(ev)
      // AC5: 会话空闲事件（用于检测轮次完成）
      else if (ev.kind === 'agent.session.idle') {
        const ts = new Date(ev.t).getTime()
        if (ts > state.idleAt) state.idleAt = ts
      }
    }
    for (const [sid, state] of sessions) {
      if (state.subagentOf && sessions.has(state.subagentOf)) {
        const parent = sessions.get(state.subagentOf)!
        if (!parent.subSessions.includes(sid)) {
          parent.subSessions.push(sid)
        }
      }
    }
    return sessions
  }
}
