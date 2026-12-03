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
import type { SpoolReader, SpoolEvent, CheckpointState } from './spool'
import type { TraeConfig } from '../extension'
import { legacyUploadUrl, nativeConnection } from '../connection'

export interface UploadResult { ok: boolean; status: number; body: string }

export class UploadEngine {
  private spoolReader: SpoolReader
  private log: (msg: string) => void
  private config: TraeConfig
  private checkpointFile: string
  private consecutiveFailures = 0
  private disposed = false
  private flushing?: Promise<void>
  private maxBackoffMs = 300000
  // AC17: 内容截断长度
  private maxContentLength = 2000

  constructor(spoolReader: SpoolReader, log: (msg: string) => void, private readonly getConfig: () => TraeConfig) {
    this.spoolReader = spoolReader
    this.log = log
    this.config = getConfig()
    this.checkpointFile = path.join(spoolReader.getSpoolDir(), '.upload-checkpoints.json')
    const maxContentLength = Number(process.env.AGENT_INSIGHT_TRAE_MAX_CONTENT_LENGTH ?? 2000)
    if (Number.isSafeInteger(maxContentLength) && maxContentLength >= 3) this.maxContentLength = maxContentLength
  }

  private loadCheckpoint(): CheckpointState {
    const checkpoint = Object.create(null) as CheckpointState
    try { return Object.assign(checkpoint, JSON.parse(fs.readFileSync(this.checkpointFile, 'utf8'))) }
    catch { return checkpoint }
  }

  private saveCheckpoint(state: CheckpointState) {
    try { fs.mkdirSync(path.dirname(this.checkpointFile), { recursive: true }); fs.writeFileSync(this.checkpointFile, JSON.stringify(state), { mode: 0o600 }) } catch {}
  }

  // AC17: 内容截断 - 超过 maxContentLength 的内容自动截断
  private truncateContent(content: string, maxLength?: number): string {
    const len = maxLength || this.maxContentLength
    if (!content || content.length <= len) return content
    return content.slice(0, len - 3) + '...'
  }

  // AC17: JSON 对象内容截断
  private truncateJsonContent(obj: any, maxLength?: number): any {
    if (!obj) return obj
    const len = maxLength || this.maxContentLength
    const keys = Object.keys(obj)
    for (const key of keys) {
      if (typeof obj[key] === 'string') {
        if (obj[key].length > len) {
          obj[key] = this.truncateContent(obj[key], len)
        }
      } else if (typeof obj[key] === 'object' && obj[key] !== null) {
        this.truncateJsonContent(obj[key], len)
      }
    }
    return obj
  }

  /**
   * Build a content signature for checkpoint comparison
   * Reference: opencode_uploader_client.js buildSignature
   *
   * The signature includes:
   * - interactionCount: number of interactions
   * - finalResultLength: length of final result
   * - lastTs: timestamp of last event
   * - traceCompletedAt: completion timestamp (if completed)
   * - completed: whether session is completed
   * - toolCallCount: number of tool calls (monotonic counter for tool loops)
   * - tokens: total tokens (monotonic counter)
   * - recordCount: total event count (monotonic counter)
   */
  private buildSignature(events: SpoolEvent[], state?: any): string {
    const allPrompts = (state?.prompts && state.prompts.length > 0)
      ? state.prompts : events.filter(e => e.kind === 'agent.prompt')
    const allEnds = (state?.ends && state.ends.length > 0)
      ? state.ends : events.filter(e => e.kind === 'agent.response')
    const toolCalls = events.filter(e => e.kind === 'tool.call.start')
    const llmCalls = events.filter(e => e.kind === 'llm.call')

    const interactionCount = allPrompts.length + allEnds.length
    const lastEnd = allEnds[allEnds.length - 1]
    const finalResultLength = lastEnd ? (String(lastEnd.payload?.finalResult || '').length) : 0

    let lastTs = 0
    for (const e of events) {
      const t = new Date(e.t).getTime()
      if (t > lastTs) lastTs = t
    }

    const isCompleted = allEnds.length > 0 && this.isRoundCompleted(state, lastEnd, lastTs)
    const traceCompletedAt = isCompleted ? new Date(lastTs).toISOString() : ''

    const toolCallCount = toolCalls.length
    let tokens = 0
    for (const lc of llmCalls) {
      tokens += lc.payload?.tokens || lc.payload?.totalTokens || 0
    }
    const recordCount = events.length

    const base = [interactionCount, finalResultLength, lastTs, traceCompletedAt, isCompleted ? '1' : '0']
    // For completed sessions, use only base signature to avoid re-uploading
    if (isCompleted) return base.join('|')
    // For in-progress sessions, add monotonic counters to detect tool loops
    return [...base, toolCallCount, tokens, recordCount].join('|')
  }

  /**
   * Check if a round is completed (has final result and idle time after last activity)
   * Reference: opencode_uploader_client.js isRoundCompleted
   */
  private isRoundCompleted(state: any, lastEnd: SpoolEvent, lastTs: number): boolean {
    const finalResult = lastEnd?.payload?.finalResult
    if (!finalResult) return false

    // Check for explicit session.stop event (AC5 completion marker)
    const hasStopEvent = state?.events?.some((e: SpoolEvent) => e.kind === 'agent.session.stop')
    if (hasStopEvent) return true

    // Check for idle event
    if (state?.idleAt && state.idleAt > 0) {
      const idleMs = state.idleAt
      const tolerance = 2000
      return idleMs + tolerance >= lastTs
    }

    return false
  }

  /** Language-aware token estimation */
  private estimateTokens(text: string): number {
    if (!text) return 0
    const cjkCount = (text.match(/[\u3400-\u9fff]/g) || []).length
    const nonCjk = text.replace(/[\u3400-\u9fff]/g, '')
    const latinWordCount = (nonCjk.match(/[A-Za-z0-9_]+/g) || []).length
    const otherChars = nonCjk.replace(/[A-Za-z0-9_\s]/g, '').length
    return Math.max(1, Math.ceil(cjkCount * 1.2 + latinWordCount * 1.3 + otherChars * 0.5))
  }

  private tiktokenEncoder: any = null

  private countTokens(text: string): number {
    if (!text) return 0
    try {
      if (!this.tiktokenEncoder) {
        const { Tiktoken } = require('js-tiktoken/lite')
        const ranks = require('js-tiktoken/ranks/o200k_base')
        this.tiktokenEncoder = new Tiktoken(ranks.default ?? ranks)
      }
      return this.tiktokenEncoder.encode(text).length
    } catch {
      return this.estimateTokens(text)
    }
  }

  private buildPayload(sessionId: string, events: SpoolEvent[], state?: any): any {
    const startEvent = events.find(e => e.kind === 'agent.session.start' || e.kind === 'agent.subagent.start')
    // Multi-turn support: use arrays from SessionState, fall back to filtering events
    const allPrompts = (state?.prompts && state.prompts.length > 0)
      ? state.prompts : events.filter(e => e.kind === 'agent.prompt')
    const allEnds = (state?.ends && state.ends.length > 0)
      ? state.ends : events.filter(e => e.kind === 'agent.response')
    const firstPrompt = allPrompts[0] || null
    const lastEnd = allEnds[allEnds.length - 1] || null
    const toolCalls = events.filter(e => e.kind === 'tool.call.start')
    const toolResults = events.filter(e => e.kind === 'tool.call.end')
    const callsById = new Map(toolCalls.map(call => [call.trace_id, call]))
    const resultsById = new Map(toolResults.map(result => [result.trace_id, result]))
    const llmCalls = events.filter(e => e.kind === 'llm.call')
    let latency = 0
    if (startEvent && lastEnd) { const s = new Date(startEvent.t).getTime(); const e2 = new Date(lastEnd.t).getTime(); if (e2 > s) latency = e2 - s }

    // Build per-tool latencies from paired start/end events
    const toolLatencies: Record<string, number> = {}
    for (const ts of toolCalls) {
      const tId = ts.trace_id
      if (!tId) continue
      const te = resultsById.get(tId)
      if (te) {
        const start = new Date(ts.t).getTime()
        const end = new Date(te.t).getTime()
        if (end > start) toolLatencies[tId] = end - start
      }
    }
    // Build interactions for ALL turns (multi-turn support)
    const interactions: any[] = []
    const toolCallsForAssistant = toolCalls.map(ts => {
      const te = resultsById.get(ts.trace_id)
      const dur = te && ts.t ? toolLatencies[ts.trace_id || ''] : undefined
      return {
        id: ts.trace_id || '',
        type: 'function',
        function: {
          name: ts.payload?.toolName || te?.payload?.toolName || '',
          arguments: JSON.stringify(ts.payload?.toolInput || {}),
        },
        state: te?.payload?.error ? 'error' : 'success',
        output: te?.payload?.toolResponse || null,
        error: te?.payload?.error || null,
        duration_ms: dur || undefined,
        timing: { started_at: ts.t, completed_at: te?.t || ts.t },
      }
    })
    // Token estimation for ALL turns combined
    const firstLlm = llmCalls[0]?.payload
    const configModel = this.config?.modelName || ''
    const allPromptTexts = allPrompts.map((p: any) => p.payload?.query || '').filter(Boolean)
    const allResponseTexts = allEnds.map((e: any) => e.payload?.finalResult || '').filter(Boolean)
    // 输入侧还包含工具调用本身及其结果（工具结果会回填给模型作为后续推理上下文），
    // 与 LLM API 的 input token 计费口径一致；subagent 的工具由子会话单独统计，这里跳过。
    const toolContextTexts = toolResults
      .map((e: any) => {
        const start = callsById.get(e.trace_id)
        if (start?.payload?.subagentId) return ''
        const parts: string[] = []
        if (start?.payload?.toolInput) parts.push(JSON.stringify(start.payload.toolInput))
        if (e.payload?.toolResponse) parts.push(JSON.stringify(e.payload.toolResponse))
        return parts.join(' ')
      })
      .filter(Boolean)
    const combinedPrompt = allPromptTexts.join(' ')
    const combinedResponse = allResponseTexts.join(' ')
    const hasLlmData = llmCalls.length > 0 && (firstLlm?.tokens || firstLlm?.totalTokens)
    const inputEstimate = hasLlmData ? 0 : this.countTokens(combinedPrompt)
    const outputEstimate = hasLlmData ? 0 : this.countTokens(combinedResponse)
    const estimatedTokens = hasLlmData ? undefined : {
      input: inputEstimate,
      output: outputEstimate,
      total: inputEstimate + outputEstimate,
      estimated: true,
    }
    // 按轮次取 llm.call：第 i 轮（prompt[i]→end[i]）对应 llmCalls[i]，而不是全局复用第一条。
    // 多轮会话里每轮 token 不同，全局 firstLlm 会让所有轮次共享第一轮的 usage。
    const toolContextTokenCount = this.countTokens(toolContextTexts.join(' '))
    const turnUsage = (i: number) => {
      const llm = llmCalls[i]?.payload || firstLlm
      if (!llm) {
        const input = this.countTokens(allPrompts[i]?.payload?.query || '') + toolContextTokenCount
        const output = this.countTokens(allEnds[i]?.payload?.finalResult || '')
        return { input, output, total: input + output, estimated: true }
      }
      const promptTokens = llm.promptTokens || 0
      // 工具上下文（参数+结果）回填给模型作为输入，与计费口径一致；
      // llm.call 的 promptTokens 只估算用户 prompt，需补上工具部分
      return {
        input: promptTokens + toolContextTokenCount,
        output: llm.completionTokens || 0,
        total: promptTokens + toolContextTokenCount + (llm.completionTokens || 0),
      }
    }
    const turnModel = (i: number) => (llmCalls[i]?.payload || firstLlm)?.model || configModel || sessionAgent

    // Agent name for interactions
    const sessionAgent = startEvent?.agent_id || allPrompts.find((p: any) => p?.agent_id)?.agent_id || allEnds.find((e: any) => e?.agent_id)?.agent_id || 'solo_agent'

    // Build user+assistant pairs for each turn
    // Reference: opencode_uploader_client.js buildMessagesForSession
    const maxTurns = Math.max(allPrompts.length, allEnds.length)
    // subagent 用量累加（循环内填充，顶层汇总时并入主会话 tokens）
    let subagentInputTokens = 0
    let subagentOutputTokens = 0
    for (let i = 0; i < maxTurns; i++) {
      if (allPrompts[i]) {
        interactions.push({
          role: 'user',
          content: allPrompts[i].payload?.query || '',
          timeInfo: { created: new Date(allPrompts[i].t).getTime(), completed: new Date(allPrompts[i].t).getTime() },
          timestamp: allPrompts[i].t,
          agent: sessionAgent,
          agentName: sessionAgent,
          cwd: allPrompts[i].payload?.cwd || undefined,
        })
      }
      // 工具时间窗口：本轮 prompt ~ 本轮 end；无 end（中断轮）时延伸到下一轮 prompt 或最后事件
      const ttt = toolCallsForAssistant.filter(tc => {
        const ts = callsById.get(tc.id)
        if (!ts) return false
        const s2 = allPrompts[i]?.t || '0001-01-01'
        const e2 = allEnds[i]?.t || allPrompts[i + 1]?.t || '9999-12-31'
        return ts.t >= s2 && ts.t <= e2
      })

      if (allEnds[i]) {
        // Separate main agent tools from subagent tools
        const mainTools: any[] = []
        const subagentTools = new Map<string, { subagentId: string; subagentType: string; tools: any[] }>()
        for (const tc of ttt) {
          const ts = callsById.get(tc.id)
          const sai = ts?.payload?.subagentId
          if (sai) {
            if (!subagentTools.has(sai)) {
              subagentTools.set(sai, { subagentId: sai, subagentType: ts?.payload?.subagentType || '', tools: [] })
            }
            subagentTools.get(sai)!.tools.push(tc)
          } else {
            mainTools.push(tc)
          }
        }

        // Add synthetic TASK tool calls for each subagent (creates TASK spawn nodes)
        for (const [sai, sg] of subagentTools) {
          const childSessionId = `${sessionId}__${sg.subagentId}`
          mainTools.push({
            id: `task_${sai}`,
            type: 'function',
            function: { name: 'task', arguments: JSON.stringify({ subagent_type: sg.subagentType, description: sg.subagentId }) },
            state: 'success',
            output: JSON.stringify({ subagent_session_id: childSessionId }),
            timing: { started_at: sg.tools[0]?.timing?.started_at || allEnds[i].t, completed_at: sg.tools[sg.tools.length - 1]?.timing?.completed_at || allEnds[i].t },
            trace_split_parallel_task: true,
          })
        }

        interactions.push({
          role: 'assistant',
          content: allEnds[i].payload?.finalResult || '',
          timeInfo: { created: new Date(allPrompts[i]?.t || allEnds[i].t).getTime(), completed: new Date(allEnds[i].t).getTime() },
          timestamp: allEnds[i].t,
          parts: [{ type: 'text', text: allEnds[i].payload?.finalResult || '' }],
          agent: sessionAgent,
          agentName: sessionAgent,
          model: turnModel(i),
          usage: turnUsage(i),
          finish_reason: 'stop',
          tool_calls: mainTools.length > 0 ? mainTools : undefined,
          tool_call_count: ttt.length,
          tool_call_error_count: ttt.filter(t => t.state === 'error').length,
        })

        // Create subagent interactions (each becomes a child AGENT node)
        for (const [sai, sg] of subagentTools) {
          const childSessionId = `${sessionId}__${sg.subagentId}`
          // Estimate subagent token usage from tool INPUTS only.
          // tool outputs are raw tool data (file contents, search results), NOT
          // model-generated text — counting them as output tokens inflates the
          // session's token totals by orders of magnitude (observed 18k+ fake
          // tokens from a few Read calls). TRAE gives no per-subagent response
          // text, so output stays at the tiny protocol-overhead placeholder.
          let subInput = 0
          for (const tc of sg.tools) {
            subInput += this.countTokens(tc.function?.arguments || '')
            subInput += this.countTokens(tc.output ? JSON.stringify(tc.output) : '')
          }
          // +30 protocol overhead per tool message
          const protoOverhead = sg.tools.length * 30
          // 累加 subagent 用量到主会话顶层汇总：列表 TOKENS 列（顶层 tokens）
          // 与详情页树（递归累加子节点 usage）必须同口径，否则两处显示不一致
          subagentInputTokens += subInput + protoOverhead
          subagentOutputTokens += protoOverhead
          interactions.push({
            role: 'subagent',
            content: `Executed ${sg.tools.length} tool(s): ${sg.tools.map(t => t.function?.name).join(', ')}`,
            timeInfo: {
              created: new Date(sg.tools[0]?.timing?.started_at || allEnds[i].t).getTime(),
              completed: new Date(sg.tools[sg.tools.length - 1]?.timing?.completed_at || allEnds[i].t).getTime(),
            },
            timestamp: sg.tools[0]?.timing?.started_at || allEnds[i].t,
            parts: [{ type: 'text', text: `Executed ${sg.tools.length} tool(s): ${sg.tools.map(t => t.function?.name).join(', ')}` }],
            agent: sessionAgent,
            subagent_name: sg.subagentType,
            subagent_session_id: childSessionId,
            model: firstLlm?.model || configModel || sessionAgent,
            usage: { input: subInput + protoOverhead, output: protoOverhead, total: subInput + protoOverhead * 2, estimated: true },
            tool_calls: sg.tools,
            tool_call_count: sg.tools.length,
            tool_call_error_count: sg.tools.filter(t => t.state === 'error').length,
          })
        }
      } else if (ttt.length > 0) {
        // 中断轮兜底：无 response 但本轮有工具调用（对话中断/异常终止）时，
        // 合成"进行中"的 assistant turn 承载工具，避免工具信息丢失（此前 tools 只挂在有 end 的轮次）
        interactions.push({
          role: 'assistant',
          content: '',
          timeInfo: {
            created: new Date(allPrompts[i]?.t || ttt[0]?.timing?.started_at || Date.now()).getTime(),
            completed: new Date(ttt[ttt.length - 1]?.timing?.completed_at || Date.now()).getTime(),
          },
          timestamp: ttt[0]?.timing?.started_at || allPrompts[i]?.t,
          parts: [{ type: 'text', text: '' }],
          agent: sessionAgent,
          agentName: sessionAgent,
          model: turnModel(i),
          usage: turnUsage(i),
          finish_reason: 'interrupted',
          tool_calls: ttt,
          tool_call_count: ttt.length,
          tool_call_error_count: ttt.filter(t => t.state === 'error').length,
        })
      }
    }
    // Detect Skill calls from tool events
    const skillCalls = toolResults.filter(t => {
      const startMatch = callsById.get(t.trace_id)
      return (t.payload?.toolType === 'skill' ||
              t.payload?.toolName === 'Skill' ||
              startMatch?.payload?.toolName === 'Skill' ||
              (t.payload?.toolName && t.payload.toolName.startsWith('skill')))
    })

    // Track model sequence for model switching
    const modelSeq: string[] = []
    for (const lc of llmCalls) {
      const m = lc.payload?.model
      if (m && !modelSeq.includes(m)) modelSeq.push(m)
    }

    // Extract agent_id/agent_type from event metadata
    const allEvents_forMeta = [startEvent, ...allPrompts, ...allEnds].filter(Boolean)
    const agentId = allEvents_forMeta.find((e: any) => e?.agent_id)?.agent_id || startEvent?.agent_id || ''
    const agentType = allEvents_forMeta.find((e: any) => e?.agent_type)?.agent_type || startEvent?.agent_type || ''

    let totalInputTokens = 0
    let totalOutputTokens = 0
    for (const lc of llmCalls) {
      totalInputTokens += lc.payload?.promptTokens || 0
      totalOutputTokens += lc.payload?.completionTokens || 0
    }
    if (totalInputTokens === 0 && totalOutputTokens === 0 && estimatedTokens) {
      totalInputTokens = estimatedTokens.input || 0
      totalOutputTokens = estimatedTokens.output || 0
    }
    // 并入工具上下文（与 turnUsage 同口径）：llm.call 的 promptTokens 只估算用户 prompt
    totalInputTokens += toolContextTokenCount
    // 并入 subagent 用量：详情页树递归累加子节点，列表顶层必须同口径
    totalInputTokens += subagentInputTokens
    totalOutputTokens += subagentOutputTokens
    // tokens 必须与 input+output 同口径（全量累加），否则多轮会话（多条 llm.call）
    // 时 UI 列表的 TOKENS 列（取顶层 tokens）与详情（input+output）数值不一致
    const totalTokens = (totalInputTokens + totalOutputTokens) || (estimatedTokens?.total || 0)

    const skillNames = skillCalls.map(s => {
      const startEvent = callsById.get(s.trace_id)
      return s.payload?.skillName || startEvent?.payload?.skillName || ''
    }).filter(Boolean)

    // Use latest event time as timestamp so dashboard reflects last activity
    let latestTs = 0
    for (const e of events) { const t = new Date(e.t).getTime(); if (t > latestTs) latestTs = t }
    const activityTime = latestTs > 0 ? new Date(latestTs).toISOString() : new Date().toISOString()

    return {
      task_id: sessionId, query: combinedPrompt, framework: 'trae',
      agent_id: agentId, agent_type: agentType,
      agent: sessionAgent, agentName: sessionAgent,
      model: firstLlm?.model || configModel || '', tokens: totalTokens,
      input_tokens: totalInputTokens, output_tokens: totalOutputTokens,
      latency: latency / 1000, final_result: combinedResponse, timestamp: activityTime,
      completed: allEnds.length > 0,
      trace_completed_at: allEnds.length > 0 ? new Date().toISOString() : undefined,
      tool_call_count: toolCalls.length, tool_call_error_count: toolResults.filter(t => t.payload.error).length,
      llm_call_count: llmCalls.length, trace: { trace_id: sessionId },
      tool_latencies: toolLatencies,
      interactions,
      skill: skillNames[0] || undefined,
      skills: skillNames.length > 0 ? skillNames : undefined,
      parent_session_id: startEvent?.payload?.parent_session_id || startEvent?.parent_id || '',
      subagent: startEvent?.kind === 'agent.subagent.start',
      sub_sessions: [],
      skill_calls: skillCalls.map(s => {
        const startEvent_ = callsById.get(s.trace_id)
        return {
          skillName: s.payload?.skillName || startEvent_?.payload?.skillName || s.payload?.toolName || '',
          toolType: 'skill',
          error: !!s.payload?.error,
        }
      }),
      model_sequence: modelSeq,
      model_switched: modelSeq.length > 1,
      llm_details: llmCalls.map(l => ({
        model: l.payload?.model || '',
        provider: l.payload?.provider || '',
        promptTokens: l.payload?.promptTokens || 0,
        completionTokens: l.payload?.completionTokens || 0,
        latencyMs: l.payload?.latencyMs || 0,
      })),
      mcp_calls: toolResults.filter(t => t.payload?.toolType === 'mcp' || callsById.get(t.trace_id)?.payload?.toolType === 'mcp').map(t => {
        const startCall = callsById.get(t.trace_id)
        return {
          toolName: t.payload?.toolName || startCall?.payload?.toolName || '',
          serverName: t.payload?.mcpServerName || startCall?.payload?.mcpServerName || 'trae',
          params: startCall?.payload?.toolInput || null,
          latency: toolLatencies[t.trace_id || ''] || 0,
          error: !!t.payload?.error,
        }
      }),
    }

}
  private async postJson(url: string, apiKey: string, native: boolean, payload: any): Promise<UploadResult> {
    const body = JSON.stringify(payload)
    const timeoutMs = this.config.requestTimeoutMs
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(native ? { Authorization: 'Bearer ' + apiKey } : { 'x-witty-api-key': apiKey }),
        },
        body, signal: controller.signal, redirect: 'error',
      })
      const resBody = await res.text()
      return { ok: res.ok, status: res.status, body: resBody.slice(0, 1000) }
    } catch (err) {
      return { ok: false, status: 0, body: err instanceof Error ? err.message : String(err) }
    } finally {
      clearTimeout(timeout)
    }
  }

  uploadAll(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.flushing ??= this.flush().finally(() => { this.flushing = undefined })
    return this.flushing
  }

  private async flush() {
    this.config = this.getConfig()
    const { host, apiKey, endpoint, spoolDir, maxRetries, retryBaseDelayMs } = this.config
    const url = endpoint ? nativeConnection(endpoint, apiKey)?.endpoint : host && legacyUploadUrl(host)
    if (!url || !apiKey || !this.config.enabled) return
    if (endpoint && (!spoolDir || path.resolve(spoolDir) !== path.resolve(this.spoolReader.getSpoolDir()))) return
    const checkpoint = this.loadCheckpoint()
    let changed = false
    try {
      for await (const { sessions, confirm } of this.spoolReader.batches()) {
        let accepted = true
        for (const [sessionId, state] of sessions) {
          if (this.disposed) return
          if (!state.prompts.length && !state.ends.length) {
            accepted = false
            continue
          }
          const events = [state.start, ...state.prompts, ...state.tools, ...state.ends, ...state.llms]
            .filter((event): event is SpoolEvent => event !== null)
          const signature = this.buildSignature(events, state)
          if (checkpoint[sessionId]?.signature === signature) continue

          const payload = this.buildPayload(sessionId, events, state)
          if (state.subSessions.length) payload.sub_sessions = state.subSessions
          if (state.modelSequence.length) {
            payload.model_sequence = state.modelSequence
            payload.model_switched = state.modelSequence.length > 1
          }
          let uploaded = false
          let status = 0
          for (let attempt = 0; attempt < Math.max(1, maxRetries) && !this.disposed; attempt++) {
            if (attempt) {
              const backoff = retryBaseDelayMs * 2 ** (attempt - 1 + Math.min(this.consecutiveFailures, 10))
              const delay = Math.min(backoff, this.maxBackoffMs)
              await new Promise(resolve => setTimeout(resolve, delay + Math.random() * delay * 0.1))
              if (this.disposed) return
            }
            const result = await this.postJson(url, apiKey, Boolean(endpoint), payload)
            uploaded = result.ok
            status = result.status
            if (uploaded) break
            if (status >= 400 && status < 500 && status !== 408 && status !== 429) break
          }
          if (!uploaded) {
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
        for (const id of Object.keys(checkpoint)) {
          if (Date.parse(checkpoint[id].uploadedAt) < keepAfter) delete checkpoint[id]
        }
        this.saveCheckpoint(checkpoint)
      }
    }
  }

  dispose() {
    this.disposed = true
    this.log('UploadEngine disposed')
  }
}
