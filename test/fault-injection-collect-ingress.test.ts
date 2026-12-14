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

/** FI ingress integration: no implicit model calls, independent traces and historical compatibility. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createIsolatedDatabase } from './helpers/isolated-database'
import type { CollectPayload } from '@/lib/fault-injection/engine'
import { startIsolatedFiCore } from './helpers/isolated-fi-core'

let prisma: typeof import('./helpers/historical-prisma')['prisma']
let collect: typeof import('@/app/api/fault-injection/runs/[runId]/collect-result/route')['POST']
let trace: typeof import('@/app/api/fault-injection/runs/[runId]/trace/route')['GET']
let rejudge: typeof import('@/app/api/fault-injection/runs/[runId]/rejudge/route')['POST']
let database: ReturnType<typeof createIsolatedDatabase> | undefined
let store: typeof import('@/lib/fault-injection/store')
let buildFiTraceMarkers: typeof import('@/lib/fault-injection/trace-markers')['buildFiTraceMarkers']
let sequence = 0
const user = 'fi-collect-ingress-' + process.pid
const apiKey = 'fi-collect-ingress-test-key'
const fiRequest = () => new Request('http://localhost/core-fi', { headers: { 'x-witty-api-key': apiKey } })

test.before(async () => {
  database = createIsolatedDatabase()
  ;({ prisma } = await import('./helpers/historical-prisma'))
  store = await import('@/lib/fault-injection/store')
  ;({ buildFiTraceMarkers } = await import('@/lib/fault-injection/trace-markers'))
  ;({ POST: collect } = await import('@/app/api/fault-injection/runs/[runId]/collect-result/route'))
  ;({ GET: trace } = await import('@/app/api/fault-injection/runs/[runId]/trace/route'))
  ;({ POST: rejudge } = await import('@/app/api/fault-injection/runs/[runId]/rejudge/route'))
  await prisma.user.create({ data: { username: user, apiKey } })
})
test.after(async () => {
  try { await prisma?.$disconnect() } finally { database?.dispose() }
})

/** Create an actual collecting Run and its experiment Case without a catalog or model. */
async function fixture() {
  const tag = String(++sequence)
  const experiment = await prisma.experiment.create({ data: {
    user, name: 'FI collect ' + tag, agentName: 'build', status: 'running',
    evaluatorIdsJson: '["preset-ras-reliability-detection-recovery"]',
  } })
  const task = await prisma.faultInjectionTask.create({ data: {
    taskKey: 'task-fi-ingress-' + tag, name: 'FI collect ' + tag, user,
    platform: 'opencode', agent: 'build', prompt: 'run', workspace: '/tmp',
    status: 'running', itemsJson: '[]',
  } })
  const run = await prisma.faultInjectionRun.create({ data: {
    user, fiTaskId: task.id, runId: 'ras-fi-ingress-' + tag, platform: 'opencode',
    agent: 'build', fault: 'step-omission', status: 'collecting',
    requestJson: '{"model":"test/provider-model"}',
  } })
  const row = await prisma.experimentCase.create({ data: {
    experimentId: experiment.id, input: 'run', fiRunId: run.runId, faultInjectionType: run.fault,
  } })
  return { run, task, row, sessionId: 'ses_fi_ingress_' + tag }
}

/** Submit a real worker-authenticated collection response. */
function upload(runId: string, body: Record<string, unknown>) {
  return collect(new Request('http://localhost/api/fault-injection/runs/' + runId + '/collect-result', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-witty-api-key': apiKey },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ runId }) })
}

async function withCollectCore(runId: string, action: (claimToken: string) => Promise<void>) {
  const core = await startIsolatedFiCore(user, apiKey, runId)
  try { await action(core.claimToken) } finally { await core.dispose() }
}

test('core collect callback preserves a historical Case sharing the FI run and never synthesizes Trace evidence', async () => {
  const data = await fixture()
  const before = await prisma.experimentCase.findUniqueOrThrow({ where: { id: data.row.id } })
  const core = await startIsolatedFiCore(user, apiKey, data.run.runId)
  const realFetch = globalThis.fetch
  const requests: string[] = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    assert.equal(url.origin, core.origin, 'FI collection must not call a model or another service')
    assert.ok(['/v1/auth/me', '/v1/compat/fault-injection'].includes(url.pathname))
    requests.push(url.pathname)
    return realFetch(input, init)
  }
  try {
    const response = await upload(data.run.runId, {
      taskId: data.sessionId, sessionAligned: true, workerId: 'core-worker', claimToken: core.claimToken,
      interactions: [{ role: 'assistant', content: 'untrusted' }],
    })
    assert.equal(response.status, 200, await response.clone().text())
    assert.equal((await response.json()).status, 'completed')
    assert.ok(requests.includes('/v1/auth/me'))
    assert.equal(requests.filter(url => url === '/v1/compat/fault-injection').length, 2)
    const { withCoreFiRequest, findCoreFiRun } = await import('@/lib/storage-core/fault-injection')
    const viewed = await withCoreFiRequest(new Request('http://localhost/core-fi', {
      headers: { 'x-witty-api-key': apiKey },
    }), async () => {
      const run = await findCoreFiRun(data.run.runId)
      assert.equal(run?.sessionTaskId, data.sessionId)
      assert.equal(run?.status, 'completed')
      assert.equal(run?.user, user)
      return Response.json({ ok: true })
    })
    assert.equal(viewed.status, 200, await viewed.text())
    assert.deepEqual(await prisma.experimentCase.findUniqueOrThrow({ where: { id: data.row.id } }), before)
    assert.deepEqual(await prisma.faultInjectionRun.findUniqueOrThrow({ where: { id: data.run.id } }), data.run)
    assert.equal(await prisma.session.count({ where: { taskId: data.sessionId } }), 0)
    assert.equal(await prisma.execution.count({ where: { taskId: data.sessionId } }), 0)
    const traces = await realFetch(core.origin + '/v1/compat/observe/data?workspace_id=fi-w', {
      headers: { authorization: 'Bearer ' + core.token },
    })
    assert.equal(traces.status, 200, await traces.clone().text())
    assert.deepEqual((await traces.json()).value, [])
  } finally {
    globalThis.fetch = realFetch
    await core.dispose()
  }
})

for (const faultActivated of [true, false]) {
  test('collection finishes without model requests or waiting for late Trace; activated=' + faultActivated, async () => {
    const data = await fixture()
    const realFetch = globalThis.fetch
    let networkCalls = 0
    globalThis.fetch = async () => { networkCalls++; throw new Error('FI collection must not call a model') }
    let response: Response
    try {
      response = await upload(data.run.runId, {
        taskId: data.sessionId, sessionAligned: true, faultActivated,
        injectionMethod: 'skill_inject', interactions: [{ role: 'assistant', content: 'untrusted trace' }],
        markers: [
          { id: 'activation', kind: 'fault_activation', label: 'Fault activation completed' },
          { id: 'fake-judge', kind: 'evaluation', label: 'Evaluation completed' },
        ],
      })
    } finally { globalThis.fetch = realFetch }
    assert.equal(response.status, 200)
    assert.equal((await response.json()).status, 'completed')
    assert.equal(networkCalls, 0)
    const saved = await prisma.faultInjectionRun.findUniqueOrThrow({ where: { id: data.run.id } })
    assert.equal(saved.faultActivated, faultActivated)
    assert.equal(saved.sessionTaskId, data.sessionId)
    assert.equal(saved.judgedAt, null)
    assert.equal(saved.judgeRawJson, null)
    assert.equal(saved.outcome, null)
    assert.deepEqual(JSON.parse(saved.markersJson || '[]').map((m: { id: string }) => m.id), ['activation'])
    assert.equal((await prisma.faultInjectionTask.findUniqueOrThrow({ where: { id: data.task.id } })).status, 'completed')
    await assertNoSyntheticTrace(data.sessionId)
    assert.equal((await prisma.experimentCase.findUniqueOrThrow({ where: { id: data.row.id } })).executionId, null)

    const messages = [{ role: 'assistant', content: 'independent business trace' }]
    await prisma.session.create({ data: { user, taskId: data.sessionId, interactions: JSON.stringify(messages), endTime: new Date() } })
    await prisma.execution.create({ data: { user, taskId: data.sessionId, agentName: 'build', framework: 'opencode' } })
    const { awaitFiSessionsAndBindExperimentCases } = await import('@/lib/engine/experiment/fi-orchestrate')
    const bound = await awaitFiSessionsAndBindExperimentCases({ runIds: [saved.runId], waitForActiveRuns: true })
    assert.deepEqual(bound.readyRunIds, [saved.runId])
    assert.ok((await prisma.experimentCase.findUniqueOrThrow({ where: { id: data.row.id } })).executionId)
    assert.deepEqual(JSON.parse((await prisma.session.findUniqueOrThrow({ where: { taskId: data.sessionId } })).interactions!), messages)

    const viewed = await trace(new Request('http://localhost/api/fault-injection/runs/' + saved.runId + '/trace?user=' + user),
      { params: Promise.resolve({ runId: saved.runId }) })
    const body = await viewed.json()
    assert.equal(body.judge, null)
    assert.equal(body.markers.some((m: { kind: string }) => m.kind === 'evaluation'), false)
    assert.equal(body.rasMarkers.length, 0)
  })
}

test('ingress never overwrites an independently uploaded business Session and binds it immediately', async () => {
  const data = await fixture()
  const messages = [{ role: 'assistant', content: 'independent response stays intact' }]
  await prisma.session.create({ data: { user, taskId: data.sessionId, interactions: JSON.stringify(messages), endTime: new Date() } })
  const execution = await prisma.execution.create({ data: { user, taskId: data.sessionId, agentName: 'build', framework: 'opencode' } })
  const response = await upload(data.run.runId, {
    taskId: data.sessionId, faultActivated: true,
    interactions: [{ role: 'assistant', content: 'FI must not replace the main trace' }],
    markers: [{ kind: 'fault_activation', label: 'Fault activation completed' }],
  })
  assert.equal((await response.json()).status, 'completed')
  assert.equal((await prisma.experimentCase.findUniqueOrThrow({ where: { id: data.row.id } })).executionId, execution.id)
  assert.deepEqual(JSON.parse((await prisma.session.findUniqueOrThrow({ where: { taskId: data.sessionId } })).interactions!), messages)
})

test('startup failures and missing Session identities stay failed; stop remains terminal', async () => {
  const { withCoreControlRequest } = await import('@/lib/storage-core/control-context')
  const { findCoreFiRun } = await import('@/lib/storage-core/fault-injection')
  const outcomes = [
    { runId: 'ras-20261202T000000-start', body: { error: 'plugin_start_failed: plugin not ready', interactions: [] }, status: 'failed', error: /plugin_start_failed/ },
    { runId: 'ras-20261202T000001-unaligned', body: { taskId: 'ras-20261202T000001-unaligned', faultActivated: true }, status: 'failed', error: /session_unaligned/ },
    { runId: 'ras-20261202T000002-stopped', body: { taskId: 'ses_fi_stopped', stopped: true, faultActivated: true }, status: 'stopped', error: /stopped by user/ },
  ]
  for (const expected of outcomes) {
    await withCollectCore(expected.runId, async claimToken => {
      const response = await upload(expected.runId, { ...expected.body, workerId: 'core-worker', claimToken })
      assert.equal(response.status, 200, await response.clone().text())
      assert.equal((await response.json()).status, expected.status)
      const run = await withCoreControlRequest(fiRequest(), () => findCoreFiRun(expected.runId))
      assert.equal(run?.status, expected.status)
      assert.match(run?.error || '', expected.error)
    })
  }
})

test('legacy FI judgments remain readable, while rejudge returns 410 without modifying them', async () => {
  const data = await fixture()
  const judgedAt = new Date()
  const marker = { kind: 'evaluation', label: 'Evaluation completed', payload: { outcome: 'occurred', reason: 'historical verdict' } }
  await prisma.faultInjectionRun.update({ where: { id: data.run.id }, data: {
    status: 'completed', outcome: 'occurred', faultContainmentStatus: 'recovered',
    judgeReason: 'historical verdict', judgeRawJson: '{"raw":"historical"}', judgedAt,
    markersJson: JSON.stringify([marker]),
  } })
  const before = await prisma.faultInjectionRun.findUniqueOrThrow({ where: { id: data.run.id } })
  const response = await rejudge(new Request('http://localhost/api/fault-injection/runs/' + data.run.runId + '/rejudge?user=' + user, { method: 'POST' }))
  assert.equal(response.status, 410)
  assert.equal((await response.json()).code, 'FI_JUDGE_REMOVED')
  assert.deepEqual(await prisma.faultInjectionRun.findUniqueOrThrow({ where: { id: data.run.id } }), before)
  const viewed = await trace(new Request('http://localhost/api/fault-injection/runs/' + data.run.runId + '/trace?user=' + user),
    { params: Promise.resolve({ runId: data.run.runId }) })
  const body = await viewed.json()
  assert.deepEqual(body.judge, { outcome: 'occurred', faultContainmentStatus: 'recovered', reason: 'historical verdict' })
  assert.equal(body.markers.some((m: { kind: string }) => m.kind === 'evaluation'), true)
})

async function assertNoSyntheticTrace(sessionTaskId: string) {
  assert.equal(await prisma.session.findUnique({ where: { taskId: sessionTaskId } }), null)
  assert.equal(await prisma.execution.findFirst({ where: { OR: [{ id: sessionTaskId }, { taskId: sessionTaskId }] } }), null)
}

test('direct collect completes a running Run without creating Session or Execution', async () => {
  const { withCoreControlRequest } = await import('@/lib/storage-core/control-context')
  const runId = 'ras-20261202T000003-direct'
  const payload: CollectPayload = {
    runId, taskId: 'ses_fi_direct', framework: 'opencode',
    fault: 'step-omission', injectionMethod: 'skill_inject', faultActivated: false,
    interactions: [], markers: [],
  }
  await withCollectCore(runId, async claimToken => {
    const collected = await withCoreControlRequest(fiRequest(), () => store.persistFiCollectIngress({
      runId, user, payload, workerId: 'core-worker', claimToken,
    }))
    assert.equal(collected.sessionTaskId, payload.taskId)
    assert.equal(collected.status, 'completed')
  })
})

test('task creation and direct collect retain FI markers and complete progress without Judge or synthetic Trace', async () => {
  const { withCoreControlRequest } = await import('@/lib/storage-core/control-context')
  const { coreFiRpc } = await import('@/lib/storage-core/fault-injection')
  await withCollectCore('ras-20261202T000004-seed', async () => withCoreControlRequest(fiRequest(), async () => {
    const { task, runs } = await store.createTaskWithRuns({
      user, name: 'e2e-ingest', platform: 'opencode', agent: 'build',
      prompt: 'e2e prompt', workspace: '/tmp/fi-e2e-workspace', items: [{ fault: 'step-omission' }],
    })
    assert.equal(runs.length, 1)
    const run = runs[0]
    const workerId = 'core-worker'
    const { runs: claims } = await coreFiRpc<{ runs: Array<{ runId: string; claimToken: string }> }>('claim', { workerId, limit: 1 })
    assert.equal(claims[0]?.runId, run.runId)
    const now = Date.now()
    const payload: CollectPayload = {
      runId: run.runId, taskId: `ses_fi_e2e_${run.runId}`, framework: 'opencode',
      fault: 'step-omission', injectionMethod: 'skill_inject', faultActivated: false,
      faultActivatedAt: now, interactions: [],
      markers: [{ id: `${run.runId}-activation`, kind: 'fault_activation', label: 'Fault activated', timestamp: now, severity: 'warning', payload: {} }],
    }
    assert.equal(payload.interactions.length, 0)
    assert.equal(payload.faultActivated, false)
    const collected = await store.persistFiCollectIngress({ runId: run.runId, user, payload, workerId, claimToken: claims[0].claimToken })
    assert.equal(collected.status, 'completed')
    assert.equal(collected.sessionTaskId, payload.taskId)
    assert.ok(collected.sessionTaskId)
    assert.equal(collected.judgedAt, null)
    assert.equal(collected.judgeRawJson, null)
    const markers = buildFiTraceMarkers(JSON.parse(collected.markersJson || '[]'))
    assert.ok(markers.length >= 1)
    assert.ok(markers.every(marker => marker.source === 'fi'))
    const updatedTask = await store.refreshTaskProgress(task.id)
    assert.ok(updatedTask)
    assert.equal(updatedTask.status, 'completed')
  }))
})

for (const faultActivated of [true, false]) {
  test('collection finishes without model requests or waiting for late Trace; activated=' + faultActivated, async () => {
    const data = await fixture()
    const realFetch = globalThis.fetch
    let networkCalls = 0
    globalThis.fetch = async () => { networkCalls++; throw new Error('FI collection must not call a model') }
    let response: Response
    try {
      response = await upload(data.run.runId, {
        taskId: data.sessionId, sessionAligned: true, faultActivated,
        injectionMethod: 'skill_inject', interactions: [{ role: 'assistant', content: 'untrusted trace' }],
        markers: [
          { id: 'activation', kind: 'fault_activation', label: 'Fault activation completed' },
          { id: 'fake-judge', kind: 'evaluation', label: 'Evaluation completed' },
        ],
      })
    } finally { globalThis.fetch = realFetch }
    assert.equal(response.status, 200)
    assert.equal((await response.json()).status, 'completed')
    assert.equal(networkCalls, 0)
    const saved = await prisma.faultInjectionRun.findUniqueOrThrow({ where: { id: data.run.id } })
    assert.equal(saved.faultActivated, faultActivated)
    assert.equal(saved.sessionTaskId, data.sessionId)
    assert.equal(saved.judgedAt, null)
    assert.equal(saved.judgeRawJson, null)
    assert.equal(saved.outcome, null)
    assert.deepEqual(JSON.parse(saved.markersJson || '[]').map((m: { id: string }) => m.id), ['activation'])
    assert.equal((await prisma.faultInjectionTask.findUniqueOrThrow({ where: { id: data.task.id } })).status, 'completed')
    await assertNoSyntheticTrace(data.sessionId)
    assert.equal((await prisma.experimentCase.findUniqueOrThrow({ where: { id: data.row.id } })).executionId, null)

    const messages = [{ role: 'assistant', content: 'independent business trace' }]
    await prisma.session.create({ data: { user, taskId: data.sessionId, interactions: JSON.stringify(messages), endTime: new Date() } })
    await prisma.execution.create({ data: { user, taskId: data.sessionId, agentName: 'build', framework: 'opencode' } })
    const { awaitFiSessionsAndBindExperimentCases } = await import('@/lib/engine/experiment/fi-orchestrate')
    const bound = await awaitFiSessionsAndBindExperimentCases({ runIds: [saved.runId], waitForActiveRuns: true })
    assert.deepEqual(bound.readyRunIds, [saved.runId])
    assert.ok((await prisma.experimentCase.findUniqueOrThrow({ where: { id: data.row.id } })).executionId)
    assert.deepEqual(JSON.parse((await prisma.session.findUniqueOrThrow({ where: { taskId: data.sessionId } })).interactions!), messages)

    const viewed = await trace(new Request('http://localhost/api/fault-injection/runs/' + saved.runId + '/trace?user=' + user),
      { params: Promise.resolve({ runId: saved.runId }) })
    const body = await viewed.json()
    assert.equal(body.judge, null)
    assert.equal(body.markers.some((m: { kind: string }) => m.kind === 'evaluation'), false)
    assert.equal(body.rasMarkers.length, 0)
  })
}
