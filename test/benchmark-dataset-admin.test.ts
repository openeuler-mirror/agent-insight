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
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('startup imports local and Hub presets before any workspace account exists', async t => {
  const previousHome = process.env.AGENT_INSIGHT_HOME
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-preset-'))
  process.env.AGENT_INSIGHT_HOME = testDir
  t.after(() => {
    if (previousHome === undefined) delete process.env.AGENT_INSIGHT_HOME
    else process.env.AGENT_INSIGHT_HOME = previousHome
    fs.rmSync(testDir, { recursive: true, force: true })
  })
  const controller = path.join(testDir, 'controller')
  fs.writeFileSync(controller, 'a'.repeat(64), { mode: 0o600 })
  const fixture = `
import sys
from pathlib import Path
from services.storage.control import SQLiteControlStore
from services.storage.trace_service import TraceRuntime, create_server
from services.storage.tests.test_trace_service import QueryFacts
root = Path(sys.argv[1])
control = SQLiteControlStore(root / 'core.db')
control.initialize()
runtime = TraceRuntime(control, QueryFacts(), cursor_secret=b'private-unit-test-cursor-secret', controller_key_file=root/'controller')
server = create_server(runtime, port=0)
print(server.server_port, flush=True)
server.serve_forever()
`
  const server = spawn('python3', ['-u', '-c', fixture, testDir], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => server.kill())
  const port = await new Promise<string>((resolve, reject) => {
    server.once('error', reject)
    server.once('exit', code => reject(new Error('Storage Core fixture exited: ' + code)))
    server.stdout.once('data', chunk => resolve(String(chunk).trim()))
  })
  const storageEnv = { AGENT_INSIGHT_STORAGE_CORE_URL: 'http://127.0.0.1:' + port, AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE: controller }
  for (const [key, value] of Object.entries(storageEnv)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  const configDir = path.join(testDir, 'storage', 'core')
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(path.join(configDir, 'external-service.json'), JSON.stringify({
    port: Number(port), controller_key_file: controller,
  }), { mode: 0o600 })
  const cliEnv = { ...process.env }
  delete cliEnv.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE
  delete cliEnv.AGENT_INSIGHT_STORAGE_CORE_URL
  delete cliEnv.AGENT_INSIGHT_STORAGE_CORE_IDENTITY_FILE
  const startupConfigDir = path.join(testDir, 'startup-config')
  const startupTask = path.join(startupConfigDir, 'startup-task')
  fs.mkdirSync(startupConfigDir)
  fs.mkdirSync(path.join(startupTask, 'tests'), { recursive: true })
  fs.writeFileSync(path.join(startupTask, 'instruction.md'), 'do work')
  fs.writeFileSync(path.join(startupTask, 'tests/test.sh'), 'echo fixture')
  fs.writeFileSync(path.join(startupTask, 'task.toml'), '[verifier]\nenvironment_mode="separate"\n')
  const writeStartupConfig = (datasets: unknown[]) => {
    fs.writeFileSync(path.join(startupConfigDir, 'platform.local.yaml'), JSON.stringify({ benchmarks: { datasets } }))
  }
  const importUnit = fs.readFileSync('deploy/systemd/agent-insight-benchmark-import@.service', 'utf8')
  assert.match(importUnit, /^After=%i\.service$/m)
  assert.match(importUnit, /^WantedBy=%i\.service$/m)
  const start = importUnit.match(/^ExecStart=\/usr\/bin\/env node (.+)$/m)
  assert.ok(start)
  const autoImport = () => spawnSync(process.execPath, start[1].split(' '), {
    env: { ...cliEnv, AGENT_INSIGHT_CONFIG_DIR: startupConfigDir, PATH: startupConfigDir + path.delimiter + process.env.PATH },
    encoding: 'utf8',
  })
  const enabled = { source: 'startup-task', autoImport: true }
  writeStartupConfig([
    { source: 'missing-disabled', autoImport: false },
    { source: 'missing-without-opt-in' },
    { source: 'missing-enabled', autoImport: true },
    enabled,
  ])
  const firstStartup = autoImport()
  assert.equal(firstStartup.status, 1, firstStartup.stderr)
  assert.match(firstStartup.stderr, /missing-enabled.*数据集来源不存在/)
  assert.doesNotMatch(firstStartup.stderr, /missing-disabled|missing-without-opt-in/)
  assert.match(firstStartup.stdout, /startup-task 已导入 1 道题/)
  const { readHarborPreset } = await import('@/lib/benchmark/preset-catalog')
  const bootstrapped = await readHarborPreset('startup-task')
  assert.ok(bootstrapped)
  const startupVersion = String(bootstrapped.source.datasetVersion)
  const effectiveConfig = path.join(testDir, 'data/harbor/datasets', startupVersion, 'startup-task/task.toml')
  assert.equal(fs.readFileSync(effectiveConfig, 'utf8'), fs.readFileSync(path.join(startupTask, 'task.toml'), 'utf8'))

  fs.renameSync(startupTask, path.join(startupConfigDir, 'source-moved'))
  writeStartupConfig([enabled])
  const secondStartup = autoImport()
  assert.equal(secondStartup.status, 0, secondStartup.stderr)
  assert.match(secondStartup.stdout, /startup-task 已就绪.*跳过/)
  assert.deepEqual(await readHarborPreset('startup-task'), bootstrapped)

  const cli = path.join(startupConfigDir, 'harbor')
  fs.writeFileSync(cli, `#!/bin/sh
set -eu
if [ "$3" = "--help" ]; then echo --export; exit 0; fi
test "$1 $2 $3 $4 $5" = "datasets download org/issues@v1 --export --output-dir"
mkdir -p "$6/issues"
cp -R "$AGENT_INSIGHT_CONFIG_DIR/source-moved" "$6/issues/issue-1"
cp -R "$AGENT_INSIGHT_CONFIG_DIR/source-moved" "$6/issues/issue-2"
`, { mode: 0o755 })
  writeStartupConfig([{ hub: 'org/issues@v1', autoImport: true }])
  const fromHub = autoImport()
  assert.equal(fromHub.status, 0, fromHub.stderr)
  assert.match(fromHub.stdout, /issues 已导入 2 道题/)
  const hubDataset = await readHarborPreset('issues')
  assert.ok(hubDataset)
  assert.equal(hubDataset.source.hub, 'org/issues@v1')
  const managedBin = path.join(testDir, 'harbor-runtime', 'bin')
  fs.mkdirSync(managedBin, { recursive: true })
  const downloadScript = fs.readFileSync(cli, 'utf8')
  fs.writeFileSync(path.join(managedBin, 'harbor'), downloadScript.replace(
    'set -eu\n',
    'set -eu\nif [ "$1" = "--version" ]; then echo 0.27.0; exit 0; fi\n',
  ), { mode: 0o755 })
  fs.writeFileSync(path.join(managedBin, 'python'), '#!/bin/sh\necho 0.27.0\n', { mode: 0o755 })
  fs.writeFileSync(cli, '#!/bin/sh\nexit 1\n')
  writeStartupConfig([{ name: 'managed-issues', hub: 'org/issues@v1', autoImport: true }])
  const fromManaged = autoImport()
  assert.equal(fromManaged.status, 0, fromManaged.stderr)
  assert.match(fromManaged.stdout, /managed-issues (已导入|复用) 2 道题/)

  fs.renameSync(managedBin, path.join(testDir, 'retired-harbor-bin'))
  fs.writeFileSync(path.join(startupConfigDir, 'uv'), `#!/bin/sh
set -eu
case "$1" in
  --version) echo fixture-uv ;;
  venv)
    mkdir -p "$4/bin"
    cp "$AGENT_INSIGHT_HOME/retired-harbor-bin/harbor" "$4/bin/harbor"
    cp "$AGENT_INSIGHT_HOME/retired-harbor-bin/python" "$4/bin/python"
    ;;
  pip) test "$2" = install && test "$5" = harbor==0.27.0 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  writeStartupConfig([{ name: 'new-runtime-issues', hub: 'org/issues@v1', autoImport: true }])
  const fromFreshRuntime = autoImport()
  assert.equal(fromFreshRuntime.status, 0, fromFreshRuntime.stderr)
  assert.match(fromFreshRuntime.stdout, /Harbor CLI 安装完成/)
  assert.match(fromFreshRuntime.stdout, /new-runtime-issues 已导入 2 道题/)
  assert.ok(fs.lstatSync(path.join(managedBin, 'harbor')).isSymbolicLink())

  fs.renameSync(managedBin, path.join(testDir, 'unavailable-harbor-bin'))
  writeStartupConfig([{ hub: 'org/issues@v1', autoImport: true }])
  const restart = autoImport()
  assert.equal(restart.status, 0, restart.stderr)
  assert.match(restart.stdout, /issues 已就绪.*跳过/)
  assert.doesNotMatch(restart.stdout, /安装 Harbor CLI|从 Hub 下载/)
  assert.equal((await readHarborPreset('issues'))?.caseCount, 2)
})

test('Verified identity requires the full official list or a validated subset declaration', async () => {
  const { verifiedDatasetKey } = await import('@/lib/benchmark/verified-dataset')
  const { default: ids } = await import('@/lib/benchmark/swe-bench-verified-ids.json')
  const key = 'swe-bench/swe-bench-verified'
  const cases = ids.map(id => ({ taskId: 'swe-bench/' + id }))
  const flask = { taskId: 'swe-bench/pallets__flask-5014' }
  assert.equal(verifiedDatasetKey(cases), key)
  assert.equal(verifiedDatasetKey([flask]), undefined)
  assert.equal(verifiedDatasetKey([{ ...flask, benchmarkKey: key }]), key)
  assert.equal(verifiedDatasetKey([flask], key + '@v1'), key)
  const shared = { taskId: 'swe-bench/astropy__astropy-12907' }
  assert.equal(verifiedDatasetKey([{ ...shared, benchmarkKey: key }]), key)
  assert.equal(verifiedDatasetKey([shared], 'swe-bench/swe-bench-lite'), undefined)
  assert.equal(verifiedDatasetKey([...cases.slice(1), cases[1]]), undefined)
  assert.throws(() => verifiedDatasetKey([{ taskId: 'other', benchmarkKey: key }]), /官方 Verified 题号/)
})
