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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const startScript = path.resolve('scripts/start.sh')

test('startup help documents the default Harbor dataset import and local override', () => {
  const help = spawnSync('bash', [startScript, '--help'], { encoding: 'utf8' })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /autoImport: true in platform\.yaml/)
  assert.match(help.stdout, /platform\.local\.yaml can override the dataset list/)
  assert.match(help.stdout, /--port PORT/)
})

test('start.sh accepts a one-shot port override before startup side effects', () => {
  const managedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-insight-start-port-'))
  fs.writeFileSync(path.join(managedHome, '.env'), 'AGENT_INSIGHT_PORT=3100\n', 'utf8')
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, AGENT_INSIGHT_HOME: managedHome, AGENT_INSIGHT_PORT: 'invalid' }
    delete env.PORT
    delete env.AGENT_INSIGHT_DATA_DIR
    const result = spawnSync('bash', [startScript], { encoding: 'utf8', env })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /AGENT_INSIGHT_PORT \/ --port 必须是 1 到 65535 的整数：invalid/)
    assert.doesNotMatch(result.stdout, /Syncing database schema/)

    const cli = spawnSync('bash', [startScript, '--port', 'also-invalid'], {
      encoding: 'utf8',
      env: { ...env, AGENT_INSIGHT_PORT: '3100' },
    })
    assert.notEqual(cli.status, 0)
    assert.match(cli.stderr, /AGENT_INSIGHT_PORT \/ --port 必须是 1 到 65535 的整数：also-invalid/)
    assert.doesNotMatch(cli.stdout, /Syncing database schema/)
  } finally {
    fs.rmSync(managedHome, { recursive: true, force: true })
  }
})

test('start.sh refuses implicit provisioning when an obsolete Web database target is configured', () => {
  const managedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-insight-start-sqlite-'))
  const missingDir = path.join(managedHome, 'missing', 'nested')
  fs.writeFileSync(path.join(managedHome, '.env'), `DATABASE_URL=file:${missingDir}/test.db\n`, 'utf8')
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, AGENT_INSIGHT_HOME: managedHome }
    delete env.AGENT_INSIGHT_DATA_DIR
    delete env.DATABASE_URL
    delete env.AGENT_INSIGHT_STORAGE_CORE_URL
    delete env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE
    const config = path.join(managedHome, 'missing-storage.json')
    const result = spawnSync('bash', [startScript, '--port', '31999', '--config', config], { encoding: 'utf8', env })
    assert.notEqual(result.status, 0)
    assert.ok(result.stderr.includes(`缺少 ${config}`), result.stderr)
    assert.match(result.stderr, /control 与 clickhouse/)
    assert.equal(fs.existsSync(missingDir), false)
    assert.doesNotMatch(result.stdout, /Clearing Next\.js build cache/)
    assert.doesNotMatch(result.stdout, /Syncing database schema/)
  } finally {
    fs.rmSync(managedHome, { recursive: true, force: true })
  }
})
