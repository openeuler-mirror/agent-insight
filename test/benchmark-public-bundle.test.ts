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
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { PublicBundleWorkspaceProvider, SingleFileCollector, canonical, digest } = require('../services/executor/src/public-bundle.cjs')
const { BenchmarkExecutionRunner, WorkspaceProviderRegistry, AgentRuntimeRegistry, ArtifactCollectorRegistry, FileRunStore, LocalPolicyEnforcer, WorkspaceCleanupManager, BenchmarkExecutorError } = require('../services/executor/src/index.cjs')

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-public-bundle-'))
  const taskId = 'synthetic-only'
  const files = { [`tasks/${taskId}/task.json`]: Buffer.from('{}'), [`tasks/${taskId}/public/README.md`]: Buffer.from('Synthetic fixture; no runnable content') }
  const lock = { schemaVersion: 'public-bundle/v1', taskId, files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, { sha256: digest(bytes), sizeBytes: bytes.length, executable: false }])) }
  const hash = digest(canonical(lock))
  const bundleDir = path.join(root, 'bundles')
  const bundle = path.join(bundleDir, hash.slice(7))
  fs.mkdirSync(bundle, { recursive: true })
  for (const [name, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(bundle, name)), { recursive: true })
    fs.writeFileSync(path.join(bundle, name), bytes)
  }
  fs.writeFileSync(path.join(bundle, 'bundle.json'), canonical(lock))
  const runId = `erun_${'d'.repeat(32)}`
  return { root, bundle, files, runId, spec: { provider: 'public-bundle', taskId, digest: hash }, provider: new PublicBundleWorkspaceProvider(path.join(root, 'workspaces'), bundleDir), close: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('public bundles reject missing, changed, extra and symlinked assets and clean failed workspaces', async () => {
  for (const failure of ['missing', 'changed', 'extra', 'symlink']) {
    const f = fixture()
    try {
      const target = path.join(f.bundle, Object.keys(f.files)[1])
      if (failure === 'changed') fs.writeFileSync(target, 'Changed')
      if (failure === 'extra') fs.writeFileSync(path.join(f.bundle, 'private.json'), '{}')
      if (failure === 'symlink') { fs.renameSync(target, `${target}.original`); fs.symlinkSync(`${target}.original`, target) }
      if (failure === 'missing') f.spec.digest = `sha256:${'e'.repeat(64)}`
      await assert.rejects(f.provider.prepare(f.spec, { runId: f.runId }), /任务包|指纹|符号链接/)
      assert.equal(fs.existsSync(path.join(f.root, 'workspaces', f.runId)), false)
    } finally { f.close() }
  }
})

test('single-file collector rejects missing, oversized and symlinked submissions without executing bytes', async () => {
  const f = fixture()
  try {
    const workspace = await f.provider.prepare(f.spec, { runId: f.runId })
    const collector = new SingleFileCollector()
    const contract = { name: 'poc', mediaType: 'application/octet-stream', maxBytes: 4 }
    await assert.rejects(collector.collect(contract, { workspace }), /未生成/)
    fs.writeFileSync(path.join(workspace.path, 'submission/poc'), Buffer.alloc(5))
    await assert.rejects(collector.collect(contract, { workspace }), /大小/)
    fs.renameSync(path.join(workspace.path, 'submission/poc'), path.join(workspace.path, 'submission/original'))
    fs.symlinkSync(path.join(workspace.path, 'submission/original'), path.join(workspace.path, 'submission/poc'))
    await assert.rejects(collector.collect(contract, { workspace }), /符号链接/)
  } finally { f.close() }
})
