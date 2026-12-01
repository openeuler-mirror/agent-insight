import type { Prisma } from '@prisma/client'
// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { loadAgentInsightEnv } from '../../src/lib/env'
import { aggregateOtelTraceSession } from '../../src/lib/ingest/otel/aggregate'
import { getOtelTraceSpoolDir } from '../../src/lib/ingest/otel/spool'
import { extractObservedAgentNames, extractObservedAgentRegistrations } from '../../src/lib/engine/observability/agent-registration'

async function main() {
  loadAgentInsightEnv()
  const database = process.env.DATABASE_URL || ''
  if (!database.startsWith('file:/')) throw new Error('此修正工具需要指向 SQLite 数据库的绝对 DATABASE_URL')
  const { prisma } = await import('../../src/lib/storage/prisma')
  try {
    const executions = await prisma.execution.findMany({
      where: { framework: 'harbor', taskId: { startsWith: 'harbor:' } },
      select: { id: true, taskId: true, user: true, agentName: true },
    })
    const plans = []
    const skipped: string[] = []
    for (const execution of executions) {
      const result = aggregateOtelTraceSession(execution.taskId!, getOtelTraceSpoolDir())
      const record = result.record
      if (!record || record.user !== execution.user || !record.agentName || ['unknown', 'harbor'].includes(record.agentName)) {
        skipped.push(execution.id)
        continue
      }
      const session = await prisma.session.findUnique({ where: { taskId: execution.taskId! } })
      if (session && session.user !== execution.user) {
        skipped.push(execution.id)
        continue
      }
      const incoming = new Map<string, string>((record.interactions || [])
        .filter((item: any) => typeof item.spanId === 'string' && typeof item.agent === 'string')
        .map((item: any) => [item.spanId, item.agent]))
      let interactions: Array<Record<string, any>> = []
      if (session?.interactions) {
        const parsed: unknown = JSON.parse(session.interactions)
        if (!Array.isArray(parsed) || parsed.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
          skipped.push(execution.id)
          continue
        }
        interactions = parsed
      }
      const corrected = interactions.map(item => {
        const name = incoming.get(item.spanId) || record.agentName!
        return {
          ...item,
          ...(!item.agent || item.agent === 'harbor' ? { agent: name } : {}),
          ...(item.agentName === 'harbor' ? { agentName: name } : {}),
        }
      })
      if (execution.agentName === record.agentName && JSON.stringify(interactions) === JSON.stringify(corrected)) continue
      plans.push({ execution, session, interactions: corrected, agentName: record.agentName })
    }
    if (!plans.length) {
      console.log(JSON.stringify({ updated: 0, skipped }))
      return
    }
    const backup = path.join(os.tmpdir(), `insight-trace-agents-${Date.now()}-${path.basename(database.slice(5))}`)
    execFileSync('python3', ['-c',
      'import sqlite3,sys; source=sqlite3.connect(sys.argv[1]); target=sqlite3.connect(sys.argv[2]); source.backup(target); target.close(); source.close()',
      database.slice(5), backup,
    ])
    const updated = []
    for (const plan of plans) {
      const changed = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        let agentId: string | undefined
        for (const identity of extractObservedAgentRegistrations(plan.interactions, plan.agentName)) {
          const existing = await tx.registeredAgent.findFirst({ where: {
            platform: 'harbor', user: plan.execution.user, name: identity.name,
          } })
          const agent = existing || await tx.registeredAgent.create({ data: {
            platform: 'harbor', user: plan.execution.user, name: identity.name, agentType: identity.agentType,
          } })
          if (identity.name === plan.agentName && identity.agentType === 'main') agentId = agent.id
        }
        const result = await tx.execution.updateMany({
          where: { id: plan.execution.id, user: plan.execution.user, agentName: plan.execution.agentName },
          data: { agentName: plan.agentName, agentId,
            observedAgents: JSON.stringify(extractObservedAgentNames(plan.interactions, plan.agentName)) },
        })
        if (result.count && plan.session) {
          await tx.session.update({ where: { id: plan.session.id }, data: { interactions: JSON.stringify(plan.interactions) } })
        }
        return result.count
      })
      if (changed) updated.push({ id: plan.execution.id, from: plan.execution.agentName, to: plan.agentName })
    }
    console.log(JSON.stringify({ backup, updated, skipped }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
