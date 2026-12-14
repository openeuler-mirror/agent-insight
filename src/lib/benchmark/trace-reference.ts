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

import { createHash } from 'node:crypto'
import { prisma } from '@/lib/storage/prisma'
import { jiuwenTraceIdForRequest, readJiuwenSessionIndex, singleJiuwenTraceId } from '@/lib/ingest/otel/jiuwen/spool'

/** Session and spans arrive on separate channels. Resolve only after the user's root has landed. */
export async function reconcileJiuwenRunTraces(user: string, runs: { id: string; runFactsJson: string | null }[]) {
  const pending = runs.flatMap(run => {
    if (!run.runFactsJson?.includes('"jiuwenSessionId"')) return []
    let facts
    try {
      facts = JSON.parse(run.runFactsJson)
    } catch {
      return []
    }
    const personal = facts?.agent === 'jiuwenswarm'
    const enterprise = facts?.agent === 'jiuwenswarm-enterprise' && typeof facts.jiuwenRequestId === 'string'
    return (personal || enterprise) && !facts.traceId && typeof facts.jiuwenSessionId === 'string'
      ? [{ run, facts, enterprise }] : []
  })
  if (!pending.length) return
  const index = readJiuwenSessionIndex()
  const candidates = pending.flatMap(({ run, facts, enterprise }) => {
    const traceId = enterprise
      ? jiuwenTraceIdForRequest(index, facts.jiuwenSessionId, facts.jiuwenRequestId)
      : singleJiuwenTraceId(index, facts.jiuwenSessionId)
    return traceId ? [{ run, facts, traceId }] : []
  })
  if (!candidates.length) return
  const roots = await prisma.execution.findMany({
    where: { user, framework: 'jiuwenswarm', isSubagent: false, taskId: { in: candidates.map(item => item.traceId) } },
    select: { taskId: true },
  })
  const counts = new Map<string, number>()
  for (const { taskId } of roots) if (taskId) counts.set(taskId, (counts.get(taskId) || 0) + 1)
  for (const { run, facts, traceId } of candidates) {
    if (counts.get(traceId) !== 1) continue
    const runFactsJson = JSON.stringify({ ...facts, traceId })
    const updated = await prisma.benchmarkCaseRun.updateMany({
      where: { id: run.id, runFactsJson: run.runFactsJson }, data: { runFactsJson },
    })
    if (updated.count) run.runFactsJson = runFactsJson
  }
}

export async function findBenchmarkExecution(user: string, traceId: string) {
  try {
    const direct = await prisma.execution.findFirst({
      where: { user, isSubagent: false, OR: [{ id: traceId }, { taskId: traceId }, { agentSessionId: traceId }] },
      orderBy: { timestamp: 'desc' },
      select: { id: true, taskId: true, finalResult: true },
    })
    if (direct || !/^[0-9a-f]{32}$/.test(traceId)) return direct

    // Older MCTS clients returned the OTLP hash instead of the platform's session key.
    let cursor: string | undefined
    for (;;) {
      const roots = await prisma.execution.findMany({
        where: { user, isSubagent: false, framework: 'mcts-xgovernor',
          taskId: { startsWith: 'mcts.run.', not: { contains: '.runtime.' } } },
        orderBy: { id: 'asc' }, take: 100,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, taskId: true, finalResult: true },
      })
      for (const execution of roots) {
        if (!/^mcts\.run\.[0-9a-f]{32}$/.test(execution.taskId || '')) continue
        const otlpId = createHash('sha256').update(`mcts-xgovernor\u001f${execution.taskId}`).digest('hex').slice(0, 32)
        if (otlpId === traceId) return execution
      }
      if (roots.length < 100) return null
      cursor = roots.at(-1)!.id
    }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2021') return null
    throw error
  }
}
