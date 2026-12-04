import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { once } from 'node:events'
import { createInferenceGateway } from '../scripts/inference_gateway.mjs'

const root = path.resolve(import.meta.dirname, '../runs', `windows-${Date.now()}`)
fs.mkdirSync(root, { recursive: true })
const reports = []
const digest = value => crypto.createHash('sha256').update(value).digest('hex')
const listen = async server => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}
async function fixture(t, name, handler) {
  const insightDir = path.join(root, `${name} 中文 空格`)
  let received
  const upstream = http.createServer((req, res) => {
    received = { url: req.url, headers: req.headers }
    req.resume()
    handler(req, res)
  })
  const origin = await listen(upstream)
  const gateway = createInferenceGateway({ timeoutMs: 5000, routes: [
    { basePath: '/model', upstreamBaseUrl: `${origin}/v1`, agent: 'opencode', protocol: 'openai' },
  ] }, { insightDir, apiKey: 'test-account-only', env: {} })
  t.after(async () => {
    await Promise.all([gateway, upstream].map(server => new Promise(resolve => {
      server.close(resolve)
      server.closeAllConnections()
    })))
  })
  const gatewayOrigin = await listen(gateway)
  const request = () => fetch(`${gatewayOrigin}/model/chat/completions`, {
    method: 'POST', headers: {
      'content-type': 'application/json',
      'x-agent-insight-session-id': 'session-fixture',
      'x-agent-insight-message-id': 'message-fixture',
      'x-agent-insight-request-id': 'logical-request-fixture',
      'x-agent-insight-attempt-id': 'attempt-fixture',
    }, body: JSON.stringify({ model: 'mock', messages: [{ role: 'user', content: 'fixture-only' }] }),
  })
  const recordFile = callId => path.join(insightDir, 'inference-gateway', digest('test-account-only').slice(0, 16), 'opencode', digest('session-fixture'), `${callId}.json`)
  const record = callId => JSON.parse(fs.readFileSync(recordFile(callId), 'utf8'))
  const save = (callId, extra = {}) => reports.push({ case: name, journal: recordFile(callId), record: record(callId), ...extra })
  return { request, record, save, received: () => received }
}

test('ordinary JSON preserves body and separates gateway, service, and response IDs', async t => {
  const body = JSON.stringify({ id: 'chatcmpl-json-fixture', choices: [{ message: { content: 'hello' } }] })
  const f = await fixture(t, 'json', (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'X-ReQuEsT-Id': 'service-json-001' })
    res.end(body)
  })
  const res = await f.request()
  const call = res.headers.get('x-request-id')
  assert.match(call, /^[0-9a-f-]{36}$/)
  assert.equal(await res.text(), body)
  assert.equal(res.headers.get('x-agent-insight-call-id'), call)
  assert.equal(res.headers.get('x-agent-insight-upstream-request-id'), 'service-json-001')
  assert.equal(f.received().url, '/v1/chat/completions')
  assert.equal(f.received().headers['x-request-id'], call)
  assert.equal(f.received().headers['x-agent-insight-session-id'], undefined)
  const r = f.record(call)
  assert.equal(r.state, 'completed')
  assert.equal(r.status_code, 200)
  assert.equal(r.upstream_request_id, 'service-json-001')
  assert.equal(r.response_id, 'chatcmpl-json-fixture')
  assert.equal(r.session_id, 'session-fixture')
  assert.equal(r.attempt_id, 'attempt-fixture')
  assert.equal(JSON.stringify(r).includes('fixture-only'), false)
  f.save(call)
})

test('SSE is forwarded before completion and service ID is persisted when headers arrive', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  t.after(() => release())
  const first = 'data: {"id":"chatcmpl-stream-fixture","choices":[{"delta":{"content":"你"}}]}\n\n'
  const last = 'data: {"id":"chatcmpl-stream-fixture","choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n'
  const f = await fixture(t, 'sse', (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'X-Request-Id': 'service-stream-001' })
    // Deliberately split an SSE frame across writes.
    res.write(first.slice(0, 18))
    res.write(first.slice(18))
    gate.then(() => res.end(last))
  })
  const res = await f.request()
  const call = res.headers.get('x-request-id')
  const reader = res.body.getReader()
  const chunk = await reader.read()
  assert.equal(chunk.done, false)
  const early = f.record(call)
  assert.equal(early.state, 'started')
  assert.equal(early.upstream_request_id, 'service-stream-001')
  assert.equal(early.completed_at, undefined)
  release()
  const buffers = [Buffer.from(chunk.value)]
  for (;;) { const next = await reader.read(); if (next.done) break; buffers.push(Buffer.from(next.value)) }
  assert.equal(Buffer.concat(buffers).toString('utf8'), first + last)
  assert.equal(f.record(call).state, 'completed')
  assert.equal(f.record(call).response_id, 'chatcmpl-stream-fixture')
  f.save(call, { beforeStreamEnd: early })
})

for (const [name, headers, expected] of [
  ['missing-id', [], undefined],
  ['same-duplicate-id', ['X-Request-Id', 'same-id', 'x-request-id', 'same-id'], 'same-id'],
  ['conflicting-id', ['X-Request-Id', 'first-id', 'x-request-id', 'second-id'], undefined],
]) {
  test(`service response header: ${name}`, async t => {
    const f = await fixture(t, name, (_req, res) => {
      res.writeHead(200, ['Content-Type', 'application/json', ...headers])
      res.end('{"id":"body-id-is-not-service-header"}')
    })
    const res = await f.request()
    const call = res.headers.get('x-request-id')
    await res.text()
    assert.equal(f.record(call).upstream_request_id, expected)
    assert.equal(res.headers.get('x-agent-insight-upstream-request-id'), expected ?? null)
    assert.equal(f.record(call).response_id, 'body-id-is-not-service-header')
    f.save(call)
  })
}

test('HTTP error retains the service ID without pretending transport completion means HTTP success', async t => {
  const f = await fixture(t, 'http-500', (_req, res) => {
    res.writeHead(500, { 'content-type': 'application/json', 'X-Request-Id': 'service-error-001' })
    res.end('{"error":{"message":"mock error"}}')
  })
  const res = await f.request()
  const call = res.headers.get('x-request-id')
  assert.equal(res.status, 500)
  await res.text()
  assert.equal(f.record(call).upstream_request_id, 'service-error-001')
  assert.equal(f.record(call).status_code, 500)
  assert.equal(f.record(call).state, 'completed')
  f.save(call)
})

test.after(() => {
  const report = { environment: { platform: process.platform, node: process.version }, root, reports }
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(report, null, 2))
  console.log(`REPORT=${path.join(root, 'report.json')}`)
})
