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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import test from 'node:test'
const require = createRequire(import.meta.url)
const { runProcess } = require('../services/executor/src/index.cjs')
function readClientConfig(raw: Record<string, unknown>, contents?: string, overrides: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-mcts-env-'))
  try {
    fs.mkdirSync(path.join(root, 'client'))
    fs.mkdirSync(path.join(root, 'workdir'))
    fs.writeFileSync(path.join(root, 'client', 'config.json'), JSON.stringify(raw))
    if (contents !== undefined) fs.writeFileSync(path.join(root, '.env'), contents)
    const env: NodeJS.ProcessEnv = { ...process.env, AGENT_INSIGHT_HOME: root, DATABASE_URL: 'file:process.db' }
    delete env.AGENT_INSIGHT_DATA_DIR
    for (const key of ['AGENT_INSIGHT_MCTS_REPO_DIR', 'AGENT_INSIGHT_MCTS_PYTHON', 'AGENT_INSIGHT_MCTS_TRACE_LAUNCHER']) delete env[key]
    Object.assign(env, overrides)
    const result = spawnSync(process.execPath, ['-e', `
      const client = require(${JSON.stringify(path.resolve(__dirname, '../scripts/reliability-client.cjs'))});
      const cfg = client.loadConfig();
      process.stdout.write(JSON.stringify({
        repo: cfg.mctsRepoDir, python: cfg.mctsPython, launcher: cfg.mctsTraceLauncher,
        clientId: cfg.clientId, credential: cfg.deviceCredential, database: process.env.DATABASE_URL,
      }));
    `], { cwd: path.join(root, 'workdir'), env, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return { config: JSON.parse(result.stdout), root }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('MCTS client reads shared .env paths outside its cwd and preserves registered credentials', () => {
  const { config } = readClientConfig({ clientId: 'fixture-client', deviceCredential: 'fixture-device' }, [
    '# MCTS deployment paths',
    'export AGENT_INSIGHT_MCTS_REPO_DIR="/srv/MCTS # workspace" # quoted path',
    "AGENT_INSIGHT_MCTS_PYTHON='/srv/python env/bin/python'",
    'AGENT_INSIGHT_MCTS_TRACE_LAUNCHER=/srv/collector/run.cjs # inline comment',
    'DATABASE_URL=file:unrelated-platform.db',
  ].join('\r\n'))
  assert.deepEqual(config, {
    repo: '/srv/MCTS # workspace', python: '/srv/python env/bin/python', launcher: '/srv/collector/run.cjs',
    clientId: 'fixture-client', credential: 'fixture-device', database: 'file:process.db',
  })
})

test('MCTS client resolves process environment before .env before JSON configuration', () => {
  const { config } = readClientConfig({
    mctsRepoDir: '/json/MCTS', mctsPython: '/json/python', mctsTraceLauncher: '/json/run.cjs',
  }, 'AGENT_INSIGHT_MCTS_REPO_DIR=/file/MCTS\nAGENT_INSIGHT_MCTS_PYTHON=/file/python\n', {
    AGENT_INSIGHT_MCTS_REPO_DIR: '/process/MCTS',
  })
  assert.equal(config.repo, '/process/MCTS')
  assert.equal(config.python, '/file/python')
  assert.equal(config.launcher, '/json/run.cjs')
})

test('MCTS client keeps JSON and collector defaults when .env is missing or empty', () => {
  for (const contents of [undefined, 'AGENT_INSIGHT_MCTS_REPO_DIR=\nAGENT_INSIGHT_MCTS_PYTHON=\n']) {
    const { config, root } = readClientConfig({ mctsRepoDir: '/json/MCTS' }, contents)
    assert.equal(config.repo, '/json/MCTS')
    assert.equal(config.python, '')
    assert.equal(config.launcher, path.join(root, 'collectors', 'mcts-xgovernor-proxy', 'run.cjs'))
  }
})

test('process group cancellation sends SIGINT and lets child clean up', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcts-cancel-'))
  const marker = path.join(root, 'cleaned')
  const script = path.join(root, 'child.cjs')
  fs.writeFileSync(script, `process.on('SIGINT', () => { require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'yes'); process.exit(130) }); setInterval(() => {}, 100)`)
  const controller = new AbortController()
  try {
    const run = runProcess(process.execPath, [script], {
      signal: controller.signal, killProcessGroup: true, abortSignal: 'SIGINT', terminateGraceMs: 2_000,
    })
    await new Promise(resolve => setTimeout(resolve, 250))
    controller.abort()
    await assert.rejects(run)
    assert.equal(fs.readFileSync(marker, 'utf8'), 'yes')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
