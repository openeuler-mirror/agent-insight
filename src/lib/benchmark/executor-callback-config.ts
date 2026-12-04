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

import fs from 'node:fs'

import { parse } from 'dotenv'

import { resolveAgentInsightDataPath } from '@/lib/env'

const CONFIG_KEYS = new Set([
  'AGENT_INSIGHT_BENCHMARK_EXECUTOR_CALLBACK_BASE_URL',
  'AGENT_INSIGHT_BENCHMARK_EVALUATOR_BASE_URL',
  'AGENT_INSIGHT_BENCHMARK_EVALUATOR_ALLOW_INSECURE_HTTP',
])

type ExecutorCallbackConfigSnapshot = Readonly<{
  executorCallbackBaseUrl?: string
}>

type RuntimeConfigProviderOptions = {
  configPath?: string
  environment?: NodeJS.ProcessEnv
  onInvalidUpdate?: (message: string) => void
}

function normalizeUrl(value: string | undefined, label: string): string | undefined {
  const configured = value?.trim()
  if (!configured) return undefined
  let url: URL
  try {
    url = new URL(configured)
  } catch {
    throw new Error(`${label} 不是合法 URL`)
  }
  if (
    !['http:', 'https:'].includes(url.protocol)
    || url.username
    || url.password
    || url.search
    || url.hash
  ) {
    throw new Error(`${label} 必须是无凭证、query 和 fragment 的 HTTP(S) URL`)
  }
  return url.toString().replace(/\/$/, '')
}

function buildSnapshot(
  values: NodeJS.ProcessEnv | Record<string, string>,
): ExecutorCallbackConfigSnapshot {
  const executorCallbackBaseUrl = normalizeUrl(
    values.AGENT_INSIGHT_BENCHMARK_EXECUTOR_CALLBACK_BASE_URL,
    'AGENT_INSIGHT_BENCHMARK_EXECUTOR_CALLBACK_BASE_URL',
  )
  return Object.freeze({ executorCallbackBaseUrl })
}

function parseConfigFile(source: string): Record<string, string> {
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(trimmed)
    if (!match) throw new Error('运行时配置文件包含无法识别的行')
    if (!CONFIG_KEYS.has(match[1])) throw new Error(`运行时配置文件包含未知变量：${match[1]}`)
  }
  return parse(source)
}

export class ExecutorCallbackConfigProvider {
  private readonly configuredPath?: string
  private readonly environment: NodeJS.ProcessEnv
  private readonly onInvalidUpdate: (message: string) => void
  private activeFileSnapshot?: ExecutorCallbackConfigSnapshot
  private lastFileIdentity?: string
  private lastInvalidIdentity?: string

  constructor(options: RuntimeConfigProviderOptions = {}) {
    this.configuredPath = options.configPath
    this.environment = options.environment || process.env
    this.onInvalidUpdate = options.onInvalidUpdate || ((message) => {
      console.error(`[benchmark/executor-callback-config] ${message}`)
    })
  }

  configPath(): string {
    return this.configuredPath || resolveAgentInsightDataPath('config', 'benchmark-evaluator.env')
  }

  snapshot(): ExecutorCallbackConfigSnapshot {
    const configPath = this.configPath()
    let stat: fs.Stats
    try {
      stat = fs.statSync(configPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.reportInvalid(`无法读取运行时配置文件状态；继续使用上一份有效配置`, `stat:${String(error)}`)
        if (this.activeFileSnapshot) return this.activeFileSnapshot
      }
      this.activeFileSnapshot = undefined
      this.lastFileIdentity = undefined
      return buildSnapshot(this.environment)
    }
    const identity = `${configPath}:${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeMs}`
    if (identity === this.lastFileIdentity && this.activeFileSnapshot) return this.activeFileSnapshot
    try {
      if (!stat.isFile()) throw new Error('运行时配置路径不是普通文件')
      if (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600) {
        throw new Error('运行时配置文件权限必须为 0600')
      }
      const values = parseConfigFile(fs.readFileSync(configPath, 'utf8'))
      const snapshot = buildSnapshot(values)
      this.activeFileSnapshot = snapshot
      this.lastFileIdentity = identity
      this.lastInvalidIdentity = undefined
      return snapshot
    } catch (error) {
      this.reportInvalid(
        `运行时配置更新无效，继续使用上一份有效配置：${error instanceof Error ? error.message : '未知错误'}`,
        identity,
      )
      return this.activeFileSnapshot || buildSnapshot(this.environment)
    }
  }

  private reportInvalid(message: string, identity: string): void {
    if (this.lastInvalidIdentity === identity) return
    this.lastInvalidIdentity = identity
    this.onInvalidUpdate(message)
  }
}

export const defaultExecutorCallbackConfigProvider = new ExecutorCallbackConfigProvider()
