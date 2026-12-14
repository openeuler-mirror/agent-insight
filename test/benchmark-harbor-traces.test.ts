// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { normalizeOtlpTraces } from '../src/lib/ingest/otel/normalize'
import { aggregateGenericOtelTraceEvents } from '../src/lib/ingest/otel/adapters/generic'

const { HarborTraceDelivery } = require('../services/executor/src/harbor-traces.cjs')
const execFileAsync = promisify(execFile)

test('batch Trace recovery authenticates as the Harbor Job and binds only the producing Case', async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'harbor-job-trace-'))
  t.after(() => fs.rm(work, { recursive: true, force: true }))
  const caseRunId = 'fast-case'
  const traceId = `harbor:${caseRunId}`
  const request = { runId: 'job-leader', callbackHeaders: { 'x-agent-insight-callback-token': 'fixture' } }
  const source = path.join(work, 'trajectory.json')
  await fs.writeFile(source, '{}')
  let offline = true
  let uploads = 0
  const bindings: unknown[] = []
  const options = {
    baseDir: work,
    script: path.resolve('services/harbor/atif_trace.py'),
    insightBaseUrl: 'http://insight.test',
    getApiKey: () => 'key',
    loadRequest: async (key: string) => {
      assert.equal(key, request.runId)
      return request
    },
    callback: { progress: async (...args: unknown[]) => { bindings.push(args) } },
    runProcess: async (_command: string, args: string[]) => {
      assert.equal(args.at(-1), traceId)
      await fs.writeFile(args.at(-2)!, 'test Trace')
    },
    fetchImpl: async () => {
      uploads++
      return offline ? new Response(null, { status: 503 })
        : Response.json({ status: 'accepted', sessions: [traceId] })
    },
  }
  const first = new HarborTraceDelivery(options)
  try {
    assert.equal(await first.enqueue(caseRunId, source, 'atif', { leaderRunId: request.runId }), 'queued')
    await first.pending
    assert.deepEqual(bindings, [])
  } finally { await first.close() }
  const restarted = new HarborTraceDelivery(options)
  try {
    offline = false
    restarted.kick()
    await restarted.pending
    assert.deepEqual(bindings, [[request, 'agent_running', { harborTraceStatus: 'accepted', traceId }, caseRunId]])
    assert.equal(uploads, 2)
  } finally { await restarted.close() }
})

test('JiuwenSwarm uploads native OTLP and binds the platform-confirmed Trace to its Run', async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'harbor-jiuwen-test-'))
  t.after(() => fs.rm(work, { recursive: true, force: true }))
  const runId = 'run-jiuwen'
  const nativeId = 'a1'.repeat(16)
  const dir = path.join(work, 'client', runId)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'jiuwen-trace.otlp.json'), JSON.stringify({
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'jiuwenswarm' } }] },
      scopeSpans: [{ spans: [{ traceId: nativeId, spanId: 'b2'.repeat(8), name: 'execute_tool write_file' }] }],
    }],
  }))
  await fs.writeFile(path.join(dir, 'run.json'), JSON.stringify({ agent: 'jiuwenswarm', trialId: 'trial-1' }))
  const { HarborExecutionBackend } = require('../services/executor/src/harbor-backend.cjs')
  const runtimeBin = path.join(work, 'runtime', 'bin')
  const runtime = { cli: path.join(runtimeBin, 'harbor'), python: path.join(runtimeBin, 'python') }
  const backend = new HarborExecutionBackend(work, async (file: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    assert.equal(file, runtime.python)
    assert.equal(args[args.indexOf('--harbor-cli') + 1], runtime.cli)
    assert.equal(options.env.PATH, process.env.PATH)
  })
  const updates: unknown[] = []
  const traceId = 'jiuwen-' + nativeId
  const receipts = [[], ['c3'.repeat(16)], [nativeId]]
  let uploads = 0
  const delivery = new HarborTraceDelivery({
    baseDir: work,
    insightBaseUrl: 'http://insight.test',
    getApiKey: () => 'test-key',
    callback: { progress: async (run: { runId: string }, _stage: string, progress: unknown) => {
      assert.equal(run.runId, runId)
      updates.push(progress)
    } },
    runProcess: async () => assert.fail('native OTLP must not use the ATIF converter'),
    fetchImpl: async (_url: string, request: RequestInit) => {
      assert.equal(new Headers(request.headers).get('x-witty-api-key'), 'test-key')
      assert.equal(new Headers(request.headers).get('content-type'), 'application/json')
      assert.match(Buffer.from(request.body as Buffer).toString(), /execute_tool write_file/)
      return Response.json({ status: 'accepted', framework: 'jiuwenswarm', received: 1, sessions: receipts[uploads++] })
    },
  })
  backend.traces = delivery
  t.after(() => delivery.close())
  assert.deepEqual(await backend.runAgent({ runId, opaque: { work, runtime } }, { agent: 'jiuwenswarm' }, {}),
    { trialId: 'trial-1', exitCode: 0, harborTraceStatus: 'queued' })
  await delivery.pending
  assert.deepEqual(updates, [])
  delivery.kick()
  await delivery.pending
  assert.deepEqual(updates, [])
  delivery.kick()
  await delivery.pending
  assert.deepEqual(updates, [{ harborTraceStatus: 'accepted', traceId }])
  assert.equal(uploads, receipts.length)
  await assert.rejects(fs.stat(path.join(work, 'harbor-traces', runId)), { code: 'ENOENT' })
})

test('Harbor Trace delivery resumes upload and acknowledgment across retries', async t => {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harbor-traces-test-'))
  t.after(() => fs.rm(baseDir, { recursive: true, force: true }))
  const trajectory = path.join(baseDir, 'trajectory.json')
  await fs.writeFile(trajectory, JSON.stringify({ api_key: 'private-fixture-value', steps: [{}] }))
  const timing = { started_at: '2026-11-26T01:56:51Z', finished_at: '2026-11-26T01:57:19Z' }
  await fs.writeFile(path.join(baseDir, 'result.json'), JSON.stringify({
    agent_execution: timing, config: { api_key: 'private-fixture-value' },
  }))
  const runId = 'run-1'
  const traceId = `harbor:${runId}`
  const uploads: Buffer[] = []
  const updates: unknown[] = []
  let conversions = 0
  let mayAcknowledge = false
  const options = {
    baseDir,
    script: 'atif_trace.py',
    insightBaseUrl: 'http://insight.test',
    getApiKey: () => 'test-key',
    callback: {
      progress: async (run: { runId: string }, _stage: string, progress: unknown) => {
        assert.equal(run.runId, runId)
        if (!mayAcknowledge) throw new Error('callback not reachable')
        updates.push(progress)
      },
    },
    runProcess: async (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      conversions++
      assert.equal(options.env.PATH, [process.env.PATH, path.join(os.homedir(), '.local', 'bin')].filter(Boolean).join(path.delimiter))
      assert.equal(command, 'uv')
      assert.equal(args.at(-2), traceId)
      assert.deepEqual(JSON.parse(await fs.readFile(args.at(-1)!, 'utf8')), timing)
      assert.doesNotMatch(await fs.readFile(args.at(-4)!, 'utf8'), /private-fixture-value/)
      await fs.writeFile(args.at(-3)!, 'test OTLP payload')
    },
    fetchImpl: async (url: string, request: RequestInit) => {
      assert.equal(url, 'http://insight.test/api/ingest/otel/v1/traces')
      assert.equal(new Headers(request.headers).get('x-witty-api-key'), 'test-key')
      uploads.push(Buffer.from(request.body as Buffer))
      return uploads.length === 1
        ? new Response(null, { status: 503 })
        : Response.json({ status: 'accepted', sessions: [], deduplicated: 1 })
    },
  }
  const firstClient = new HarborTraceDelivery(options)
  t.after(() => firstClient.close())
  assert.equal(await firstClient.enqueue(runId, trajectory), 'queued')
  await firstClient.pending
  await firstClient.close()
  assert.deepEqual(updates, [])
  assert.equal(uploads.length, 1)

  const nextClient = new HarborTraceDelivery(options)
  t.after(() => nextClient.close())
  nextClient.kick()
  await nextClient.pending
  assert.deepEqual(updates, [])
  assert.equal(uploads.length, 2)
  mayAcknowledge = true
  nextClient.kick()
  await nextClient.pending
  assert.equal(conversions, 1)
  assert.deepEqual(uploads, [uploads[0], uploads[0]])
  assert.deepEqual(updates, [{ harborTraceStatus: 'accepted', traceId }])
  await assert.rejects(fs.stat(path.join(baseDir, 'harbor-traces', runId)), { code: 'ENOENT' })
})

test('xiaoO Collector writes OTLP locally for redacted upload and Harbor Case binding', async t => {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harbor-xiaoo-trace-test-'))
  t.after(() => fs.rm(baseDir, { recursive: true, force: true }))
  const output = path.join(baseDir, 'xiaoo-trace.otlp.json')
  await execFileAsync('python3', ['-c', `
from unittest.mock import patch
import otel_trace

sid = "native-test-session"
otel_trace.note_chat(sid, {"message": {"text": "Run pwd"}})
otel_trace.note_completion(sid, "Inspect the working directory",
                           {"prompt_tokens": 30, "completion_tokens": 5, "total_tokens": 35},
                           has_tools=True)
otel_trace.note_tool(sid, {"call": {"tool_name": "bash", "input": {"api_key": "trace-fixture-secret", "command": "pwd"}}})
with patch.object(otel_trace, "post_otlp_traces", side_effect=AssertionError("sandbox attempted upload")) as post:
    assert otel_trace.flush_session(sid)
    post.assert_not_called()
`], { env: {
    ...process.env,
    PYTHONPATH: path.resolve('scripts/xiaoo-trace-collector'),
    AGENT_INSIGHT_HOME: baseDir,
    AGENT_INSIGHT_XIAOO_OTEL_BUF: path.join(baseDir, 'buffer'),
    AGENT_INSIGHT_XIAOO_MODEL: 'mock-model',
    AGENT_INSIGHT_XIAOO_OTLP_FILE: output,
  } })

  const traceId = 'harbor:xiaoo-run'
  const updates: unknown[] = []
  let uploaded = false
  const delivery = new HarborTraceDelivery({
    baseDir,
    script: path.resolve('services/harbor/atif_trace.py'),
    insightBaseUrl: 'http://insight.test',
    getApiKey: () => 'test-key',
    callback: { progress: async (_run: unknown, _stage: string, progress: unknown) => { updates.push(progress) } },
    runProcess: async () => assert.fail('xiaoO Trace is already OTLP JSON'),
    fetchImpl: async (url: string, request: RequestInit) => {
      assert.equal(url, 'http://insight.test/api/ingest/otel/v1/traces')
      assert.equal(new Headers(request.headers).get('content-type'), 'application/json')
      const body = Buffer.from(request.body as Buffer).toString('utf8')
      assert.doesNotMatch(body, /trace-fixture-secret/)
      assert.doesNotMatch(body, /native-test-session/)
      assert.match(body, /pwd/)
      const [resource] = JSON.parse(body).resourceSpans
      assert.deepEqual(resource.resource.attributes, [
        { key: 'session.id', value: { stringValue: traceId } },
        { key: 'witty.session.id', value: { stringValue: traceId } },
        { key: 'service.name', value: { stringValue: 'harbor' } },
      ])
      const [root, model, tool] = resource.scopeSpans[0].spans
      assert.equal(model.parentSpanId, root.spanId)
      assert.equal(tool.parentSpanId, model.spanId)
      assert.equal(tool.name, 'tool bash')
      const events = normalizeOtlpTraces(JSON.parse(body))
      assert.ok(events.length > 0 && events.every(event => event.sessionId === traceId))
      const record = aggregateGenericOtelTraceEvents(traceId, events)
      assert.equal(record?.task_id, traceId)
      assert.equal(record?.model, 'mock-model')
      assert.equal(record?.tool_call_count, 1)
      assert.equal(record?.query, 'Run pwd')
      assert.equal(record?.input_tokens, 30)
      assert.equal(record?.output_tokens, 5)
      assert.equal(record?.tokens, 35)
      uploaded = true
      return Response.json({ status: 'accepted', sessions: [traceId] })
    },
  })
  t.after(() => delivery.close())
  assert.equal(await delivery.enqueue('xiaoo-run', output, 'xiaoo'), 'queued')
  await delivery.pending
  assert.equal(uploaded, true)
  assert.deepEqual(updates, [{ harborTraceStatus: 'accepted', traceId }])
})

test('legacy OpenCode ATIF keeps the user prompt and each tool on its own model turn', () => {
  const sessionId = 'harbor:legacy'
  const traceId = '1234567890abcdef1234567890abcdef'
  const span = (suffix: string, kind: 'agent' | 'llm' | 'tool', name: string, attributes = {}) => ({
    sessionId, traceId, serviceName: 'harbor', kind, name, attributes,
    spanId: createHash('sha256').update(`${traceId}:${suffix}`).digest('hex').slice(0, 16),
    startTimeMs: 1000, latencyMs: 0, receivedAt: new Date(1000).toISOString(),
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
  })
  const root = span('root', 'agent', 'opencode', {
    'atif.schema_version': 'ATIF-v1.7', 'agent.name': 'opencode', 'input.value': 'Inspect files',
  })
  const prompt = { 'input.value': '[{"role":"user","content":"Inspect files"}]' }
  const siblings = [
    span('llm:1', 'llm', 'model', prompt), span('llm:2', 'llm', 'model'),
    span('tool:2:0', 'tool', 'edit'), span('tool:1:0', 'tool', 'read'),
  ].map(event => ({ ...event, parentSpanId: root.spanId }))
  const record = aggregateGenericOtelTraceEvents(sessionId, [root, ...siblings])
  assert.equal(record?.query, 'Inspect files')
  assert.equal(record?.tool_call_count, 2)
  const [user, first, second] = record!.interactions!
  assert.equal(user.role, 'user')
  assert.deepEqual(first.requestMessages, [{ role: 'user', content: 'Inspect files' }])
  assert.deepEqual([first, second].map(turn => turn.tool_calls.map((call: any) => call.function.name)),
    [['read'], ['edit']])
})

test('执行回调使用本次 trial 的具体错误，个人版失败仍保留原生 Trace 上报', async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'benchmark-failure-'))
  t.after(() => fs.rm(work, { recursive: true, force: true }))
  const { HarborExecutionBackend } = require('../services/executor/src/harbor-backend.cjs')
  const backend = new HarborExecutionBackend(work, async () => {
    throw Object.assign(new Error('process failed'), { code: 'PROCESS_FAILED', stderr: 'ValueError: Harbor trial incomplete: RuntimeError' })
  })
  const runId = 'unique-run'
  const dir = path.join(work, 'client', runId, 'job', 'unique-trial')
  await fs.mkdir(dir, { recursive: true })
  let uploads = 0
  backend.traces = { enqueue: async () => { uploads++; return 'queued' } }
  for (const [agent, reason, code, expected] of [
    ['jiuwenswarm', 'Command failed (exit 1): sensitive command\nstdout: None\nstderr: JIUWEN_PROCESS_FAILURE TOOL_EXECUTION_FAILED', 'JIUWEN_PROCESS_FAILED', '工具执行失败'],
    ['jiuwenswarm-enterprise', 'Enterprise session has no available node', 'ENTERPRISE_NODE_UNAVAILABLE', '路由池没有可用执行节点'],
    ['xiaoo', 'Command failed (exit 127): sensitive command\nstdout: None\nstderr: xiaoO Hook pre_tool 需要可运行的 node', 'AGENT_HOOK_UNAVAILABLE', 'pre_tool 需要可运行的 node'],
    ['opencode-host.build', 'OpenCode 挂载检查失败：本地 MCP 未就绪 files', 'AGENT_MOUNT_FAILED', 'MCP 未就绪 files'],
  ]) {
    await fs.writeFile(path.join(dir, 'result.json'), JSON.stringify({ exception_info: { exception_type: 'RuntimeError', exception_message: reason } }))
    const handle = { runId, opaque: { work, runtime: { cli: 'harbor', python: 'python' } } }
    if (agent === 'opencode-host.build') backend.openCodeConnections.set(handle, { hostOpenCode: { agent: 'build' } })
    await assert.rejects(backend.runAgent(handle, { agent }, {}), (error: Error & { code: string; runFacts?: { harborTraceStatus: string } }) => {
      assert.equal(error.code, code)
      assert.ok(error.message.includes(expected))
      assert.doesNotMatch(error.message, /sensitive|harbor|RuntimeError/i)
      if (agent === 'jiuwenswarm') assert.equal(error.runFacts?.harborTraceStatus, 'queued')
      return true
    })
  }
  assert.equal(uploads, 1)
})

test('作答被拒收时仍上传 Trial 中的 ATIF 轨迹，并带上作答起止时间', async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'benchmark-rejected-trace-'))
  t.after(() => fs.rm(work, { recursive: true, force: true }))
  const { HarborExecutionBackend } = require('../services/executor/src/harbor-backend.cjs')
  const { HarborTraceDelivery } = require('../services/executor/src/harbor-traces.cjs')
  const backend = new HarborExecutionBackend(work, async () => {
    throw Object.assign(new Error('process failed'), { code: 'PROCESS_FAILED', stderr: 'ValueError: Harbor trial incomplete: ApiRateLimitError' })
  })
  const runId = 'erun_rejected'
  const trial = path.join(work, 'client', runId, 'job', 'trial-a')
  await fs.mkdir(path.join(trial, 'agent'), { recursive: true })
  await fs.writeFile(path.join(trial, 'agent', 'trajectory.json'), JSON.stringify({ steps: [] }))
  await fs.writeFile(path.join(trial, 'result.json'), JSON.stringify({
    exception_info: { exception_type: 'ApiRateLimitError', exception_message: 'rate limited' },
    agent_execution: { started_at: '2026-11-30T02:49:37Z', finished_at: '2026-11-30T03:00:20Z' },
  }))
  const traces = new HarborTraceDelivery({ baseDir: work, script: 'unused', callback: {}, getApiKey: () => 'key', insightBaseUrl: 'http://127.0.0.1:1' })
  traces.kick = () => {}
  t.after(() => traces.close())
  backend.traces = traces
  const handle = { runId, opaque: { work, runtime: { cli: 'harbor', python: 'python' } } }
  backend.openCodeConnections.set(handle, { hostOpenCode: { agent: 'build' } })
  await assert.rejects(backend.runAgent(handle, { agent: 'opencode-host.build' }, {}),
    (error: Error & { runFacts?: { harborTraceStatus: string } }) => error.runFacts?.harborTraceStatus === 'queued')
  const queued = path.join(work, 'harbor-traces', runId)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(queued, 'trajectory.json'), 'utf8')), { steps: [] })
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(queued, 'agent-execution.json'), 'utf8')),
    { started_at: '2026-11-30T02:49:37Z', finished_at: '2026-11-30T03:00:20Z' })
})
