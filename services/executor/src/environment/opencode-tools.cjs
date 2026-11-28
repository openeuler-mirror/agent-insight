// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { atomicJson } = require('../xgovernor/dependency-manager.cjs')

const files = ['linux-amd64', 'linux-arm64', 'THIRD-PARTY-LICENSES.txt']
const maxArtifactBytes = 16 * 1024 * 1024
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const isHostOpenCodeAgent = agent => /^opencode-host\.[A-Za-z0-9_.-]{1,114}$/.test(agent)

function openCodeToolsDirectory() {
  const root = process.env.AGENT_INSIGHT_BENCHMARK_RUNTIME
  return root ? path.join(root, 'opencode-tools-v1') : null
}

async function readyOpenCodeTools() {
  const directory = openCodeToolsDirectory()
  if (!directory) return null
  try {
    const hashes = JSON.parse(await fs.readFile(path.join(directory, 'checksums.json'), 'utf8'))
    const matches = await Promise.all(files.map(async file => {
      const bytes = await fs.readFile(path.join(directory, file))
      return bytes.length > 0 && sha256(bytes) === hashes[file]
    }))
    return matches.every(Boolean) ? directory : null
  } catch {
    return null
  }
}

async function fetchTool(cfg, file, signal) {
  const query = new URLSearchParams({ name: 'opencode-tools', file })
  const response = await fetch(`${cfg.insightBaseUrl.replace(/\/$/, '')}/api/ingest/setup/bundle?${query}`, {
    headers: { authorization: `Bearer ${cfg.deviceCredential}`, 'x-agent-insight-client-id': cfg.clientId },
    redirect: 'error', signal,
  })
  if (response.status === 503 || response.status === 400) {
    await response.body?.cancel()
    throw Object.assign(new Error('平台暂未提供本机 OpenCode 所需的执行组件。请联系管理员更新平台发布包，再次点击“下一步”。'), { code: 'ENVIRONMENT_OPENCODE_TOOLS_UNAVAILABLE' })
  }
  const expected = response.headers.get('x-artifact-sha256')
  if (!response.ok || !response.body || !/^[a-f0-9]{64}$/.test(expected || '')) {
    await response.body?.cancel()
    throw new Error('执行组件下载响应无效')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxArtifactBytes) throw new Error('执行组件超过下载大小限制')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks, size)
  if (!size || sha256(bytes) !== expected) throw new Error('执行组件完整性检查失败')
  return { bytes, sha256: expected }
}

async function installOpenCodeTools(cfg, signal) {
  if (await readyOpenCodeTools()) return
  const directory = openCodeToolsDirectory()
  let staging
  try {
    if (!directory || !cfg?.deviceCredential) throw new Error('执行组件下载需要已接入的客户端')
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    staging = await fs.mkdtemp(path.join(directory, '.download-'))
    const hashes = {}
    const deadline = AbortSignal.timeout(120_000)
    const downloadSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
    for (const file of files) {
      const artifact = await fetchTool(cfg, file, downloadSignal)
      await fs.writeFile(path.join(staging, file), artifact.bytes, { mode: 0o600, flag: 'wx' })
      hashes[file] = artifact.sha256
    }
    downloadSignal.throwIfAborted()
    for (const file of files) await fs.rename(path.join(staging, file), path.join(directory, file))
    await atomicJson(path.join(directory, 'checksums.json'), hashes)
  } catch (error) {
    signal?.throwIfAborted()
    if (error.code === 'ENVIRONMENT_OPENCODE_TOOLS_UNAVAILABLE') throw error
    throw Object.assign(new Error('本机 OpenCode 执行组件下载或校验失败。请检查客户端连接、磁盘空间和目录权限，再次点击“下一步”。'), { code: 'ENVIRONMENT_OPENCODE_TOOLS_DOWNLOAD_FAILED' })
  } finally {
    if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

module.exports = { isHostOpenCodeAgent, openCodeToolsDirectory, readyOpenCodeTools, installOpenCodeTools }
