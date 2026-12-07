import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import { prepareProxy, installProxy, discoverConfigFiles, prepareOpenCodeRequest } from '../scripts/inference_proxy.mjs'

const root = path.resolve(import.meta.dirname, '../runs', `proxy-windows-${Date.now()}`)
fs.mkdirSync(root, { recursive: true })
const reports = []
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
function fixture(name) {
  const dir = path.join(root, `${name} 中文 空格`)
  const homeDir = path.join(dir, 'home'), insightDir = path.join(dir, 'insight')
  fs.mkdirSync(homeDir, { recursive: true })
  const env = { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP,
    HOME: homeDir, USERPROFILE: homeDir, XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    OPENCODE_DISABLE_PROJECT_CONFIG: 'true', AGENT_INSIGHT_API_KEY: 'fixture-account' }
  return { dir, homeDir, insightDir, env, cwd: homeDir, agents: ['opencode', 'qoder'] }
}
const health = (runtime, token = runtime.token) => fetch(runtime.origin + '/_agent_insight/health', {
  headers: { 'x-agent-insight-control': token }, signal: AbortSignal.timeout(1000),
})
async function stopFixture(options) {
  const file = path.join(options.insightDir, 'inference-proxy/runtime.json')
  if (!fs.existsSync(file)) return
  const runtime = read(file)
  assert.equal(path.resolve(runtime.runtimePath), path.resolve(import.meta.dirname, '../scripts/inference_proxy.mjs'))
  const res = await fetch(runtime.origin + '/_agent_insight/stop', {
    method: 'POST', headers: { 'x-agent-insight-control': runtime.token }, signal: AbortSignal.timeout(2000),
  })
  await res.text()
  for (let i = 0; i < 80; i++) {
    await new Promise(resolve => setTimeout(resolve, 25))
    try { await health(runtime) } catch { return }
  }
  throw new Error('Fixture daemon failed to close its listener')
}

test('prepare leaves configuration unchanged and does not launch a daemon', async () => {
  const options = fixture('prepare')
  const file = path.join(options.homeDir, '.config/opencode/opencode.json')
  const original = JSON.stringify({ provider: { mock: { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'http://127.0.0.1:9999/v1' } } } })
  write(file, original)
  const result = await prepareProxy(options)
  assert.equal(result.enabled, false)
  assert.equal(fs.readFileSync(file, 'utf8'), original)
  assert.equal(fs.existsSync(path.join(options.insightDir, 'inference-proxy/runtime.json')), false)
  reports.push({ case: 'prepare', configUnchanged: true, noDaemon: true })
})

test('native daemon, config rewrite, immutable original, latest backup and repeat configuration', { timeout: 30000 }, async t => {
  const options = fixture('configure')
  t.after(() => stopFixture(options))
  const upstream = http.createServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'content-type': 'application/json', 'X-Request-Id': 'proxy-service-id' })
    res.end(JSON.stringify({ id: 'proxy-body-id', path: req.url }))
  })
  t.after(() => new Promise(resolve => { upstream.close(resolve); upstream.closeAllConnections() }))
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening')
  const originalUrl = `http://127.0.0.1:${upstream.address().port}/v1`
  const oc1 = path.join(options.homeDir, '.config/opencode/opencode.jsonc')
  const oc2 = path.join(options.homeDir, '.config/opencode/config.json')
  const qoder = path.join(options.homeDir, '.qoder-cn/settings.json')
  const original = `// fixture comment retained\n{"provider":{"mock":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":"${originalUrl}","apiKey":"dummy-only"}}},"model":"mock/first",}\n`
  write(oc1, original)
  write(oc2, JSON.stringify({ providers: { mock: { package: 'aisdk:@ai-sdk/openai-compatible', settings: { baseURL: originalUrl } } } }))
  write(qoder, JSON.stringify({ providers: { mock: { type: 'openai-compatible', baseUrl: originalUrl } } }))
  assert.equal(discoverConfigFiles(options).filter(item => fs.existsSync(item.file)).length, 3)
  const first = await installProxy(options)
  assert.equal(first.managed.length, 3)
  assert.equal(first.changed.length, 3)
  const runtimeFile = path.join(options.insightDir, 'inference-proxy/runtime.json')
  const runtime = read(runtimeFile)
  assert.notEqual(runtime.pid, process.pid)
  assert.equal((await health(runtime)).status, 200)
  assert.equal((await health(runtime, 'wrong-fixture-token')).status, 403)
  const stateFile = path.join(options.insightDir, 'inference-proxy/config-state.json')
  const state = read(stateFile)
  assert.equal(state.routes.length, 3)
  for (const route of state.routes) assert.equal(route.upstreamBaseUrl, originalUrl)
  for (const backup of first.backups) {
    assert.equal(fs.readFileSync(backup.original, 'utf8').includes(originalUrl), true)
    assert.equal(fs.readFileSync(backup.latest, 'utf8').includes(originalUrl), true)
  }
  const backup = first.backups.find(item => item.file === fs.realpathSync(oc1))
  assert.equal(fs.readFileSync(backup.original, 'utf8'), original)
  assert.equal(fs.readFileSync(oc1, 'utf8').startsWith('// fixture comment retained'), true)
  assert.equal(fs.readFileSync(oc1, 'utf8').includes('dummy-only'), true)
  for (const file of [oc1, oc2, qoder]) {
    const address = Object.values(state.files[fs.realpathSync(file)].fields)[0].managed
    assert.equal(new URL(address).origin, runtime.origin)
    const res = await fetch(address + '/chat/completions', { method: 'POST', body: '{}' })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).path, '/v1/chat/completions')
    assert.equal(res.headers.get('x-agent-insight-upstream-request-id'), 'proxy-service-id')
  }
  const second = await installProxy(options)
  assert.equal(second.changed.length, 0)
  assert.equal(read(runtimeFile).pid, runtime.pid)
  assert.equal(read(stateFile).routes.length, 3)
  write(oc1, fs.readFileSync(oc1, 'utf8').replace('mock/first', 'mock/second'))
  await installProxy(options)
  const latest = fs.readFileSync(backup.latest, 'utf8')
  assert.equal(latest.includes('mock/second'), true)
  assert.equal(latest.includes(originalUrl), true)
  assert.equal(latest.includes('/managed/'), false)
  assert.equal(fs.readFileSync(backup.original, 'utf8'), original)
  const installation = read(path.join(options.insightDir, 'inference-proxy/installation.json'))
  assert.equal(installation.explicitEnabled, true)
  assert.equal(installation.enabled, false)
  const managedAddress = Object.values(read(stateFile).files[fs.realpathSync(oc1)].fields)[0].managed
  const managedConfig = fs.readFileSync(oc1, 'utf8')
  await stopFixture(options)
  assert.equal(await prepareOpenCodeRequest(managedAddress, options), managedAddress)
  const restarted = read(runtimeFile)
  assert.notEqual(restarted.pid, runtime.pid)
  assert.equal(restarted.origin, runtime.origin)
  assert.equal((await health(restarted)).status, 200)
  assert.equal(fs.readFileSync(oc1, 'utf8'), managedConfig)
  reports.push({ case: 'configure', daemonPid: runtime.pid, origin: runtime.origin, managedEndpoints: 3,
    health: 200, unauthorizedHealth: 403, reusedDaemon: true, originalImmutable: true,
    latestPreservesEditsAndRestoresUpstream: true, restartedPid: restarted.pid,
    restartPreservesOriginAndConfig: true, directory: options.dir })
})

test('failed daemon launch does not rewrite the Agent configuration', async () => {
  const options = fixture('failed-launch')
  const file = path.join(options.homeDir, '.config/opencode/opencode.json')
  const original = JSON.stringify({ provider: { mock: { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'http://127.0.0.1:9999/v1' } } } })
  write(file, original)
  await assert.rejects(installProxy({ ...options, agents: ['opencode'], nodePath: path.join(options.dir, 'missing-node.exe') }), { code: 'ENOENT' })
  assert.equal(fs.readFileSync(file, 'utf8'), original)
  assert.equal(fs.existsSync(path.join(options.insightDir, 'inference-proxy/config-state.json')), false)
  reports.push({ case: 'failed-launch', configUnchanged: true, noPublishedRoutes: true })
})

test.after(() => {
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify({ platform: process.platform, node: process.version, reports }, null, 2))
  console.log(`REPORT=${path.join(root, 'report.json')}`)
})
