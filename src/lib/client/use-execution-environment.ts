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

'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '@/lib/client/api'
import { safeUUID } from '@/lib/safe-uuid'
import type { EnvironmentTask } from '../../../packages/benchmark-protocol/environment.cjs'

export type EnvironmentSelection = {
  datasetId: string | null
  clientId: string
  platform: string
  agent: string
  model: string
  agentOptions?: Record<string, unknown>
  caseIds: string[]
  mode: 'generate' | 'skill-ab' | 'trigger'
  timeoutSeconds: number
  concurrency: number
  /** Harbor 可靠性评测：检查客户端扰动组件与平台目录版本一致。 */
  reliability?: boolean
}
const delay = (signal: AbortSignal, ms = 2000) => new Promise<void>((resolve, reject) => {
  const done = () => { signal.removeEventListener('abort', cancel); resolve() }
  const timer = window.setTimeout(done, ms)
  const cancel = () => { window.clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')) }
  signal.addEventListener('abort', cancel, { once: true })
  if (signal.aborted) cancel()
})
async function readTask(response: Response, allowSkip = false): Promise<EnvironmentTask> {
  const value = await response.json().catch(() => ({}))
  if (response.ok && allowSkip && value.state === 'skipped') return { taskId: '', contextDigest: '', state: 'ready', message: '', issues: [] }
  if (!response.ok) throw Object.assign(new Error(typeof value.error === 'string' ? value.error : value.error?.message || '运行环境检查失败，请再次点击“下一步”。'), { status: response.status })
  if (!value.taskId || !['checking', 'preparing', 'needs_action', 'failed', 'ready'].includes(value.state)) throw new Error('环境准备响应不完整，请更新客户端后重试。')
  return value
}
/** Retransmit transport failures with the same request ID so a lost response cannot create a second check. */
async function requestPreparation(url: string, options: RequestInit & { signal: AbortSignal }, allowSkip = false) {
  for (const backoff of [1000, 2000]) {
    let response: Response | undefined
    try { response = await apiFetch(url, options) } catch (error) {
      if (options.signal.aborted) throw error
    }
    if (response && ![429, 500, 502, 503, 504].includes(response.status)) return readTask(response, allowSkip)
    await response?.body?.cancel().catch(() => {})
    await delay(options.signal, backoff)
  }
  return readTask(await apiFetch(url, options), allowSkip)
}
export function useExecutionEnvironment(user: string, selection: EnvironmentSelection | { sourceExperimentId: string } | null) {
  const key = selection ? JSON.stringify(selection) : ''
  const current = useRef(key)
  const controller = useRef<AbortController | null>(null)
  const running = useRef(false)
  const [status, setStatus] = useState<{ key: string; task: Pick<EnvironmentTask, 'state' | 'message'> } | null>(null)
  const storageKey = `experiment-environment:${user}${selection && 'sourceExperimentId' in selection ? `:${selection.sourceExperimentId}` : ''}`

  useEffect(() => {
    current.current = key
    controller.current?.abort()
    running.current = false
    return () => controller.current?.abort()
  }, [key, user])

  const check = useCallback(async () => {
    if (!selection || !user || running.current) return false
    running.current = true
    const abort = new AbortController()
    controller.current = abort
    setStatus({ key, task: { state: 'checking', message: '正在检查运行环境…' } })
    let task: EnvironmentTask | undefined
    try {
      let saved: { key: string; taskId?: string; requestId: string } | undefined
      try { saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null') || undefined } catch {}
      if (saved?.key !== key) saved = { key, requestId: safeUUID() }
      try { sessionStorage.setItem(storageKey, JSON.stringify(saved)) } catch {}
      const query = `?user=${encodeURIComponent(user)}`
      const read = (taskId: string) => requestPreparation(`/api/experiments/environment-preparations/${encodeURIComponent(taskId)}${query}`, { signal: abort.signal })
      if (saved.taskId) {
        task = await read(saved.taskId)
        if (abort.signal.aborted || current.current !== key) return false
        if (['ready', 'needs_action', 'failed'].includes(task.state)) {
          saved = { key, requestId: safeUUID() }
          task = undefined
        }
      }
      const submit = async (requestId: string) => {
        try { sessionStorage.setItem(storageKey, JSON.stringify({ key, requestId })) } catch {}
        const result = await requestPreparation(`/api/experiments/environment-preparations${query}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...selection, requestId }), signal: abort.signal,
        }, 'sourceExperimentId' in selection)
        if (!abort.signal.aborted && current.current === key) {
          try { sessionStorage.setItem(storageKey, JSON.stringify({ key, requestId, taskId: result.taskId })) } catch {}
        }
        return result
      }
      task ||= await submit(saved.requestId)
      let deliveryRetries = 0
      while (!abort.signal.aborted && current.current === key) {
        // Only a settled, unacknowledged delivery permits a fresh command.
        if (task.state === 'failed' && task.issues?.some(issue => issue.code === 'ACK_TIMEOUT') && deliveryRetries < 2) {
          deliveryRetries++
          setStatus({ key, task: { state: 'checking', message: '正在重试连接执行主机…' } })
          await delay(abort.signal)
          task = await submit(safeUUID())
          continue
        }
        setStatus({ key, task })
        if (task.state === 'ready') {
          try { sessionStorage.removeItem(storageKey) } catch {}
          return true
        }
        if (['needs_action', 'failed'].includes(task.state)) {
          try { sessionStorage.removeItem(storageKey) } catch {}
          return false
        }
        await delay(abort.signal)
        task = await read(task.taskId)
      }
    } catch (error) {
      if (!abort.signal.aborted && current.current === key) {
        const status = (error as { status?: number })?.status
        if (status && status >= 400 && status < 500 && status !== 429) {
          try { sessionStorage.removeItem(storageKey) } catch {}
        }
        setStatus({ key, task: { state: 'failed', message: error instanceof Error ? error.message : '暂时无法确认环境准备状态，请恢复连接后再次点击“下一步”。' } })
      }
    } finally {
      if (controller.current === abort) running.current = false
    }
    return false
  }, [key, selection, storageKey, user])
  const task = status?.key === key ? status.task : null
  return { state: task?.state, check, isCurrent: () => current.current === key && !controller.current?.signal.aborted, fail: (message: string) => setStatus({ key, task: { state: 'failed', message } }), busy: Boolean(task && ['checking', 'preparing'].includes(task.state)), message: task?.state === 'ready' ? '' : task?.message || '', failed: Boolean(task && ['needs_action', 'failed'].includes(task.state)) }
}
