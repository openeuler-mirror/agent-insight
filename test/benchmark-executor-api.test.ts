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

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  benchmarkDispatchDigest,
  canonicalJson,
  fingerprintJson,
  type AgentTaskEnvelope,
} from '../packages/benchmark-protocol/src/contracts'
import {
  createBenchmarkDispatchToken,
  createBenchmarkHealthToken,
  deviceCredentialHash,
  type BenchmarkExecutionCompletion,
} from '../packages/benchmark-protocol/src/executor-contracts'

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-insight-executor-api-'))
const executorModule = require('../services/executor/src/index.cjs')
test.after(() => fs.rmSync(testDir, { recursive: true, force: true }))

test('Harbor snapshot bundles download once per Job and stream to disk', async () => {
  const bytes = Buffer.from('local task bundle fixture')
  const token = 'bcap_example.' + 'a'.repeat(64)
  let downloads = 0
  let interrupted = false
  const client = new executorModule.AgentInsightCallbackClient({
    clientId: 'client', deviceCredential: 'credential', insightBaseUrl: 'http://insight.test',
    fetchImpl: async (url: string, options: RequestInit) => {
      assert.equal(options.redirect, 'error')
      const headers = new Headers(options.headers)
      assert.equal(headers.get('x-agent-insight-harbor-job'), 'leader')
      assert.equal(headers.get('x-agent-insight-callback-token'), token)
      assert.equal(headers.get('authorization'), 'Bearer credential')
      if (options.method === 'POST') {
        assert.equal(url, 'http://insight.test/api/benchmark/v1/runs/selected-case/progress')
        assert.deepEqual(JSON.parse(String(options.body)).progress, { traceId: 'harbor:selected-case', harborTraceStatus: 'accepted' })
        return Response.json({ accepted: true })
      }
      assert.equal(url, 'http://insight.test/api/benchmark/v1/artifacts/leader/content?view=harbor-job-tasks')
      downloads++
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 10))
          if (interrupted) controller.error(new Error('connection interrupted'))
          else {
            controller.enqueue(bytes.subarray(10))
            controller.close()
          }
        },
      }), { headers: { 'content-type': 'application/zip' } })
    },
  })
  const cases = Array.from({ length: 6 }, (_, index) => ({ runId: `case-${index}` }))
  const request = {
    runId: 'leader', callbackHeaders: { 'x-agent-insight-callback-token': token },
    task: { workspace: { harborJob: { cases } } },
  }
  const target = path.join(testDir, 'job-snapshots.zip')
  await client.downloadHarborJobTasks(request, target)
  assert.deepEqual(await fsp.readFile(target), bytes)
  assert.equal(downloads, 1)
  assert.deepEqual(await client.progress(request, 'agent_running', {
    traceId: 'harbor:selected-case', harborTraceStatus: 'accepted',
  }, 'selected-case'), { accepted: true })
  interrupted = true
  await assert.rejects(client.downloadHarborJobTasks(request, path.join(testDir, 'interrupted.zip')), {
    code: 'HARBOR_TASK_DOWNLOAD_FAILED',
  })
})

test('a ready Harbor Trial uploads and completes while another Trial is still running', { timeout: 10_000 }, async () => {
  const work = await fsp.mkdtemp(path.join(testDir, 'harbor-job-'))
  const store = new executorModule.FileRunStore(path.join(work, 'state'))
  const request = {
    runId: 'job-leader', timeoutSeconds: 30,
    task: { workspace: { harborJob: { executionConcurrency: 2, cases: [{ runId: 'job-leader' }, { runId: 'slow-case' }] } },
      agentConfig: { agent: 'opencode' }, task: { instruction: 'Evaluate selected cases' } },
  }
  const ready: { runId: string; file: string }[] = []
  const started: { runId: string; file: string }[] = []
  const sent: string[] = []
  const firstStartReported = Promise.withResolvers<void>()
  let exit = false
  let release!: () => void
  const jobFinishes = new Promise<void>(resolve => { release = resolve })
  const addResult = async (runId: string) => {
    const file = path.join(work, `${runId}.json`)
    await fsp.writeFile(file, JSON.stringify({ runId, result: { id: `trial-${runId}` } }))
    ready.push({ runId, file })
  }
  const runner = new executorModule.BenchmarkExecutionRunner({
    store,
    backend: {
      async prepare() { return { runId: request.runId } },
      async runAgent() {
        const file = path.join(work, 'trial-start')
        await fsp.writeFile(file, '')
        started.push({ runId: 'job-leader', file })
        await firstStartReported.promise
        await addResult('job-leader')
        await jobFinishes
        await addResult('slow-case')
        exit = true
        return { exitCode: 0 }
      },
      async readDatasetTrialStarts() { return started.slice() },
      async readDatasetResults() { return ready.slice() },
      async datasetTraceFacts(_handle: unknown, runId: string) {
        assert.ok(ready.some(item => item.runId === runId))
        return { harborTraceStatus: 'queued' }
      },
      async close() { return { status: 'succeeded' } },
    },
    callback: {
      async progress(_request: unknown, stage: string, detail: { reportsHarborTrialStarts?: boolean; harborTrialStartedAt?: string }, runId?: string) {
        if (!runId) {
          if (stage === 'agent_running') assert.equal(detail.reportsHarborTrialStarts, true)
          return
        }
        assert.equal(stage, 'agent_running')
        assert.equal(runId, 'job-leader')
        assert.ok(Number.isFinite(Date.parse(detail.harborTrialStartedAt || '')))
        assert.deepEqual(ready, [])
        sent.push(`start:${runId}`)
        firstStartReported.resolve()
      },
      async uploadArtifact(_request: unknown, artifact: { name: string }, runId: string) {
        assert.equal(artifact.name, 'harbor-trial.json')
        sent.push(`upload:${runId}`)
        return { artifactId: runId }
      },
      async complete(_request: unknown, body: { kind: string; runFacts?: { harborTraceStatus: string } }, runId: string) {
        if (runId) assert.equal(body.runFacts?.harborTraceStatus, 'queued')
        if (runId === 'job-leader') {
          assert.equal(exit, false)
          release()
        }
        sent.push(runId ? `case:${runId}` : body.kind)
      },
    },
  })
  const watchdog = setTimeout(() => {
    firstStartReported.resolve()
    release()
  }, 5000)
  try {
    await fsp.mkdir(store.runDir(request.runId), { recursive: true })
    await runner.execute(request)
    assert.deepEqual(sent, ['start:job-leader', 'upload:job-leader', 'case:job-leader', 'upload:slow-case', 'case:slow-case', 'harbor-job'])
    assert.equal((await store.state(request.runId)).stage, 'terminal')
  } finally {
    clearTimeout(watchdog)
  }
})

for (const executionConcurrency of [2, 5]) {
  test(`Harbor uploads every ready Case with Trial concurrency set to ${executionConcurrency}`, { timeout: 8_000 }, async () => {
    const work = await fsp.mkdtemp(path.join(testDir, 'harbor-parallel-'))
    const store = new executorModule.FileRunStore(path.join(work, 'state'))
    const runId = 'job-leader'
    const readyCases = Array.from({ length: executionConcurrency + 1 }, (_, index) => `case-${index}`)
    const cases = [runId, ...readyCases, 'case-late']
    const request = { runId, timeoutSeconds: 30, task: {
      workspace: { harborJob: { executionConcurrency, cases: cases.map(id => ({ runId: id })) } },
      agentConfig: { agent: 'opencode' }, task: { instruction: 'Evaluate selected cases' },
    } }
    const ready: { runId: string; file: string }[] = []
    const completed: string[] = []
    const uploaded: string[] = []
    const initialUploadsStarted = Promise.withResolvers<void>()
    const releaseInitialUploads = Promise.withResolvers<void>()
    const lateCaseCommitted = Promise.withResolvers<void>()
    let activeUploads = 0
    let peakUploads = 0
    let jobEnded = false
    async function addResult(id: string) {
      const file = path.join(work, `${id}.json`)
      await fsp.writeFile(file, JSON.stringify({ runId: id, result: { id: `trial-${id}` } }))
      ready.push({ runId: id, file })
    }
    const runner = new executorModule.BenchmarkExecutionRunner({
      store,
      backend: {
        async prepare() { return { runId } },
        async runAgent() {
          for (const id of cases.slice(0, -1)) await addResult(id)
          await initialUploadsStarted.promise
          await addResult('case-late')
          await lateCaseCommitted.promise
          jobEnded = true
          releaseInitialUploads.resolve()
          return { exitCode: 0 }
        },
        async readDatasetResults() { return [...ready] },
        async datasetTraceFacts(_handle: unknown, caseRunId: string) {
          return { harborTraceStatus: 'queued', traceOwner: caseRunId }
        },
        async close() {
          assert.equal(completed.length, cases.length)
          return { status: 'succeeded' }
        },
      },
      callback: {
        async progress() {},
        async uploadArtifact(_request: unknown, _artifact: unknown, caseRunId: string) {
          uploaded.push(caseRunId)
          peakUploads = Math.max(peakUploads, ++activeUploads)
          if (uploaded.length === cases.length - 1) initialUploadsStarted.resolve()
          if (caseRunId !== 'case-late') await releaseInitialUploads.promise
          activeUploads--
          return { artifactId: caseRunId }
        },
        async complete(_request: unknown, body: { runFacts?: { traceOwner: string } }, caseRunId?: string) {
          if (!caseRunId) return
          assert.equal(body.runFacts?.traceOwner, caseRunId)
          if (caseRunId === 'case-late') {
            assert.equal(jobEnded, false)
            assert.deepEqual(completed, [])
            lateCaseCommitted.resolve()
          }
          completed.push(caseRunId)
        },
      },
    })
    const watchdog = setTimeout(() => {
      initialUploadsStarted.resolve()
      releaseInitialUploads.resolve()
      lateCaseCommitted.resolve()
    }, 4000)
    try {
      await fsp.mkdir(store.runDir(runId), { recursive: true })
      await runner.execute(request)
      assert.equal(peakUploads, cases.length)
      assert.deepEqual([...uploaded].sort(), [...cases].sort())
      assert.equal(completed[0], 'case-late')
      const state = await store.state(runId)
      assert.equal(state.stage, 'terminal')
      assert.deepEqual([...state.harborCasesDelivered].sort(), [...cases].sort())
      assert.deepEqual(Object.keys(state.harborCaseTraceFacts).sort(), [...cases].sort())
    } finally {
      clearTimeout(watchdog)
    }
  })
}

test('Harbor upload recovery retries only the pending Case with its saved Trace facts', async () => {
  const work = await fsp.mkdtemp(path.join(testDir, 'harbor-upload-retry-'))
  const store = new executorModule.FileRunStore(path.join(work, 'state'))
  const runId = 'job-leader'
  const cases = [runId, 'other-case']
  const request = { runId, timeoutSeconds: 30, task: {
    workspace: { harborJob: { executionConcurrency: 2, cases: cases.map(id => ({ runId: id })) } },
    agentConfig: { agent: 'opencode' }, task: { instruction: 'Evaluate selected cases' },
  } }
  const ready = await Promise.all(cases.map(async id => {
    const file = path.join(work, `${id}.json`)
    await fsp.writeFile(file, JSON.stringify({ runId: id, result: { id: `trial-${id}` } }))
    return { runId: id, file }
  }))
  const preparedTraces: string[] = []
  const posted: { caseRunId: string; body: unknown }[] = []
  const retryLater = new executorModule.BenchmarkExecutorError('CALLBACK_UNAVAILABLE', 'temporarily offline', 503, true)
  let offline = true
  const options = {
    store,
    backend: {
      async prepare() { return { runId } },
      async runAgent() { return { exitCode: 0 } },
      async readDatasetResults() { return [...ready] },
      async datasetTraceFacts(_handle: unknown, caseRunId: string) {
        preparedTraces.push(caseRunId)
        return { harborTraceStatus: 'queued' }
      },
      async close() { return { status: 'succeeded' } },
    },
    callback: {
      async progress() {},
      async uploadArtifact(_request: unknown, _artifact: unknown, caseRunId: string) {
        return { artifactId: caseRunId }
      },
      async complete(_request: unknown, body: unknown, caseRunId?: string) {
        if (!caseRunId) return
        posted.push({ caseRunId, body })
        if (caseRunId === runId && offline) throw retryLater
      },
    },
  }
  await fsp.mkdir(store.runDir(runId), { recursive: true })
  await assert.rejects(new executorModule.BenchmarkExecutionRunner(options).execute(request), retryLater)
  const pending = await store.state(runId)
  assert.equal(pending.stage, 'complete_pending')
  assert.deepEqual(pending.harborCasesDelivered, ['other-case'])
  offline = false
  await new executorModule.BenchmarkExecutionRunner(options).resume(request, pending)
  assert.deepEqual(preparedTraces.sort(), [...cases].sort())
  assert.equal(posted.filter(item => item.caseRunId === 'other-case').length, 1)
  const attempts = posted.filter(item => item.caseRunId === runId)
  assert.equal(attempts.length, 2)
  assert.deepEqual(attempts[1].body, attempts[0].body)
  assert.deepEqual((await store.state(runId)).harborCasesDelivered, ['other-case', runId])
})

test('Benchmark Executor callbacks reuse the Agent Insight address installed by curl', async () => {
  const requestedUrls: string[] = []
  const client = new executorModule.AgentInsightCallbackClient({
    clientId: 'remote-executor',
    deviceCredential: 'device-credential',
    insightBaseUrl: 'http://119.3.152.42:3000/platform',
    fetchImpl: async (input: string | URL | Request) => {
      requestedUrls.push(String(input))
      return new Response('{"accepted":true}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const request = {
    runId: 'erun_remote_callback',
    callbackBaseUrl: 'http://127.0.0.1:3000/api/benchmark/v1/runs/erun_remote_callback',
  }

  await client.progress(request, 'uploading')
  await client.complete(request, { kind: 'execution', status: 'succeeded' })

  assert.deepEqual(requestedUrls, [
    'http://119.3.152.42:3000/platform/api/benchmark/v1/runs/erun_remote_callback/progress',
    'http://119.3.152.42:3000/platform/api/benchmark/v1/runs/erun_remote_callback/complete',
  ])
})

test('process runner terminates a command after its deadline', async () => {
  const startedAt = Date.now()
  await assert.rejects(
    executorModule.runProcess(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { timeoutMs: 50, timeoutErrorCode: 'PROCESS_TIMEOUT' },
    ),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'PROCESS_TIMEOUT')
      assert.equal((error as { retryable?: boolean }).retryable, true)
      return true
    },
  )
  assert.ok(Date.now() - startedAt < 2_000)
})

function taskFor(runId: string, caseId: string, revision: string): AgentTaskEnvelope {
  return {
    schemaVersion: 'agent-task/v1',
    benchmark: { key: 'harbor' },
    context: { runId, experimentId: `exp_${runId}`, caseId },
    task: {
      instruction: 'Fix the issue.',
      benchmarkPayload: {
        instanceId: 'example__project-1',
        repo: 'example/project',
        baseCommit: revision,
        problemStatement: 'Change the greeting.',
        hintsText: '',
      },
    },
    workspace: { provider: 'harbor', bundle: Buffer.from('public task fixture').toString('base64') },
    policy: { workspaceWrite: 'allow', hiddenDataAccess: 'deny', network: 'client-default' },
    submission: {
      requiredArtifacts: [{
        name: 'answer.zip',
        mediaType: 'application/zip',
        collector: 'harbor',
        maxBytes: 10 * 1024 * 1024,
      }],
    },
    agentConfig: { platform: 'harbor', agent: 'opencode', model: 'provider/test', timeoutSeconds: 60 },
  }
}

test('executor admits independent runs concurrently and exposes authenticated health', async () => {
  const suffix = `${Date.now()}_${process.pid}`
  const clientId = `busy_client_${suffix}`
  const deviceCredential = `dc_busy_${suffix}`
  const insightBaseUrl = 'http://127.0.0.1:43199'
  const baseDir = path.join(testDir, `busy-executor-${suffix}`)
  let startedAgents = 0
  let unblockAgent!: () => void
  const agentGate = new Promise<void>((resolve) => { unblockAgent = resolve })
  const executor = executorModule.createBenchmarkExecutor({
    clientId,
    deviceCredential,
    insightBaseUrl,
    baseDir,
    callback: {
      async progress() {},
      async uploadArtifact(_request: unknown, artifact: { name: string; sha256: string }) {
        return { artifactId: 'bart_busy', name: artifact.name, sha256: artifact.sha256 }
      },
      async complete() {},
    },
    backend: {
      async prepare(_task: unknown, context: { runId: string }) { return { runId: context.runId } },
      async runAgent() { startedAgents++; await agentGate; return { exitCode: 0 } },
      async collect(_handle: unknown, contract: { name: string; mediaType: string }) {
        const bytes = Buffer.from('answer fixture')
        return { ...contract, bytes, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }
      },
      async close() { return { status: 'succeeded' } },
    },
  })
  const address = await executor.listen('127.0.0.1', 0)
  const executorOrigin = `http://127.0.0.1:${address.port}`
  const dispatch = async (runId: string) => {
    const task = taskFor(runId, `case_${runId}`, 'b'.repeat(40))
    const requestBody = {
      runId,
      task,
      callbackBaseUrl: `${insightBaseUrl}/api/benchmark/v1/runs/${runId}`,
      timeoutSeconds: 60,
    }
    const requestDigest = benchmarkDispatchDigest(requestBody)
    const token = createBenchmarkDispatchToken({
      clientId,
      runId,
      requestDigest,
      credentialHash: deviceCredentialHash(deviceCredential),
    })
    return fetch(`${executorOrigin}/api/v1/benchmark-executions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'idempotency-key': runId,
        'x-agent-insight-request-digest': requestDigest,
      },
      body: JSON.stringify({ ...requestBody, requestDigest }),
    })
  }
  try {
    assert.equal((await dispatch(`erun_busy_1_${suffix}`)).status, 202)
    const healthToken = createBenchmarkHealthToken({
      clientId,
      credentialHash: deviceCredentialHash(deviceCredential),
    })
    const health = await fetch(`${executorOrigin}/health`, {
      headers: { authorization: `Bearer ${healthToken}` },
    })
    assert.equal(health.status, 200)
    assert.equal((await health.json()).busy, true)

    const second = await dispatch(`erun_busy_2_${suffix}`)
    assert.equal(second.status, 202)
    assert.equal((await dispatch(`erun_busy_1_${suffix}`)).status, 202)
    const startedDeadline = Date.now() + 5000
    while (startedAgents < 2 && Date.now() < startedDeadline) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(startedAgents, 2)
  } finally {
    unblockAgent()
    const deadline = Date.now() + 5_000
    while (executor.activeRunId && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await executor.close()
  }
})
