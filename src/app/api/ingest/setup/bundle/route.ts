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

import { spawn } from 'child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { NextResponse } from 'next/server'

import { resolveUser } from '@/lib/auth/auth'
import { reliabilityErrorResponse } from '@/lib/reliability/api-error'
import { authenticateDevice } from '@/lib/reliability/client-registry'
import { runtimePackageRoot } from '@/lib/runtime/package-root'

export const dynamic = 'force-dynamic'

/**
 * 制品下发：把服务端自身安装目录里的源码打成 tar.gz 返回。
 *
 * 存在的理由：安装脚本原先只能 `npm pack` 取制品，于是
 *   - 在仓库外执行 → 拿到 npm 上的旧包（版本号相同但内容滞后）
 *   - 内网/离线 → 直接失败
 * 都会导致 RAS / 常驻客户端装不上。服务端自己就有这些文件，
 * 而 curl 命令里唯一确定可达的就是服务端 —— 让它直接下发，
 * 安装结果便与执行目录和 npm registry 无关。
 *
 * 与 /api/ingest/setup/opencode 下发单文件是同一模式，只是这里要整目录。
 */
const BUNDLES: Record<string, string[]> = {
  // RAS 运行时 + 安装器 + install-ras 顺带部署的 xiaoO Trace collector。
  ras: ['scripts/install-ras.js', 'scripts/agent-insight-home.cjs', 'scripts/xiaoo-trace-collector', 'agent_ras'],
  // 常驻客户端：安装器 + 守护进程 + WSS 客户端；FI 组件安装由 install-ras-client 串联。
  // config_sync.js 必须带上：客户端靠它把配置合并进 RAS 实际读取的 config.json，
  // 缺了会静默跳过运行时写入（页面显示已写入，RAS 却读不到新值）。
  client: [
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
    'scripts/agent-insight-home.cjs',
    'scripts/ws-client.cjs',
    'scripts/install-fault-injection.js',
    'scripts/lib/fi-python-runtime.cjs',
    'scripts/fi-worker.js',
    'services/executor/src',
    'services/harbor/benchmark.py',
    'services/harbor/swe_raw/sitecustomize.py',

    'services/harbor/atif_trace.py',
    'services/harbor/harness_cache.py',
    'services/harbor/jiuwen-runtime.Dockerfile',
    'services/harbor/jiuwen-runtime.lock',
    'services/harbor/jiuwen_agent.py',
    'services/harbor/jiuwen_enterprise_agent.py',
    'services/harbor/jiuwen_enterprise_ws.cjs',
    'services/harbor/enterprise_rail',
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

    'packages/project-config',
    'packages/benchmark-protocol',
    'scripts/agent-trace-collectors/shared/trace-transport.cjs',
    'packages/agent-runtime',
    'services/executor/runtimes',
    'config/benchmark/executor.yaml',
    'agent_ras/platform_adapter/opencode/config_sync.js',
    'agent_fault_injection',
  ],
}

/** 排除构建产物与缓存：它们体积大、平台相关，且客户端会自行重建。 */
const TAR_EXCLUDES = [
  '--exclude=__pycache__',
  '--exclude=*.pyc',
  '--exclude=.pytest_cache',
  '--exclude=build',
  '--exclude=*.egg-info',
  '--exclude=venv',
  '--exclude=.venv',
]

const openCodeToolFiles = ['linux-amd64', 'linux-arm64', 'THIRD-PARTY-LICENSES.txt']

async function downloadOpenCodeTool(req: Request, file: string) {
  try { await authenticateDevice(req) } catch (error) {
    return reliabilityErrorResponse(error, 'setup/bundle')
  }
  if (!openCodeToolFiles.includes(file)) return NextResponse.json({ error: 'unknown_artifact' }, { status: 400 })
  const artifact = await fs.promises.readFile(path.join(runtimePackageRoot(), 'services/harbor/opencode-tools/bin', file))
    .catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
  if (!artifact?.length) return NextResponse.json({ error: 'bundle_unavailable' }, { status: 503 })
  return new NextResponse(new Uint8Array(artifact), {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(artifact.length),
      'X-Artifact-SHA256': createHash('sha256').update(artifact).digest('hex'),
      'Cache-Control': 'no-store',
    },
  })
}

export async function GET(req: Request) {
  const query = new URL(req.url).searchParams
  const name = query.get('name') || ''
  if (name === 'opencode-tools') return downloadOpenCodeTool(req, query.get('file') || '')
  const { username, apiKey } = await resolveUser(req)
  if (apiKey && !username) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  if (!username && !process.env.AGENT_INSIGHT_DEFAULT_INGEST_USER) {
    return NextResponse.json(
      { error: 'unauthorized', detail: 'x-witty-api-key required' },
      { status: 401 },
    )
  }

  // 白名单查表，绝不把参数拼进路径 —— 否则就是任意文件读取。
  const entries = Object.prototype.hasOwnProperty.call(BUNDLES, name) ? BUNDLES[name] : null
  if (!entries) {
    return NextResponse.json(
      { error: 'unknown_bundle', allowed: Object.keys(BUNDLES) },
      { status: 400 },
    )
  }

  const root = runtimePackageRoot()
  const missing = entries.filter((rel) => !fs.existsSync(path.join(root, rel)))
  if (missing.length) {
    return NextResponse.json(
      { error: 'bundle_unavailable', detail: `incomplete source files for "${name}"`, missing },
      { status: 503 },
    )
  }

  const tar = spawn('tar', ['-czf', '-', ...TAR_EXCLUDES, ...entries], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stderr = ''
  tar.stderr.on('data', (chunk) => {
    stderr += String(chunk)
  })

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      tar.stdout.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)))
      tar.stdout.on('end', () => controller.close())
      tar.on('error', (err) => controller.error(err))
      tar.on('close', (code) => {
        if (code !== 0) {
          console.error(`[setup/bundle] tar exited ${code}: ${stderr.trim()}`)
          controller.error(new Error(`tar exited ${code}`))
        }
      })
    },
    cancel() {
      tar.kill('SIGTERM')
    },
  })

  return new NextResponse(body, {
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Disposition': `attachment; filename="agent-insight-${name}.tar.gz"`,
      'Cache-Control': 'no-store',
    },
  })
}
