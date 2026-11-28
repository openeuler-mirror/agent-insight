// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { resolveAgentInsightDataPath } from '@/lib/env'
import { runtimePackageRoot } from '@/lib/runtime/package-root'

export async function harborCommand(args: string[], signal?: AbortSignal) {
  signal?.throwIfAborted()
  const command = promisify(execFile)('python3', [
    path.join(runtimePackageRoot(), 'services/harbor/benchmark.py'),
    '--store', resolveAgentInsightDataPath('harbor'), ...args,
  ], { maxBuffer: 8 * 1024 * 1024 })
  const stop = () => command.child.kill('SIGTERM')
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const { stdout } = await command
    signal?.throwIfAborted()
    return JSON.parse(stdout.trim().split('\n').at(-1)!)
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}
