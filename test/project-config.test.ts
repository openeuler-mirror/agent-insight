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
import test from 'node:test'
import { createRequire } from 'node:module'
import { loadProjectConfig } from '../packages/project-config/index.cjs'
const require = createRequire(import.meta.url)

function fixture(t: any) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'project-config-'))
  const configDir = path.join(root, 'config', 'benchmark')
  fs.mkdirSync(configDir, { recursive: true })
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(configDir, name), typeof value === 'string' ? value : JSON.stringify(value))
  return { root, configDir, write, options: { configDir, env: {} } }
}

test('defaults, scoped files and local overrides need no version field', (t) => {
  const f = fixture(t)
  f.write('platform.yaml', 'benchmarks:\n  scheduling:\n    maxPendingEvaluations: 50\n')
  f.write('platform.local.yaml', { benchmarks: { scheduling: { maxEvaluationConcurrencyPerUser: 2 } } })
  f.write('evaluator.yaml', { maxConcurrency: 3 })
  const platform = loadProjectConfig('platform', f.options)
  assert.equal(platform.benchmarks.scheduling.maxPendingEvaluations, 50)
  assert.equal(platform.benchmarks.scheduling.maxPendingEvaluationsPerUser, 128)
  assert.equal(platform.benchmarks.scheduling.maxEvaluationConcurrencyPerUser, 2)
  assert.deepEqual(loadProjectConfig('platform', { root: f.root, env: {} }), platform)
  assert.equal(loadProjectConfig('evaluator', { root: f.root, env: {} }).maxConcurrency, 3)
  assert.equal(loadProjectConfig('evaluator', f.options).maxConcurrency, 3)
  assert.equal(loadProjectConfig('executor', f.options).retention.days, 7)
  f.write('platform.local.yaml', { version: 1 })
  assert.throws(() => loadProjectConfig('platform', f.options), /platform.local.yaml.*未知配置字段 version/)
})

test('local history retention accepts only positive integer days', t => {
  const f = fixture(t)
  f.write('executor.local.yaml', { retention: { days: 30 } })
  assert.equal(loadProjectConfig('executor', f.options).retention.days, 30)
  for (const days of [0, -1, 1.5, '7', null]) {
    f.write('executor.local.yaml', { retention: { days } })
    assert.throws(() => loadProjectConfig('executor', f.options), /retention.days/)
  }
})


test('unknown keys, wrong types, duplicate YAML keys and cross-field errors identify the configuration', (t) => {
  const f = fixture(t)
  for (const [value, expected] of [
    [{ maxConcurrency: '2' }, /maxConcurrency/],
    [{ benchmarks: { 'swe-bench': { images: { source: 'epoch' } } } }, /未知配置字段 benchmarks/],
    ['maxConcurrency: 2\nmaxConcurrency: 3', /duplicated mapping key/],
    ['maxConcurrency: [', /evaluator.local.yaml/],
  ] as const) {
    f.write('evaluator.local.yaml', value)
    assert.throws(() => loadProjectConfig('evaluator', f.options), expected)
  }
  f.write('executor.yaml', { benchmarks: { 'swe-bench': { gitSource: 'http://user:secret@mirror.example' } } })
  assert.throws(() => loadProjectConfig('executor', f.options), /未知配置字段 benchmarks/)
})

test('installed client loads user configuration outside runtime and retains overrides on reinstall', (t) => {
  const f = fixture(t)
  const clientHome = path.join(f.root, 'home')
  const code = `
    const fs = require('node:fs');
    const path = require('node:path');
    const installer = require('./scripts/install-ras-client.js');
    installer.installRuntime();
    const assert = require('node:assert/strict');
    const local = path.join(process.env.AGENT_INSIGHT_HOME, 'config/executor.local.yaml');
    assert.equal(fs.existsSync(path.dirname(local)), true);
    assert.equal(fs.existsSync(local), false);
    fs.writeFileSync(local, JSON.stringify({
      retention:{days:14},
      runtimes:{mcts:{defaults:{maxIters:7}}}
    }));
    const text = fs.readFileSync(local, 'utf8');
    installer.installRuntime();
    assert.equal(fs.readFileSync(local, 'utf8'), text);
    const {loadProjectConfig} = require(path.join(installer.RUNTIME_DIR, 'packages/project-config/index.cjs'));
    const config = loadProjectConfig('executor');
    assert.equal(config.retention.days, 14);
    const runtimeOptions = require(path.join(installer.RUNTIME_DIR, 'executor/runtime-options.cjs'));
    assert.equal(config.runtimes.mcts.defaults.maxIters, 7);
  `
  const env: NodeJS.ProcessEnv = { ...process.env, AGENT_INSIGHT_HOME: clientHome }
  delete env.AGENT_INSIGHT_CONFIG_DIR
  delete env.AGENT_INSIGHT_PACKAGE_ROOT
  const child = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env })
  assert.equal(child.status, 0, child.stderr)
  assert.ok(fs.existsSync(path.join(clientHome, 'config/executor.local.yaml')))
  assert.match(child.stdout, /用户配置（可选）：/)
})

test('custom configuration directory directly contains scoped files without an extra benchmark suffix', (t) => {
  const f = fixture(t)
  const customDir = path.join(f.root, 'deployment-config')
  fs.mkdirSync(customDir)
  fs.writeFileSync(path.join(customDir, 'platform.yaml'), 'benchmarks:\n  scheduling:\n    maxPendingEvaluations: 45\n')
  const config = loadProjectConfig('platform', { root: f.root, env: { AGENT_INSIGHT_CONFIG_DIR: customDir } })
  assert.equal(config.benchmarks.scheduling.maxPendingEvaluations, 45)
})

test('installed client ignores both old local paths without migration or fallback', (t) => {
  const f = fixture(t)
  const env: NodeJS.ProcessEnv = { ...process.env, AGENT_INSIGHT_HOME: path.join(f.root, 'home') }
  delete env.AGENT_INSIGHT_CONFIG_DIR
  delete env.AGENT_INSIGHT_PACKAGE_ROOT
  const child = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    const path = require('node:path');
    const assert = require('node:assert/strict');
    const installer = require('./scripts/install-ras-client.js');
    const legacyDir = path.join(installer.RUNTIME_DIR, 'config');
    fs.mkdirSync(legacyDir, {recursive:true});
    const legacyLocal = path.join(legacyDir, 'executor.local.yaml');
    const legacyText = 'benchmarks:\\n  swe-bench:\\n    gitSource: ../git-cache\\n';
    fs.writeFileSync(legacyLocal, legacyText);
    const oldBenchmarkLocal = path.join(legacyDir, 'benchmark/executor.local.yaml');
    fs.mkdirSync(path.dirname(oldBenchmarkLocal), {recursive:true});
    fs.writeFileSync(oldBenchmarkLocal, 'invalid: [');
    installer.installRuntime();
    assert.equal(fs.existsSync(path.join(installer.RUNTIME_DIR, 'executor/runtimes/mcts/runtime.yaml')), true);
    assert.equal(fs.existsSync(path.join(installer.RUNTIME_DIR, 'runtimes')), false);
    const {loadProjectConfig} = require(path.join(installer.RUNTIME_DIR, 'packages/project-config/index.cjs'));
    const options = {root:installer.RUNTIME_DIR};
    const local = path.join(process.env.AGENT_INSIGHT_HOME, 'config/executor.local.yaml');
    assert.equal(fs.existsSync(local), false);
    assert.equal(fs.readFileSync(legacyLocal,'utf8'),legacyText);
    assert.equal(fs.readFileSync(oldBenchmarkLocal,'utf8'), 'invalid: [');
    fs.writeFileSync(local,'retention:\\n  days: 20\\n');
    installer.installRuntime();
    assert.equal(loadProjectConfig('executor', options).retention.days,20);
    assert.equal(fs.readFileSync(oldBenchmarkLocal,'utf8'), 'invalid: [');
    const customDir = path.join(process.env.AGENT_INSIGHT_HOME, 'custom-config');
    fs.mkdirSync(customDir);
    fs.writeFileSync(path.join(customDir,'executor.local.yaml'), 'retention:\\n  days: 21\\n');
    const custom = loadProjectConfig('executor', {root:installer.RUNTIME_DIR, env:{...process.env,AGENT_INSIGHT_CONFIG_DIR:customDir}});
    assert.equal(custom.retention.days, 21);
    fs.writeFileSync(local, 'invalid: [');
    assert.throws(() => loadProjectConfig('executor', options), /config[/\\\\]executor.local.yaml/);
  `], { env, encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
})
