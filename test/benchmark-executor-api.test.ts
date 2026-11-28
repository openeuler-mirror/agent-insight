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
