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
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'

import { createIsolatedDatabase } from './helpers/isolated-database'

const database = createIsolatedDatabase()
const { GET } = require('@/app/api/ingest/setup/bundle/route') as typeof import('@/app/api/ingest/setup/bundle/route')
const { createInstallToken, registerClient } = require('@/lib/reliability/client-registry') as typeof import('@/lib/reliability/client-registry')
const { prisma } = require('@/lib/storage/prisma') as typeof import('@/lib/storage/prisma')
test.after(async () => { await prisma.$disconnect(); database.dispose() })

const repositoryRoot = path.resolve(__dirname, '..')
const clientFiles = [
  'scripts/agent-insight-home.cjs',
  'scripts/install-ras-client.js',
  'scripts/client-process.cjs',
  'scripts/reliability-client.cjs',
  'scripts/jiuwen-experiment-runtime.cjs',
  'scripts/jiuwen-enterprise-ws.cjs',
  'scripts/xgovernor.cjs',
  'scripts/ordinary-experiment-state.cjs',
  'scripts/skill-experiment-workspace.cjs',
  'scripts/skill-deployment-runtime.cjs',
  'scripts/opencode-connection-config.cjs',
  'scripts/agent-run-diagnostics.cjs',
  'scripts/opencode-experiment-events.cjs',
  'scripts/opencode-experiment-events.mjs',
  'scripts/opencode-experiment-events-v2.mjs',
  'scripts/opencode-runtime.cjs',
  'scripts/ws-client.cjs',
  'scripts/install-fault-injection.js',
  'scripts/lib/fi-python-runtime.cjs',
  'scripts/fi-worker.js',
  'packages/project-config/index.cjs',
  'packages/project-config/execution.cjs',
  'packages/project-config/execution/local.cjs',
  'packages/project-config/execution/xgovernor.cjs',
  'packages/project-config/yaml.cjs',
  'packages/benchmark-protocol/execution.cjs',
  'packages/benchmark-protocol/environment.cjs',
  'scripts/agent-trace-collectors/shared/trace-transport.cjs',
  'config/benchmark/executor.yaml',
  'services/executor/src/index.cjs',
  'services/executor/src/harbor-backend.cjs',
  'services/harbor/benchmark.py',
  'services/harbor/swe_raw/sitecustomize.py',

  'services/harbor/atif_trace.py',
  'services/executor/src/harbor-traces.cjs',
  'services/harbor/harness_cache.py',
  'services/harbor/jiuwen-runtime.Dockerfile',
  'services/harbor/jiuwen-runtime.lock',
  'services/harbor/jiuwen_agent.py',
  'services/harbor/jiuwen_enterprise_agent.py',
  'services/harbor/jiuwen_enterprise_ws.cjs',
  'services/harbor/enterprise_rail/__init__.py',
  'services/harbor/enterprise_rail/rail.py',
  'services/harbor/enterprise_rail/bridge.py',
  'services/harbor/enterprise_rail/client_config.py',
  'services/harbor/jiuwen_sandbox.py',
  'scripts/jiuwen_extension/extension.py',
  'scripts/jiuwen_extension/extension.yaml',
  'services/harbor/opencode_v2.py',
  'services/harbor/opencode_profile.py',
  'services/harbor/opencode_host.py',
  'services/harbor/opencode_host_bridge.ts',
  'services/harbor/xiaoo_agent.py',
  ...['manifest.js', 'hooks.json', 'hooker_main.py', 'otel_trace.py', 'otel_spans.py', 'otlp_http.py', 'session_ids.py']
    .map(file => `scripts/xiaoo-trace-collector/${file}`),

  'services/executor/src/runtime-options.cjs',
  'services/executor/src/execution-backend.cjs',
  'services/executor/src/execution-config.cjs',
  'services/executor/src/execution-protocol.cjs',
  'services/executor/src/local-profile.cjs',
  'services/executor/src/xgovernor/profile.cjs',
  'services/executor/src/environment/worker.cjs',
  'services/executor/src/environment/task-runner.cjs',
  'services/executor/src/environment/services.cjs',
  'services/executor/src/environment/benchmark-runtime.cjs',
  'services/executor/src/environment/opencode-tools.cjs',
  'services/executor/src/environment/datasets/reliability.cjs',
  'services/executor/src/xgovernor/dependency-manager.cjs',
  'services/executor/src/xgovernor/installation.cjs',
  'services/executor/src/xgovernor/artifact-identity.cjs',
  'services/executor/src/xgovernor/client.cjs',
  'services/executor/src/xgovernor/trace.cjs',
  'services/executor/src/xgovernor/capture-worker.cjs',
  'packages/agent-runtime/index.cjs',
  'packages/agent-runtime/loader.cjs',
  'services/executor/runtimes/mcts/runtime.yaml',
  'services/executor/runtimes/opencode/runtime.yaml',
  'services/executor/src/mcts-config.cjs',
  'services/executor/src/git-source.cjs',
  'services/executor/src/git-source-workspace.cjs',
  'agent_ras/platform_adapter/opencode/config_sync.js',
  'agent_fault_injection/pyproject.toml',
]

function usePackageRoot(t: TestContext, root: string) {
  const previousRoot = process.env.AGENT_INSIGHT_PACKAGE_ROOT
  const previousUser = process.env.AGENT_INSIGHT_DEFAULT_INGEST_USER
  process.env.AGENT_INSIGHT_PACKAGE_ROOT = root
  process.env.AGENT_INSIGHT_DEFAULT_INGEST_USER = 'setup-bundle-test'
  t.after(() => {
    if (previousRoot === undefined) delete process.env.AGENT_INSIGHT_PACKAGE_ROOT
    else process.env.AGENT_INSIGHT_PACKAGE_ROOT = previousRoot
    if (previousUser === undefined) delete process.env.AGENT_INSIGHT_DEFAULT_INGEST_USER
    else process.env.AGENT_INSIGHT_DEFAULT_INGEST_USER = previousUser
  })
}

test('standalone cwd still serves complete client and RAS archives from the package root', async (t) => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-bundle-'))
  const previousCwd = process.cwd()
  const standalone = path.join(temporary, '.next', 'standalone')
  fs.mkdirSync(standalone, { recursive: true })
  usePackageRoot(t, repositoryRoot)
  process.chdir(standalone)
  t.after(() => {
    process.chdir(previousCwd)
    fs.rmSync(temporary, { recursive: true, force: true })
  })

  for (const [name, required] of [
    ['client', clientFiles],
    ['ras', [
      'scripts/agent-insight-home.cjs',
      'scripts/install-ras.js',
      'scripts/xiaoo-trace-collector/install.js',
      'scripts/xiaoo-trace-collector/manifest.js',
      'scripts/xiaoo-trace-collector/hooks.json',
      'scripts/xiaoo-trace-collector/otel_spans.py',
      'agent_ras/platform_adapter/opencode/plugin.js',
    ]],
  ] as const) {
    const response = await GET(new Request(`http://localhost/api/ingest/setup/bundle?name=${name}`))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const archive = Buffer.from(await response.arrayBuffer())
    const listing = spawnSync('tar', ['-tzf', '-'], { input: archive, encoding: 'utf8' })
    assert.equal(listing.status, 0, listing.stderr)
    const entries = new Set(listing.stdout.split('\n'))
    for (const file of required) {
      assert.ok(entries.has(file), `${name} bundle must contain ${file}`)
      const extracted = spawnSync('tar', ['-xzOf', '-', file], { input: archive })
      assert.equal(extracted.status, 0, extracted.stderr.toString())
      assert.deepEqual(extracted.stdout, fs.readFileSync(path.join(repositoryRoot, file)))
    }
  }
})

test('incomplete client bundle returns missing entries instead of a partial archive', async (t) => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-bundle-missing-'))
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  usePackageRoot(t, temporary)
  for (const file of clientFiles.filter((file) => !file.startsWith('services/executor/src/'))) {
    const target = path.join(temporary, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, 'fixture')
  }
  const response = await GET(new Request('http://localhost/api/ingest/setup/bundle?name=client'))
  assert.equal(response.status, 503)
  assert.deepEqual((await response.json()).missing, ['services/executor/src'])
})

test('upgraded executor loads Harbor from an existing ES-module runtime directory', async (t) => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-executor-policy-'))
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  usePackageRoot(t, repositoryRoot)
  const source = path.join(temporary, 'source')
  const home = path.join(temporary, 'home')
  const runtime = path.join(home, 'client', 'runtime')
  const legacyManifest = path.join(runtime, 'package.json')
  fs.mkdirSync(source)
  fs.mkdirSync(path.join(runtime, 'lib'), { recursive: true })
  fs.writeFileSync(legacyManifest, '{"type":"module"}\n')
  fs.copyFileSync(path.join(repositoryRoot, 'scripts/lib/fi-python-runtime.cjs'), path.join(runtime, 'lib/fi-python-runtime.js'))
  const response = await GET(new Request('http://localhost/api/ingest/setup/bundle?name=client'))
  assert.equal(response.status, 200)
  const archive = Buffer.from(await response.arrayBuffer())
  const extraction = spawnSync('tar', ['-xzf', '-', '-C', source], { input: archive })
  assert.equal(extraction.status, 0, extraction.stderr.toString())
  const installed = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(source, 'scripts/install-ras-client.js'))}).installRuntime()`], {
    env: { ...process.env, AGENT_INSIGHT_HOME: home }, encoding: 'utf8',
  })
  assert.equal(installed.status, 0, installed.stderr)
  assert.deepEqual(JSON.parse(fs.readFileSync(legacyManifest, 'utf8')), { type: 'module' })
  for (const name of ['linux-amd64', 'linux-arm64', 'THIRD-PARTY-LICENSES.txt']) {
    const file = path.join('opencode-tools', 'bin', name)
    const installedFile = path.join(home, 'client/runtime/executor/harbor', file)
    assert.equal(fs.existsSync(path.join(source, 'services/harbor', file)), false)
    assert.equal(fs.existsSync(installedFile), false)
  }
  fs.renameSync(source, path.join(temporary, 'moved-source'))
  const executorDir = path.join(runtime, 'executor')
  const loaded = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict')
    const path = require('node:path')
    const dir = ${JSON.stringify(executorDir)}
    assert.equal(typeof require(path.join(dir, '../opencode-connection-config.cjs')).loadOpenCodeConnectionConfig, 'function')
    assert.equal(typeof require(path.join(dir, '../xgovernor.cjs')).run, 'function')
    const { createBenchmarkExecutor } = require(path.join(dir, 'index.cjs'))
    const executor = createBenchmarkExecutor({
      clientId: 'fixture', deviceCredential: 'fixture', insightBaseUrl: 'http://localhost',
      baseDir: ${JSON.stringify(path.join(home, 'client'))}, agentInsightHome: ${JSON.stringify(home)},
      runAgent: async () => { throw new Error('Agent must not execute') },
    })
    assert.equal(executor.runner.backend.script, require('node:fs').realpathSync(path.join(dir, 'harbor', 'benchmark.py')))
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor', 'harness_cache.py')), true)
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor', 'jiuwen-runtime.Dockerfile')), true)
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor', 'jiuwen-runtime.lock')), true)
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor', 'atif_trace.py')), true)
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor', 'jiuwen_agent.py')), true)
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor', 'opencode_v2.py')), true)
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor', 'xiaoo_agent.py')), true)
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor', 'xiaoo-trace-collector', 'hooker_main.py')), true)
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor', 'xiaoo-trace-collector', 'hooks.json')), true)
    assert.equal(require('node:fs').existsSync(path.join(dir, 'harbor')), true)
    const { loadEnvironmentAdapter } = require(path.join(dir, 'environment/registry.cjs'))
    assert.equal(typeof loadEnvironmentAdapter('harbor').checkEnvironment, 'function')
    assert.throws(() => loadEnvironmentAdapter('zsoft-l1'), { code: 'ENVIRONMENT_ADAPTER_UNAVAILABLE' })
    assert.equal(typeof loadEnvironmentAdapter('reliability').checkEnvironment, 'function')
    assert.equal(typeof require(path.join(dir, 'environment/services.cjs')).createServices, 'function')
    assert.equal(typeof require(path.join(dir, '../lib/fi-python-runtime.cjs')).ensureManagedFiRuntime, 'function')
    executor.close()
  `], { encoding: 'utf8' })
  assert.equal(loaded.status, 0, loaded.stderr)
})

test('Benchmark preparation installs and reuses its runtime with no system CLI', { skip: process.platform === 'win32' }, (t) => {
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-benchmark-runtime-')))
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  const tools = path.join(temporary, 'tools')
  const runtime = path.join(temporary, 'runtime')
  fs.mkdirSync(tools)
  fs.writeFileSync(path.join(tools, 'docker'), '#!/bin/sh\n[ "$FIXTURE_DOCKER_UNAVAILABLE" != "1" ]\n', { mode: 0o700 })
  fs.writeFileSync(path.join(tools, 'uv'), `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
if (args[0] === 'venv') {
  const bin = path.join(args.at(-1), 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'python'), '#!/bin/sh\\nexit 0\\n', { mode: 0o700 })
} else if (args[0] === 'pip') {
  const version = args.at(-1).split('==')[1]
  const script = '#!/bin/sh\\ncase "$1" in\\n  --version) echo "' + version + '";;\\n  agents) echo \\'["codex"]\\';;\\nesac\\n'
  fs.writeFileSync(path.join(path.dirname(args[3]), 'harbor'), script, { mode: 0o700 })
}
`, { mode: 0o700 })
  const result = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs')
    const assert = require('node:assert/strict')
    const { prepareEnvironment } = require('./services/executor/src/environment/registry.cjs')
    const { benchmarkRuntime, checkEnvironment } = require('./services/executor/src/environment/datasets/harbor.cjs')
    const root = process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME
    const context = { dataset: { adapterKey: 'harbor' }, platform: 'codex', agent: 'codex' }
    const services = { checkAgent: async () => [] }
    const progress = []
    const report = async update => progress.push(update)
    ;(async () => {
      process.env.FIXTURE_DOCKER_UNAVAILABLE = '1'
      const unavailable = await prepareEnvironment(context, services, report)
      assert.equal(unavailable.state, 'needs_action')
      assert.match(unavailable.issues[0].message, /无法连接执行机的 Docker/)
      assert.equal(fs.existsSync(root), false)
      delete process.env.FIXTURE_DOCKER_UNAVAILABLE
      assert.deepEqual((await checkEnvironment(context, services)).prepare, ['benchmark-runtime'])
      assert.equal(fs.existsSync(root), false)
      assert.equal((await prepareEnvironment(context, services, report)).state, 'ready')
      assert.deepEqual(progress.filter(update => update.state === 'preparing'),
        [{ state: 'preparing', durationHint: 'first_install_minutes' }])
      const installed = benchmarkRuntime()
      assert.ok(installed.cli.startsWith(root + '/'))
      assert.ok(installed.python.startsWith(root + '/'))
      progress.length = 0
      assert.equal((await prepareEnvironment(context, services, report)).state, 'ready')
      assert.deepEqual(progress, [{ state: 'checking' }])
      assert.deepEqual(benchmarkRuntime(), installed)
      assert.equal(fs.readdirSync(root).filter(name => name.startsWith('runtime-')).length, 1)
    })().catch(error => { console.error(error.message); process.exitCode = 1 })
  `], {
    cwd: repositoryRoot,
    env: { NODE_ENV: 'test', PATH: tools, AGENT_INSIGHT_BENCHMARK_RUNTIME: runtime, AGENT_INSIGHT_HOME: temporary },
    encoding: 'utf8', timeout: 10_000,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, '')
})

test('OpenCode tool preparation downloads only allowed files using the device credential and reuses verified cache', { skip: process.platform === 'win32' }, async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-opencode-tools-'))
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  usePackageRoot(t, temporary)
  const previous = process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME
  process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME = path.join(temporary, 'client-runtime')
  const previousPath = process.env.PATH
  const commands = path.join(temporary, 'commands')
  fs.mkdirSync(commands)
  for (const [name, script] of Object.entries({
    docker: 'exit 0',
    python3: 'exit 0',
    harbor: `if [ "$1" = agents ]; then echo '["codex"]'; fi`,
    opencode: 'echo 2.2.0',
  })) fs.writeFileSync(path.join(commands, name), `#!/bin/sh\n${script}\n`, { mode: 0o700 })
  process.env.PATH = commands
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME
    else process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME = previous
    if (previousPath === undefined) delete process.env.PATH
    else process.env.PATH = previousPath
  })
  const artifacts = path.join(temporary, 'services/harbor/opencode-tools/bin')
  fs.mkdirSync(artifacts, { recursive: true })
  const files = ['linux-amd64', 'linux-arm64', 'THIRD-PARTY-LICENSES.txt']
  for (const file of files) fs.writeFileSync(path.join(artifacts, file), `built ${file}`)
  const { installToken } = await createInstallToken({ user: 'setup-opencode-tools-test' })
  const client = await registerClient({ installToken, hostname: 'opencode-tools-client' })
  const route = 'http://localhost/insight/api/ingest/setup/bundle?name=opencode-tools'
  const headers = { authorization: `Bearer ${client.deviceCredential}`, 'x-agent-insight-client-id': client.clientId }
  assert.equal((await GET(new Request(`${route}&file=linux-amd64`))).status, 401)
  assert.equal((await GET(new Request(`${route}&file=linux-amd64`, { headers: { ...headers, 'x-agent-insight-client-id': 'mismatch' } }))).status, 403)
  assert.equal((await GET(new Request(`${route}&file=..%2Fsecret`, { headers }))).status, 400)
  const sample = await GET(new Request(`${route}&file=linux-amd64`, { headers }))
  assert.equal(sample.headers.get('x-artifact-sha256'), createHash('sha256').update('built linux-amd64').digest('hex'))

  const fetchOriginal = globalThis.fetch
  let corrupt = true
  const requested: string[] = []
  globalThis.fetch = async (input, options) => {
    const request = new Request(input, options)
    assert.ok(request.url.startsWith(route))
    assert.equal(request.redirect, 'error')
    const file = new URL(request.url).searchParams.get('file')!
    requested.push(file)
    const response = await GET(request)
    return corrupt && file === 'linux-arm64'
      ? new Response('bad', { status: response.status, headers: response.headers }) : response
  }
  t.after(() => { globalThis.fetch = fetchOriginal })
  const { readyOpenCodeTools } = require('../services/executor/src/environment/opencode-tools.cjs')
  const { prepareEnvironment } = require('../services/executor/src/environment/registry.cjs')
  const { createServices } = require('../services/executor/src/environment/services.cjs')
  const cfg = { insightBaseUrl: 'http://localhost/insight/', clientId: client.clientId, deviceCredential: client.deviceCredential }
  const services = createServices({ cfg })
  const targetServices = { ...services, checkHarborOpenCode: async (agent: string) => {
    assert.equal(agent, 'opencode-host.build')
    return []
  } }
  const prepare = (platform: string, agent: string, report = async (_progress: { state: string; durationHint?: string }) => {}) =>
    prepareEnvironment({ dataset: { adapterKey: 'harbor' }, platform, agent }, targetServices, report)
  assert.equal((await prepare('codex', 'codex')).state, 'ready')
  assert.deepEqual(requested, [])
  const progress: string[] = []
  assert.equal((await prepare('opencode', 'build', async update => { progress.push(update.state) })).state, 'ready')
  assert.deepEqual(progress, ['checking'])
  assert.deepEqual(requested, [])
  await assert.rejects(services.prepareOpenCodeTools(), { code: 'ENVIRONMENT_OPENCODE_TOOLS_DOWNLOAD_FAILED' })
  assert.equal(await readyOpenCodeTools(), null)
  corrupt = false
  requested.length = 0
  await services.prepareOpenCodeTools()
  const cache = await readyOpenCodeTools()
  assert.ok(cache)
  assert.deepEqual(requested, files)
  assert.equal(fs.readFileSync(path.join(cache, 'linux-arm64'), 'utf8'), 'built linux-arm64')
  await services.prepareOpenCodeTools()
  assert.deepEqual(requested, files)
})

test('an existing RAS installer alone cannot produce a successful RAS bundle', async (t) => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-bundle-ras-'))
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  usePackageRoot(t, temporary)
  fs.mkdirSync(path.join(temporary, 'scripts'))
  fs.writeFileSync(path.join(temporary, 'scripts/install-ras.js'), 'fixture')
  const response = await GET(new Request('http://localhost/api/ingest/setup/bundle?name=ras'))
  assert.equal(response.status, 503)
  assert.deepEqual(
    (await response.json()).missing,
    ['scripts/agent-insight-home.cjs', 'scripts/xiaoo-trace-collector', 'agent_ras'],
  )
})

test('bundle whitelist and authentication still apply with a configured package root', async (t) => {
  usePackageRoot(t, repositoryRoot)
  for (const name of ['../scripts', '__proto__', 'constructor']) {
    const response = await GET(new Request(`http://localhost/api/ingest/setup/bundle?name=${name}`))
    assert.equal(response.status, 400)
  }
  delete process.env.AGENT_INSIGHT_DEFAULT_INGEST_USER
  const response = await GET(new Request('http://localhost/api/ingest/setup/bundle?name=client'))
  assert.equal(response.status, 401)
})
