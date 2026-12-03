// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from 'child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { resolveAgentInsightDataPath } from '@/lib/env'
import { runtimePackageRoot } from '@/lib/runtime/package-root'

function harborArgs(args: string[]) {
  return [
    path.join(runtimePackageRoot(), 'services/harbor/benchmark.py'),
    '--store', resolveAgentInsightDataPath('harbor'), ...args,
  ]
}

export async function harborCommand(args: string[], signal?: AbortSignal) {
  signal?.throwIfAborted()
  const command = promisify(execFile)('python3', harborArgs(args), { maxBuffer: 8 * 1024 * 1024 })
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

export function harborJobTaskArchive(tasks: unknown[], signal: AbortSignal) {
  signal.throwIfAborted()
  const input = JSON.stringify(tasks)
  const child = spawn('python3', harborArgs(['dispatch-job-bundle']), { signal, stdio: ['pipe', 'pipe', 'inherit'] })
  const output = new PassThrough()
  child.on('error', error => output.destroy(error))
  child.stdin.on('error', error => output.destroy(error))
  child.stdout.on('error', error => output.destroy(error))
  child.on('close', code => {
    if (code === 0) output.end()
    else output.destroy(new Error('Harbor Job task archive failed'))
  })
  output.on('close', () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  })
  const body = Readable.toWeb(output) as ReadableStream<Uint8Array>
  child.stdout.pipe(output, { end: false })
  child.stdin.end(input)
  return body
}
