#!/usr/bin/env node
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

/**
 * Agent Insight 常驻客户端服务。
 *
 * 由 systemd / launchd 托管或作为独立后台进程运行，独立于 Agent 平台启停。
 * 职责：
 *   - 主动建立出站 WSS 控制连接（断线退避重连；失败降级 HTTPS 长轮询）
 *   - 能力发现（IP / OS / 平台 / 模型 / 组件版本）并上报
 *   - 按 configRef 拉取不可变配置快照，校验后原子写入
 *   - 执行白名单 action，回报 RECEIVED / RUNNING / SUCCEEDED / FAILED
 *   - 吸收 FI Worker：领取故障注入 run、跑采集器、上传结果
 *
 * 配置：~/.agent-insight/client/config.json；MCTS 路径可写在 ~/.agent-insight/.env
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn, spawnSync } = require('child_process')
const { createHash, randomBytes } = require('crypto')
const { StringDecoder } = require('node:string_decoder')

const { connectWebSocket } = require('./ws-client.cjs')
const { getAgentInsightHome } = require('./agent-insight-home.cjs')
const { prepareSkillExperimentWorkspace } = require('./skill-experiment-workspace.cjs')
const skillDeploymentRuntime = require('./skill-deployment-runtime.cjs')
const { inspectOpencodeRuntime } = require('./opencode-runtime.cjs')
const { checkOpenCodeModelConfigAsync } = require('./opencode-connection-config.cjs')
const { prepareOpencodeEventChannel, createOpencodeEventReader } = require('./opencode-experiment-events.cjs')
const { createOrdinaryExperimentStore } = require('./ordinary-experiment-state.cjs')
const { extractStructuredAgentError, sanitizeAgentDiagnostic, classifyAgentExitFailure, createAgentRunError, createOpencodeFailureMonitor } = require('./agent-run-diagnostics.cjs')

const CLIENT_HOME = path.join(getAgentInsightHome(), 'client')
const ordinaryExperimentStore = createOrdinaryExperimentStore(CLIENT_HOME)
const CONFIG_PATH = path.join(CLIENT_HOME, 'config.json')
const SPOOL_PATH = path.join(CLIENT_HOME, 'spool.json')

const WHITELIST = new Set([
  'APPLY_CLIENT_CONFIG',
  'PREPARE_EXPERIMENT_CASE',
  'RUN_EXPERIMENT_CASE',
  'RUN_BENCHMARK_CASE',
  'CANCEL_EXPERIMENT_RUN',
  'REFRESH_CAPABILITIES',
  'PREPARE_EXECUTION_ENVIRONMENT',
  'PRECHECK_SKILL_DEPLOYMENT',
  'DEPLOY_SKILL_ARTIFACT',
  'RUN_DEMO_STEP',
])

// 配置类 action 禁止携带下载地址/路径/完整配置；运行类禁止携带自由执行字段。
const CONFIG_FORBIDDEN = ['url', 'config', 'path', 'downloadUrl', 'file']
const RUN_FORBIDDEN = ['command', 'shell', 'args', 'cwd', 'executable', 'script']

function findForbiddenPayloadKey(value, forbidden, depth = 0) {
  if (depth > 8 || value == null || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findForbiddenPayloadKey(item, forbidden, depth + 1)
      if (found) return found
    }
    return null
  }
  for (const [key, child] of Object.entries(value)) {
    if (forbidden.some(item => item.toLowerCase() === key.toLowerCase())) return key
    const found = findForbiddenPayloadKey(child, forbidden, depth + 1)
    if (found) return found
  }
  return null
}

const AGENT_VERSION = '1.0.0'
const HEARTBEAT_MS = 30_000
const CAPABILITY_DISCOVERY_SCAN_MS = 30_000
const PI_RUNTIME_PROBE_CACHE_MS = 5 * 60_000
const PI_MODEL_PROBE_TIMEOUT_MS = 20_000
const PI_MODEL_PROBE_RETRY_MS = 30_000
// Type=notify + WatchdogSec=30s：systemd 要求约每半周期喂狗，不能绑在 30s HTTP 心跳上。
const WATCHDOG_MS = 10_000
const RECONNECT_BASE_MS = 1_000
const RECONNECT_MAX_MS = 60_000
const FI_PROBE_CHILD_ARG = '--probe-fi-inventory-once'
const FI_PROBE_LAUNCHD_PREFIX = 'ai.agent-insight.fi-probe.'
// 服务端 ping 间隔 30s；连续两次没动静就判定连接已死。
const LIVENESS_TIMEOUT_MS = 75_000
const LIVENESS_CHECK_MS = 15_000
const DEFAULT_FIRST_MODEL_RESPONSE_TIMEOUT_SECONDS = 90
// 长轮询失败后的重试间隔。必须远小于服务端指令 TTL（默认 30s），
// 否则指令会在两次轮询的空窗里过期。
const POLL_RETRY_MS = 3_000

function log(...args) {
  console.log(`[ras-client ${new Date().toISOString()}]`, ...args)
}

function logErr(...args) {
  console.error(`[ras-client ${new Date().toISOString()}]`, ...args)
}

// ---------------------------------------------------------------- config

function readMctsEnvFile() {
  return mctsRuntime()?.readMctsEnvFile(getAgentInsightHome()) || {}
}

function loadConfig() {
  const fileEnv = readMctsEnvFile()
  const raw = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {}
  return {
    insightBaseUrl: (process.env.AGENT_INSIGHT_HOST || raw.insightBaseUrl || '').replace(/\/$/, ''),
    clientId: raw.clientId || '',
    deviceCredential: raw.deviceCredential || '',
    // 注册时下发的地址会随服务端换端口/域名而失效，因此以当前 insightBaseUrl 为准
    // 重新推导；注册值仅在 base 缺失时兜底。
    websocketUrl: raw.websocketUrl || '',
    pollUrl: raw.pollUrl || '',
    maxParallelFi: Math.max(1, Number(raw.maxParallelFi || 5)),
    workspaceBase: raw.workspaceBase || path.join(CLIENT_HOME, 'workspaces'),
    artifactsDir: raw.artifactsDir || path.join(CLIENT_HOME, 'artifacts'),
    fiPackageRoot:
      process.env.AGENT_INSIGHT_FI_PACKAGE_ROOT ||
      raw.fiPackageRoot ||
      path.join(__dirname, '..', 'agent_fault_injection'),
    // 安装器可显式写入一个已验证可 import 的目录；缺省时 resolveFiCwd 自行探测。
    fiCwd: process.env.AGENT_INSIGHT_FI_CWD || raw.fiCwd || '',
    // 安装器始终写入版本化 managed venv 的绝对解释器路径。
    fiPython: process.env.AGENT_FI_PYTHON || raw.fiPython || '',
    publicBundleDir: process.env.AGENT_INSIGHT_PUBLIC_BUNDLES_DIR || raw.publicBundleDir || '',
    mctsRepoDir: process.env.AGENT_INSIGHT_MCTS_REPO_DIR || fileEnv.AGENT_INSIGHT_MCTS_REPO_DIR || raw.mctsRepoDir || '',
    mctsPython: process.env.AGENT_INSIGHT_MCTS_PYTHON || fileEnv.AGENT_INSIGHT_MCTS_PYTHON || raw.mctsPython || '',
    mctsTraceLauncher: process.env.AGENT_INSIGHT_MCTS_TRACE_LAUNCHER || fileEnv.AGENT_INSIGHT_MCTS_TRACE_LAUNCHER || raw.mctsTraceLauncher
      || path.join(getAgentInsightHome(), 'collectors', 'mcts-xgovernor-proxy', 'run.cjs'),
  }
}

function mctsRuntime() {
  const candidates = [
    path.join(__dirname, 'executor', 'mcts-runtime.cjs'),
    path.join(__dirname, '..', 'services', 'executor', 'src', 'mcts-runtime.cjs'),
  ]
  const runtimePath = candidates.find(candidate => fs.existsSync(candidate))
  return runtimePath ? require(runtimePath) : null
}

function executionRuntimePath() {
  const candidates = [path.join(__dirname, 'executor', 'execution-config.cjs'), path.join(__dirname, '..', 'services', 'executor', 'src', 'execution-config.cjs')]
  return candidates.find(candidate => fs.existsSync(candidate))
}
function executionRuntime() { return require(executionRuntimePath()) }
function clearEnvironmentProbeCache() {
  cachedProbe = null
  cachedFiCwd = undefined
  piRuntimeProbeCache.clear()
}

/**
 * 控制通道地址以当前 insightBaseUrl 为准重新推导。
 * 注册时写入 config.json 的绝对地址在服务端换端口后会指向旧实例，
 * 表现为「客户端在跑却永远连不上」。
 */
function controlUrls(cfg) {
  const base = String(cfg.insightBaseUrl || '').replace(/\/$/, '')
  if (!base) {
    return { websocketUrl: cfg.websocketUrl, pollUrl: cfg.pollUrl }
  }
  return {
    websocketUrl: `${base.replace(/^http/, 'ws')}/api/reliability/client/v1/control`,
    pollUrl: `${base}/api/reliability/client/v1/commands/next`,
  }
}

// ---------------------------------------------------------------- http

async function api(cfg, method, apiPath, body, extraHeaders = {}, options = {}) {
  const res = await fetch(`${cfg.insightBaseUrl}${apiPath}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.deviceCredential}`,
      'x-agent-insight-client-id': cfg.clientId,
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: options.signal,
  })
  if (res.status === 204) return null
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = { raw: text }
  }
  if (!res.ok) {
    const err = new Error(json?.error?.message || json?.error || text || `HTTP ${res.status}`)
    err.status = res.status
    err.code = json?.error?.code
    throw err
  }
  return json
}

// ---------------------------------------------------------------- discovery

function pickReportedIp() {
  const nets = os.networkInterfaces() || {}
  for (const entries of Object.values(nets)) {
    for (const entry of entries || []) {
      const isV4 = entry.family === 'IPv4' || entry.family === 4
      if (!isV4 || entry.internal) continue
      const address = String(entry.address || '').trim()
      if (address && !address.startsWith('127.')) return address
    }
  }
  return null
}

function resolvePython(cfg) {
  return (
    process.env.AGENT_FI_PYTHON ||
    (cfg && cfg.fiPython) ||
    ''
  )
}

function which(bin) {
  const r = spawnSync('which', [bin], { encoding: 'utf8' })
  return r.status === 0 ? (r.stdout || '').trim() : null
}

const xiaooCliProbeCache = new Map()

function executableFingerprint(executable) {
  try {
    const resolved = fs.realpathSync(executable)
    const info = fs.statSync(resolved)
    return `${resolved}:${info.size}:${info.mtimeMs}`
  } catch {
    return String(executable || '')
  }
}

function inspectXiaooCli(executable) {
  if (!executable) {
    return {
      requiresCliPrefix: false,
      supportsFormatJson: false,
      supportsTitle: false,
      supportsAgent: false,
      supportsProvider: false,
      supportsModel: false,
    }
  }
  const cacheKey = executableFingerprint(executable)
  const cached = xiaooCliProbeCache.get(cacheKey)
  if (cached && Date.now() - cached.checkedAt < 30_000) return cached.result

  let topLevelHelp = ''
  try {
    const help = spawnSync(executable, ['--help'], { encoding: 'utf8', timeout: 3_000 })
    if (help.status === 0) topLevelHelp = `${help.stdout || ''}\n${help.stderr || ''}`
  } catch {}
  const requiresCliPrefix = /(?:^|\s)--cli(?:\s|,|$)/m.test(topLevelHelp)
    && topLevelHelp.includes('xiaoo --cli')
  let runHelp = ''
  try {
    const helpArgs = requiresCliPrefix ? ['--cli', 'run', '--help'] : ['run', '--help']
    const help = spawnSync(executable, helpArgs, { encoding: 'utf8', timeout: 3_000 })
    if (help.status === 0) runHelp = `${help.stdout || ''}\n${help.stderr || ''}`
  } catch {}
  const hasFlag = (flag) => new RegExp(`(?:^|\\s)${flag}(?:[\\s=,]|$)`, 'm').test(runHelp)
  const result = {
    requiresCliPrefix,
    supportsFormatJson: hasFlag('--format') && /\bjson\b/.test(runHelp),
    supportsTitle: hasFlag('--title'),
    supportsAgent: hasFlag('--agent'),
    supportsProvider: hasFlag('--provider'),
    supportsModel: hasFlag('--model'),
  }
  xiaooCliProbeCache.clear()
  xiaooCliProbeCache.set(cacheKey, { result, checkedAt: Date.now() })
  return result
}

function xiaooCollectorInstalled() {
  const dataRoot = getAgentInsightHome()
  const pluginPath = path.join(dataRoot, 'xiaoo-trace-collector', 'plugin.json')
  const configPath = process.env.XIAOO_CONFIG
    || path.join(
      process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
      'xiaoo',
      'config.toml',
    )
  try {
    return fs.statSync(pluginPath).isFile()
      && fs.readFileSync(configPath, 'utf8').includes('xiaoo-trace-collector')
  } catch {
    return false
  }
}

function probeExperimentRuntime(platform, executable = which(runtimeAdapters[platform]?.executableName || platform)) {
  if (platform === 'jiuwenswarm') return require('./jiuwen-experiment-runtime.cjs').probe()
  return runtimeAdapters[platform]?.probe(executable) || {
    canResolveTraceId: false,
    ready: false,
  }
}

function probeXiaooRuntime(executable) {
  const cli = inspectXiaooCli(executable)
  const canResolveTraceId = Boolean(executable)
    && cli.supportsFormatJson && cli.supportsTitle && cli.supportsAgent
  return { ...cli, canResolveTraceId, ready: canResolveTraceId && xiaooCollectorInstalled() }
}

function piRuntimePaths() {
  const home = process.env.AGENT_INSIGHT_USER_HOME || os.homedir()
  const configuredDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent')
  const agentDir = configuredDir.startsWith('~/') ? path.join(os.homedir(), configuredDir.slice(2)) : path.resolve(configuredDir)
  const packageDir = path.join(getAgentInsightHome(process.env, home), 'collectors', 'pi-agent')
  return {
    home, agentDir, packageDir,
    settings: path.join(agentDir, 'settings.json'),
    config: process.env.AGENT_INSIGHT_PI_CONFIG || path.join(packageDir, 'config.json'),
    core: path.join(packageDir, 'lib', 'pi-trace-core.cjs'),
  }
}

const piCliProbeCache = new Map()
const piRuntimeProbeCache = new Map()
const piModelProbeCache = new Map()
const piModelProbeInFlight = new Map()
const piModelProbeChildren = new Set()

function inspectPiCli(executable) {
  if (!executable) return { supported: false }
  const key = executableFingerprint(executable)
  const cached = piCliProbeCache.get(key)
  if (cached && Date.now() - cached.checkedAt < PI_RUNTIME_PROBE_CACHE_MS) return cached.result
  const options = { encoding: 'utf8', timeout: 3_000, maxBuffer: 1024 * 1024 }
  const versionResult = spawnSync(executable, ['--version'], options)
  const help = spawnSync(executable, ['--help'], options)
  const version = String(versionResult.stdout || '').trim()
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  const compatible = match && (Number(match[1]) > 0 || Number(match[2]) > 82
    || (Number(match[2]) === 82 && Number(match[3]) >= 1))
  const result = {
    version,
    supported: Boolean(compatible && versionResult.status === 0 && help.status === 0
      && ['--mode', '--session-id', '--name', '--model', '--print', '--no-approve']
        .every(flag => String(help.stdout).includes(flag))),
  }
  piCliProbeCache.clear()
  piCliProbeCache.set(key, { result, checkedAt: Date.now() })
  return result
}

function piCollectorRegistered(paths) {
  try {
    const settings = JSON.parse(fs.readFileSync(paths.settings, 'utf8').replace(/^\uFEFF/, ''))
    const manifest = JSON.parse(fs.readFileSync(path.join(paths.packageDir, 'package.json'), 'utf8'))
    if (!manifest.pi?.extensions?.includes('./extensions/pi-agent-insight.ts')) return false
    const expected = fs.realpathSync(paths.packageDir)
    return (settings.packages || []).some(entry => {
      const source = typeof entry === 'string' ? entry : entry?.source
      if (typeof source !== 'string') return false
      if (entry?.autoload === false) return false
      // Filtered packages are accepted only when the Collector extension is explicitly enabled.
      if (typeof entry === 'object' && entry.extensions !== undefined
        && !(Array.isArray(entry.extensions) && entry.extensions.length === 1
          && ['extensions/pi-agent-insight.ts', './extensions/pi-agent-insight.ts'].includes(entry.extensions[0]))) return false
      const resolved = source.startsWith('~/') ? path.join(os.homedir(), source.slice(2))
        : path.resolve(paths.agentDir, source)
      try { return fs.realpathSync(resolved) === expected } catch { return false }
    }) && fs.statSync(path.join(paths.packageDir, 'extensions', 'pi-agent-insight.ts')).isFile()
  } catch { return false }
}

function piRuntimeProbeKey(executable) {
  const paths = piRuntimePaths()
  return createHash('sha256').update([
    executableFingerprint(executable),
    ...[paths.settings, paths.config, paths.core, path.join(paths.packageDir, 'package.json'),
      path.join(paths.packageDir, 'extensions', 'pi-agent-insight.ts'),
      path.join(paths.agentDir, 'models.json'), path.join(paths.agentDir, 'auth.json')].map(executableFingerprint),
    process.env.AGENT_INSIGHT_API_KEY || '', process.env.AGENT_INSIGHT_OTLP_ENDPOINT || '',
    process.env.AGENT_INSIGHT_SUPERVISOR || '', process.env.SHELL || '',
    process.env.HOME || '', process.env.ZDOTDIR || '',
  ].join('\n')).digest('hex')
}

function probePiRuntime(executable) {
  const cli = inspectPiCli(executable)
  const unavailable = { ...cli, canResolveTraceId: false, ready: false, models: [] }
  if (!cli.supported) return unavailable
  const paths = piRuntimePaths()
  const key = piRuntimeProbeKey(executable)
  const withModels = (result) => ({ ...result, models: result.ready ? piModelProbeCache.get(key)?.models || [] : [] })
  const cached = piRuntimeProbeCache.get(key)
  if (cached && Date.now() - cached.checkedAt < PI_RUNTIME_PROBE_CACHE_MS) return withModels(cached.result)
  let ready = false
  if (fs.existsSync(paths.config) && piCollectorRegistered(paths)) {
    const check = spawnSync(process.execPath, ['-e',
      'require(process.argv[1]).selfCheck().then(r => process.stdout.write(JSON.stringify({ok:r.ok,checks:r.checks}))).catch(() => process.exit(1))',
      paths.core], { encoding: 'utf8', timeout: 3_000, maxBuffer: 1024 * 1024 })
    try {
      const result = JSON.parse(check.stdout)
      ready = check.status === 0 && result.ok === true
        && ['configured', 'endpoint', 'spoolWritable'].every(name => result.checks?.[name] === true)
    } catch {}
  }
  const result = { ...cli, ready, canResolveTraceId: ready }
  piRuntimeProbeCache.clear()
  piRuntimeProbeCache.set(key, { result, checkedAt: Date.now() })
  return withModels(result)
}

function probePiModelCatalog(executable, timeoutMs) {
  return new Promise((resolve) => {
    let child
    let timer
    let settled = false
    let failure = null
    let stdout = ''
    let outputBytes = 0
    const finish = (error, models = []) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      piModelProbeChildren.delete(child)
      resolve({ error, models })
    }
    const stop = (error) => {
      failure ||= error
      signalProcessTree(child, 'SIGKILL')
    }
    try {
      const cwd = piRuntimePaths().home
      const launch = buildAgentProcessLaunch('pi-agent', executable, {
        args: ['--no-approve', '--list-models'], stdin: null,
      }, cwd)
      child = spawn(launch.executable, launch.args, {
        cwd, stdio: launch.stdio, detached: process.platform !== 'win32',
        env: { ...process.env, NO_COLOR: '1' },
      })
      piModelProbeChildren.add(child)
      timer = setTimeout(() => stop('TIMEOUT'), timeoutMs)
      for (const index of [launch.stdoutIndex, launch.stderrIndex]) {
        child.stdio[index].setEncoding('utf8')
        child.stdio[index].on('data', (chunk) => {
          outputBytes += Buffer.byteLength(chunk)
          if (outputBytes > 1024 * 1024) stop('OUTPUT_LIMIT')
          if (!failure && index === launch.stdoutIndex) stdout += chunk
        })
      }
      child.on('error', () => finish('SPAWN_FAILED'))
      child.on('close', (code, signal) => {
        if (failure || code !== 0 || signal) return finish(failure || 'EXIT_NONZERO')
        const models = []
        for (const line of stdout.split('\n')) {
          const row = /^(\S+)\s+(\S+)\s+[\d.KM]+\s+[\d.KM]+\s+(?:yes|no)\s+(?:yes|no)\s*$/.exec(line.trim())
          if (row) models.push(`${row[1]}/${row[2]}`)
        }
        if (!models.length && !/no (?:available )?models(?: available)?/i.test(stdout)) return finish('INVALID_OUTPUT')
        finish(null, [...new Set(models)])
      })
    } catch {
      if (child) stop('SPAWN_FAILED')
      finish('SPAWN_FAILED')
    }
  })
}

async function refreshPiModelCatalog({ force = false, timeoutMs = PI_MODEL_PROBE_TIMEOUT_MS } = {}) {
  const executable = which('pi')
  if (!executable || !probePiRuntime(executable).ready) return { models: [], error: 'RUNTIME_UNAVAILABLE' }
  const key = piRuntimeProbeKey(executable)
  if (piModelProbeInFlight.has(key)) return piModelProbeInFlight.get(key)
  const cached = piModelProbeCache.get(key)
  if (!force && cached && Date.now() < cached.nextRefreshAt) return cached
  const pending = (async () => {
    const started = Date.now()
    const probe = await probePiModelCatalog(executable, timeoutMs)
    const result = {
      models: probe.error ? cached?.models || [] : probe.models,
      error: probe.error,
      nextRefreshAt: Date.now() + (probe.error ? PI_MODEL_PROBE_RETRY_MS : PI_RUNTIME_PROBE_CACHE_MS),
    }
    if (piRuntimeProbeKey(executable) === key) {
      piModelProbeCache.clear()
      piModelProbeCache.set(key, result)
      const status = probe.error ? `failed=${probe.error} retryMs=${PI_MODEL_PROBE_RETRY_MS}` : 'ok'
      log(`Pi model catalog: ${status} models=${result.models.length} elapsedMs=${Date.now() - started}`)
    }
    return result
  })()
  piModelProbeInFlight.set(key, pending)
  try { return await pending } finally { piModelProbeInFlight.delete(key) }
}

function capabilityDiscoveryFingerprint(cfg = {}) {
  const xdgConfigRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  const configRoot = path.join(xdgConfigRoot, 'opencode')
  const insightDataRoot = getAgentInsightHome()
  const parts = []
  const mctsRepoDir = cfg.mctsRepoDir || process.env.AGENT_INSIGHT_MCTS_REPO_DIR || ''
  const mctsPython = cfg.mctsPython || process.env.AGENT_INSIGHT_MCTS_PYTHON
    || path.join(mctsRepoDir || insightDataRoot, '.venv', 'bin', 'python')
  const mctsTraceLauncher = cfg.mctsTraceLauncher
    || path.join(insightDataRoot, 'collectors', 'mcts-xgovernor-proxy', 'run.cjs')
  parts.push(`mcts-repo:${mctsRepoDir}`)
  const visit = (target, depth = 0) => {
    let info
    try {
      info = fs.lstatSync(target)
    } catch {
      parts.push(`${target}:missing`)
      return
    }
    parts.push(`${target}:${info.mode}:${info.size}:${info.mtimeMs}`)
    if (info.isSymbolicLink()) {
      try {
        const resolved = fs.realpathSync(target)
        const targetInfo = fs.statSync(resolved)
        parts.push(`${target}->${resolved}:${targetInfo.size}:${targetInfo.mtimeMs}`)
      } catch {
        parts.push(`${target}:broken-link`)
      }
      return
    }
    if (!info.isDirectory() || depth >= 2) return
    let entries = []
    try {
      entries = fs.readdirSync(target).sort()
    } catch {
      return
    }
    for (const entry of entries) visit(path.join(target, entry), depth + 1)
  }
  for (const target of [
    path.join(configRoot, 'opencode.json'),
    path.join(configRoot, 'opencode.jsonc'),
    path.join(configRoot, 'package.json'),
    path.join(configRoot, 'plugins'),
    path.join(configRoot, 'agents'),
    path.join(configRoot, 'oh-my-openagent.json'),
    path.join(configRoot, 'oh-my-opencode.json'),
    path.join(xdgConfigRoot, 'xiaoo', 'config.toml'),
    path.join(insightDataRoot, 'xiaoo-trace-collector', 'plugin.json'),
    which('xiaoo') || path.join(insightDataRoot, 'bin', 'xiaoo'),
    which('pi') || path.join(insightDataRoot, 'bin', 'pi'),
    piRuntimePaths().settings,
    path.join(piRuntimePaths().agentDir, 'models.json'),
    path.join(piRuntimePaths().agentDir, 'auth.json'),
    piRuntimePaths().packageDir,
    piRuntimePaths().config,
    path.join(mctsRepoDir || insightDataRoot, 'testcases_union', 'run_union.sh'),
    path.join(mctsRepoDir || insightDataRoot, 'testcases_union', 'config.env'),
    path.join(mctsRepoDir || insightDataRoot, 'testcases_union', 'core', 'main.py'),
    path.join(mctsRepoDir || insightDataRoot, 'testcases_union', 'res', 'xgovernor_client.py'),
    path.join(mctsRepoDir || insightDataRoot, 'testcases_union', 'res', 'task_plugins', 'zsoft'),
    path.join(mctsRepoDir || insightDataRoot, 'testcases_union', 'res', 'mode.py'),
    mctsPython,
    mctsTraceLauncher,
    path.join(path.dirname(mctsTraceLauncher), 'config.json'),
  ]) visit(target)
  return createHash('sha256').update(parts.join('\n')).digest('hex')
}

/**
 * 找一个能 `import agent_fault_injection` 的工作目录。
 *
 * 不能想当然用 fiPackageRoot：那是 pip 的**安装源目录**（含 pyproject.toml），
 * 在它里面反而 import 不到同名包 —— 可导入的是它的父目录（仓库根），
 * 或 pip 装好之后的任意目录。逐个实测而不是假设。
 */
function resolveFiCwd(cfg, python = resolvePython(cfg)) {
  if (!python) return null
  if (cachedFiCwd !== undefined) return cachedFiCwd
  const candidates = [
    cfg.fiCwd,
    cfg.fiPackageRoot && path.dirname(cfg.fiPackageRoot),
    cfg.fiPackageRoot,
    CLIENT_HOME,
  ].filter(Boolean)
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue
    const r = spawnSync(python, ['-I', '-c', 'import agent_fault_injection'], {
      cwd: dir,
      encoding: 'utf8',
    })
    if (r.status === 0) {
      cachedFiCwd = dir
      return dir
    }
  }
  cachedFiCwd = null
  return null
}

let cachedFiCwd

function cleanupStaleFiProbeJobs(runner = spawnSync, platform = process.platform) {
  if (platform !== 'darwin') return 0
  const listed = runner('launchctl', ['list'], { encoding: 'utf8', stdio: 'pipe' })
  if (listed.status !== 0) return 0
  const labels = String(listed.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/).at(-1) || '')
    .filter((label) => label.startsWith(FI_PROBE_LAUNCHD_PREFIX))
  let removed = 0
  for (const label of labels) {
    const result = runner('launchctl', ['remove', label], { stdio: 'ignore' })
    if (result.status === 0) removed += 1
  }
  return removed
}

function cleanupStaleInventorySandboxes(baseDir = path.join(CLIENT_HOME, 'tmp')) {
  let removed = 0
  let entries = []
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true })
  } catch {
    return removed
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('inventory-')) continue
    try {
      fs.rmSync(path.join(baseDir, entry.name), { recursive: true, force: true })
      removed += 1
    } catch {}
  }
  return removed
}

function cleanupStaleInventoryOpencodeServers(
  runner = spawnSync,
  killFn = process.kill,
  platform = process.platform,
) {
  if (platform !== 'darwin') return 0
  const listed = runner('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', stdio: 'pipe' })
  if (listed.status !== 0) return 0
  const runtimeRoot = `${path.join(getAgentInsightHome(), 'fault-injection', 'runtimes')}${path.sep}`
  let removed = 0
  for (const line of String(listed.stdout || '').split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line)
    if (!match || !/(?:^|\/)opencode serve --hostname 127\.0\.0\.1 --port \d+(?:\s|$)/.test(match[2])) continue
    const pid = Number(match[1])
    const cwdResult = runner('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
      encoding: 'utf8',
      stdio: 'pipe',
    })
    const cwd = String(cwdResult.stdout || '')
      .split(/\r?\n/)
      .find((entry) => entry.startsWith('n'))
      ?.slice(1)
    if (!cwd?.startsWith(runtimeRoot)) continue
    try {
      killFn(-pid, 'SIGTERM')
      removed += 1
    } catch {
      try {
        killFn(pid, 'SIGTERM')
        removed += 1
      } catch {}
    }
  }
  return removed
}

function withInventoryProbeSandbox(
  probeEnv,
  action,
  baseDir = path.join(CLIENT_HOME, 'tmp'),
) {
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 })
  const tempRoot = fs.mkdtempSync(path.join(baseDir, 'inventory-'))
  const env = {
    ...probeEnv,
    TMPDIR: tempRoot,
    TMP: tempRoot,
    TEMP: tempRoot,
  }
  try {
    return action({ tempRoot, env })
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
}

function runFiInventory(python, cwd, pythonArgs, probeEnv) {
  return withInventoryProbeSandbox(probeEnv, ({ tempRoot, env }) => {
    const options = {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024,
    }
    if (process.platform !== 'darwin') {
      const command = process.platform === 'win32' ? python : '/bin/sh'
      const args = process.platform === 'win32'
        ? pythonArgs
        : ['-c', 'exec "$@"', 'agent-insight-fi-inventory', python, ...pythonArgs]
      return spawnSync(command, args, options)
    }

    const uid = process.getuid ? process.getuid() : 501
    return spawnSync(
      'launchctl',
      [
        'asuser',
        String(uid),
        '/usr/bin/env',
        `PATH=${env.PATH || ''}`,
        `HOME=${env.HOME || os.homedir()}`,
        `PWD=${cwd}`,
        `TMPDIR=${tempRoot}`,
        `TMP=${tempRoot}`,
        `TEMP=${tempRoot}`,
        '/bin/sh',
        '-c',
        'cd "$1" && shift && exec "$@"',
        'agent-insight-fi-inventory',
        cwd,
        python,
        ...pythonArgs,
      ],
      options,
    )
  })
}

/**
 * Python / agent_fault_injection 是**可选**能力。
 * 缺失时客户端照常上线，只是 faultInjection.ready=false —— 服务端据此不派发 FI run。
 * 常驻服务里绝不能因为可选依赖缺失而退出，否则会陷入 systemd 重启循环。
 */
function probeFaultInjection(cfg) {
  const python = resolvePython(cfg)
  if (!resolveFiCwd(cfg, python)) {
    return {
      ready: false,
      note: python
        ? `cannot import agent_fault_injection with ${python}`
        : 'managed FI Python is not configured',
      platforms: {},
    }
  }
  const nativeHome = process.env.AGENT_INSIGHT_USER_HOME || os.homedir()
  let cwd = path.resolve(cfg.workspaceBase || nativeHome)
  while (!fs.existsSync(cwd) && path.dirname(cwd) !== cwd) cwd = path.dirname(cwd)
  const pythonArgs = [
    '-I',
    '-m',
    'agent_fault_injection.cli',
    'platform',
    'inventory',
    '--json',
  ]
  const probeEnv = { ...process.env, PWD: cwd }
  delete probeEnv.XPC_SERVICE_NAME
  delete probeEnv.XPC_FLAGS
  const result = runFiInventory(python, cwd, pythonArgs, probeEnv)
  if (result.status !== 0) {
    const note = (result.stderr || result.stdout || '').trim() || `exit ${result.status}`
    return { ready: false, note, platforms: {} }
  }
  try {
    const payload = JSON.parse((result.stdout || '').trim() || '{}')
    return { ready: true, platforms: payload.platforms || {} }
  } catch (err) {
    return { ready: false, note: `inventory parse failed: ${err.message}`, platforms: {} }
  }
}

/**
 * inventory 最慢会运行几十秒。放到独立 Node 进程后，即使 macOS 上需要
 * launchctl helper，主进程的心跳、长轮询和 HTTP 连接也不会被同步等待拖死。
 */
function probeFaultInjectionIsolated(cfg) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename, FI_PROBE_CHILD_ARG], {
      cwd: __dirname,
      env: process.env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      cleanupStaleInventoryOpencodeServers()
      signalProcessTree(child, 'SIGKILL')
      finish(new Error('inventory probe child timed out'))
    }, 70_000)
    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', (err) => finish(err))
    child.on('close', (code) => {
      if (code !== 0) {
        finish(new Error(stderr.trim() || `inventory probe child exited ${code}`))
        return
      }
      try {
        finish(null, JSON.parse(stdout.trim() || '{}'))
      } catch (err) {
        finish(new Error(`inventory probe child returned invalid JSON: ${err.message}`))
      }
    })
    child.stdin.end(JSON.stringify({
      fiPackageRoot: cfg.fiPackageRoot,
      fiCwd: cfg.fiCwd,
      fiPython: cfg.fiPython,
      maxParallelFi: cfg.maxParallelFi,
      workspaceBase: cfg.workspaceBase,
    }))
  })
}

/** 探测代价高（要 spawn Python），一次探测供两份上报共用。 */
let cachedProbe = null

function cacheSuccessfulProbe(probe) {
  if (probe?.ready || !cachedProbe) cachedProbe = probe
  return cachedProbe
}

function getProbe(cfg, { refresh = false } = {}) {
  if (!cachedProbe || refresh) cacheSuccessfulProbe(probeFaultInjection(cfg))
  return cachedProbe
}

function normalizeModelIds(models) {
  return Array.isArray(models)
    ? models
        .map((m) => (typeof m === 'string' ? m : String(m?.id || m?.name || m?.label || '')))
        .map((m) => m.trim())
        .filter(Boolean)
    : []
}

function mergePiRuntimeCapability(platforms, runtime) {
  const capability = {
    id: 'pi-agent', version: runtime.version, models: runtime.models || [], agents: ['pi-agent'],
    runExperimentCase: { version: 2, returnsTraceId: runtime.canResolveTraceId },
    actions: ['RUN_EXPERIMENT_CASE'],
  }
  return [...platforms.filter(platform => platform.id !== 'pi-agent'), capability]
}

function agentRuntimeOptions() {
  const candidates = [path.join(__dirname, 'packages', 'agent-runtime', 'loader.cjs'),
    path.join(__dirname, '..', 'packages', 'agent-runtime', 'loader.cjs')]
  return require(candidates.find(candidate => fs.existsSync(candidate)))
}

function buildCapabilities(cfg, opts) {
  const fi = opts?.probe || getProbe(cfg, opts)
  const runtimeByPlatform = new Map()
  const runtimeFor = (id) => {
    if (!runtimeByPlatform.has(id)) {
      runtimeByPlatform.set(id, probeExperimentRuntime(id))
    }
    return runtimeByPlatform.get(id)
  }
  const jiuwenDataRoot = process.env.JIUWENSWARM_DATA_DIR
    ? path.resolve(process.env.JIUWENSWARM_DATA_DIR)
    : path.join(os.homedir(), '.jiuwenswarm')
  const jiuwenDeploymentReady = Boolean(process.env.JIUWENSWARM_DATA_DIR)
    || fs.existsSync(path.join(jiuwenDataRoot, 'agent', 'workspace'))
  let platforms = Object.entries(fi.platforms || {}).map(([id, info]) => {
    const runtime = runtimeFor(id)
    return {
      id,
      version: runtime.version || (info?.version ? String(info.version) : undefined),
      models: normalizeModelIds(info?.models),
      agents: normalizeModelIds(info?.agents),
      runExperimentCase: {
        version: 2,
        returnsTraceId: runtime.canResolveTraceId,
        ready: Boolean(runtime.ready && normalizeModelIds(info?.agents).length),
        unavailableReason: !runtime.ready ? runtime.reason || '运行时尚未就绪'
          : !normalizeModelIds(info?.agents).length ? sanitizeAgentDiagnostic(info?.note) || `${id} Agent 列表为空，请检查探测结果` : undefined,
        ...(id === 'opencode' && [1, 2].includes(runtime.major) && runtime.ready ? { skillSnapshotVersion: 5 } : {}),
        ...(id === 'opencode' && runtime.major === 2 && runtime.ready ? { multiTurn: true, sessionContinuation: true, conversationVersion: 1 } : {}),
      },
      skillDeployment: {
        protocolVersion: 1,
        ready: ['opencode', 'pi-agent', 'xiaoo'].includes(id)
          || (['jiuwenswarm', 'openjiuwen'].includes(id) && jiuwenDeploymentReady),
        modes: ['jiuwenswarm', 'openjiuwen'].includes(id) ? ['framework_global'] : ['execution_origin'],
        backup: 'retained',
        ...(['jiuwenswarm', 'openjiuwen'].includes(id) ? { reload: 'restart_required' } : {}),
      },
      actions: [...WHITELIST],
    }
  })
  if (!platforms.length) {
    // 没有 FI inventory 时仍上报本机可见的平台可执行文件，配置下发不依赖 FI。
    for (const id of ['opencode', 'xiaoo']) {
      if (which(id)) {
        const runtime = runtimeFor(id)
        platforms.push({
          id,
          models: [],
          agents: id === 'xiaoo' ? ['defaultagent'] : [],
          runExperimentCase: { version: 2, returnsTraceId: id !== 'opencode' && runtime.canResolveTraceId,
            ready: id !== 'opencode' && runtime.ready,
            ...(id === 'opencode' ? { unavailableReason: runtime.reason || '尚未取得权威 Agent 列表，请检查客户端探测结果' } : {}),
            ...(id === 'opencode' && [1, 2].includes(runtime.major) && runtime.ready ? { skillSnapshotVersion: 5 } : {}) },
          skillDeployment: {
            protocolVersion: 1,
            ready: true,
            modes: ['execution_origin'],
            backup: 'retained',
          },
          actions: [...WHITELIST],
        })
      }
    }
  }
  if (which('pi')) {
    platforms = mergePiRuntimeCapability(platforms, runtimeFor('pi-agent'))
  }
  const piPlatform = platforms.find(platform => platform.id === 'pi-agent')
  if (piPlatform) piPlatform.skillDeployment = {
    protocolVersion: 1, ready: true, modes: ['execution_origin'], backup: 'retained',
  }
  if (jiuwenDeploymentReady && !platforms.some(platform => ['jiuwenswarm', 'openjiuwen'].includes(platform.id))) {
    platforms.push({
      id: 'jiuwenswarm', models: [], agents: [], actions: [...WHITELIST],
      skillDeployment: {
        protocolVersion: 1,
        ready: true,
        modes: ['framework_global'],
        backup: 'retained',
        reload: 'restart_required',
      },
    })
  }
  const jiuwenRuntime = runtimeFor('jiuwenswarm')
  if (jiuwenRuntime.ready || jiuwenRuntime.enterprise) {
    const existing = platforms.find(platform => platform.id === 'jiuwenswarm')
    const capability = {
      ...(jiuwenRuntime.enterprise ? { version: 'enterprise-ws-v1', agentCatalog: jiuwenRuntime.agentCatalog || [], runBenchmarkCase: { version: 1, returnsTraceId: false } } : {}),
      agents: jiuwenRuntime.enterprise ? jiuwenRuntime.agents || [] : ['main_agent'], models: jiuwenRuntime.models || [],
      runExperimentCase: { version: 2, returnsTraceId: true, ready: jiuwenRuntime.ready,
        ...(!jiuwenRuntime.ready ? { unavailableReason: jiuwenRuntime.reason } : {}) },
      actions: jiuwenRuntime.enterprise ? ['RUN_EXPERIMENT_CASE'] : [...WHITELIST],
    }
    if (existing) Object.assign(existing, capability)
    else platforms.push({ id: 'jiuwenswarm', ...capability })
  }
  const mcts = mctsRuntime()
  const mctsConfigured = Boolean(String(cfg.mctsRepoDir || '').trim())
  const mctsProbe = mctsConfigured && mcts
    ? mcts.probeMctsBenchmarkRuntime(cfg)
    : { ready: false, reason: mcts ? 'MCTS 仓库路径未配置' : 'MCTS 执行器模块不存在' }
  if (mctsConfigured) {
    platforms = platforms.filter(platform => platform.id !== 'pi-mcts')
    platforms.push({
      id: 'pi-mcts', models: [], agents: ['pi-mcts'],
      runBenchmarkCase: { version: 1, returnsTraceId: true },
      actions: ['RUN_BENCHMARK_CASE'],
    })
  }
  const zsoftProbe = mctsConfigured && mcts?.probeMctsZsoftRuntime
    ? mcts.probeMctsZsoftRuntime(cfg) : { ready: false }
  const mctsReady = mctsProbe.ready || zsoftProbe.ready
  const components = {
    clientVersion: AGENT_VERSION,
    'mcts-zsoft-export/v1': { ready: zsoftProbe.ready, ...(zsoftProbe.reason ? { note: zsoftProbe.reason } : {}) },
    'mcts-swe-bench/v1': { ready: mctsProbe.ready, ...(mctsProbe.reason ? { note: mctsProbe.reason } : {}) },
    'git-workspace/v1': { ready: true },
    'concurrent-execution/v1': { ready: true },
    'git-patch/v1': { ready: true },
    'public-bundle-workspace/v1': { ready: true },
    'zsoft-tasks-workspace/v3': { ready: true },
    'single-file/v1': { ready: true },
  }
  for (const platform of platforms) {
    if (platform.id === 'pi-mcts') {
      components['agent-runtime/pi-mcts/v1'] = { ready: mctsReady, ...(!mctsReady && mctsProbe.reason ? { note: mctsProbe.reason } : {}) }
      continue
    }
    const runtime = runtimeFor(platform.id)
    components[`agent-runtime/${platform.id}/v1`] = {
      ready: platform.runExperimentCase?.returnsTraceId === true && runtime.ready,
    }
  }
  const definitions = agentRuntimeOptions().loadRuntimeDefinitions().map(item => item.descriptor)
  for (const platform of platforms) {
    platform.parameterDefinitions = definitions.filter(definition => definition.targets.some(target => target.platform === platform.id))
  }
  const execution = executionRuntime().executionCapabilities({ runtimeProbe: runtimeFor, nativePlatforms: platforms })
  components['execution-backend/v1'] = { ready: true }
  for (const capability of execution.profiles) {
    for (const target of capability.profile.targets) {
      let platform = platforms.find(item => item.id === target.platform)
      const trace = capability.targetCapabilities?.[target.platform]?.returnsTraceId === true
      if (!platform) {
        platform = { id: target.platform, agents: target.agents, models: capability.profile.models, actions: ['RUN_BENCHMARK_CASE'] }
        platforms.push(platform)
      }
      if (trace) platform.runBenchmarkCase = { version: 1, returnsTraceId: true }
    }
  }
  return {
    executionProfiles: execution.profiles,
    executionBindings: execution.config.bindings,
    platforms,
    actions: [...WHITELIST],
    components,
    faultInjection: {
      ready: fi.ready,
      note: fi.note,
      maxParallel: cfg.maxParallelFi,
    },
  }
}

function benchmarkAgentPlatformsFromCapabilities(capabilities) {
  const components = capabilities?.components || {}
  return [...new Set((capabilities?.platforms || [])
    .filter((platform) => {
      const executionReady = capabilities.executionProfiles?.some(item => item.profile.targets.some(target => target.platform === platform.id)
        && (item.targetReadiness?.[platform.id] || item).ready)
      if (executionReady && platform.runBenchmarkCase?.returnsTraceId === true) return true
      const component = components[`agent-runtime/${platform.id}/v1`]
      const ready = component === true
        || (component && typeof component === 'object' && component.ready !== false)
      const benchmarkTrace = platform.runBenchmarkCase?.returnsTraceId === true
        || platform.runExperimentCase?.returnsTraceId === true
      return benchmarkTrace && ready
    })
    .map((platform) => String(platform.id || '').trim())
    .filter(Boolean))]
}

/**
 * 把同一份探测结果转成 FI Worker 期望的 inventory 形状。
 *
 * 这是「一条命令同时生效」的关键：实验页 / 注入页 / 平台下拉全部读
 * FaultInjectionWorker.inventoryJson，客户端不写这张表就等于不存在。
 * Python 不可用时仍要上报（ready:false + note），让页面能区分
 * 「机器没装」和「机器在线但 FI 未就绪」。
 */
function buildFiInventory(cfg, opts) {
  const fi = getProbe(cfg, opts)
  const platforms = {}
  for (const id of ['opencode', 'xiaoo']) {
    const info = fi.platforms?.[id]
    if (info && typeof info === 'object') {
      platforms[id] = {
        ready: Boolean(info.ready),
        executable: info.executable || which(id),
        agents: Array.isArray(info.agents) ? info.agents : [],
        models: Array.isArray(info.models) ? info.models : [],
        ...(info.note ? { note: String(info.note) } : {}),
      }
    } else {
      platforms[id] = {
        ready: false,
        executable: which(id),
        agents: [],
        models: [],
        note: fi.note || 'fault injection components not installed',
      }
    }
  }
  const reportedIp = pickReportedIp()
  return { platforms, ...(reportedIp ? { reportedIp } : {}) }
}

// ---------------------------------------------------------------- config write

/**
 * 平台适配器决定配置文件位置。服务端指令**只给 configRef**，
 * 路径永远由本地决定，不接受下发。
 */
/** 只保留安全字符，并压掉连续的点 —— `..` 一旦留存就是目录穿越的原料。 */
function sanitizeSegment(value, fallback) {
  const safe = String(value || '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[.-]+/, '')
    .slice(0, 64)
  return safe || fallback
}

function configTargetPath(platform, scope, correlation) {
  const root = getAgentInsightHome()
  const platformDir = sanitizeSegment(platform, 'unknown')
  if (scope === 'experiment') {
    const runId = sanitizeSegment(
      correlation?.caseRunId || correlation?.experimentRunId || 'run',
      'run',
    )
    return path.join(root, 'ras', platformDir, 'experiments', `${runId}.json`)
  }
  return path.join(root, 'ras', platformDir, 'client-config.json')
}

/** 写临时文件 → fsync → 原子 rename，避免 RAS 读到半份 JSON。 */
function atomicWriteJson(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  const tmp = `${targetPath}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, targetPath)
}

async function applyConfigSnapshot(cfg, payload) {
  const configRef = String(payload.configRef || '')
  if (!configRef) throw new Error('missing configRef')

  const snapshot = await api(cfg, 'GET', `/api/reliability/client/v1/config-snapshots/${encodeURIComponent(configRef)}`)
  if (!snapshot) throw new Error('empty snapshot')

  // 双端校验：绑定关系、平台、版本、checksum 都要对得上指令。
  if (snapshot.clientId !== cfg.clientId) throw new Error('snapshot clientId mismatch')
  if (payload.platform && snapshot.platform !== payload.platform) {
    throw new Error('snapshot platform mismatch')
  }
  if (payload.configVersion && snapshot.configVersion !== payload.configVersion) {
    throw new Error('snapshot configVersion mismatch')
  }
  if (payload.checksum && snapshot.checksum !== payload.checksum) {
    throw new Error('snapshot checksum mismatch')
  }

  const target = configTargetPath(snapshot.platform, snapshot.scope, snapshot.correlation)
  atomicWriteJson(target, {
    kind: 'agent-insight.ras-config',
    schemaVersion: snapshot.schemaVersion,
    scope: snapshot.scope,
    platform: snapshot.platform,
    clientId: snapshot.clientId,
    configVersion: snapshot.configVersion,
    checksum: snapshot.checksum,
    correlation: snapshot.correlation || undefined,
    expiresAt: snapshot.expiresAt,
    config: snapshot.config,
  })

  // 上面那份是审计快照（带 configVersion/checksum，便于排查）；
  // RAS 与 OpenCode 插件实际读的是 ~/.agent-insight/ras/config.json，
  // 不写它等于配置根本没生效。client scope 才写：experiment scope 是
  // 单次 Case 的临时配置，不该污染长期配置。
  if (snapshot.scope === 'client') {
    await writeRasRuntimeConfig(snapshot)
  }
  return { path: target, checksum: snapshot.checksum, configVersion: snapshot.configVersion }
}

function rasRuntimeConfigPath() {
  const rasHome =
    process.env.AGENT_INSIGHT_RAS_HOME || path.join(getAgentInsightHome(), 'ras')
  return path.join(rasHome, 'config.json')
}

/**
 * 把快照里的 capability 段合并进 RAS 的 config.json。
 *
 * 复用 OpenCode 插件自己的合并函数，保证两条写入路径产出**完全一致**的结构 ——
 * 自己再实现一遍迟早会漂移。该模块是 ESM，这里动态 import；
 * 它属于可选组件（未装 RAS 时不存在），失败不能影响配置写入主流程。
 */
async function writeRasRuntimeConfig(snapshot) {
  const capability = snapshot.config?.capability
  if (!capability || typeof capability !== 'object') return

  const target = rasRuntimeConfigPath()
  let existing = {}
  try {
    existing = JSON.parse(fs.readFileSync(target, 'utf8'))
  } catch {
    existing = {}
  }

  let merged
  try {
    // 运行时可能被固化到 ~/.agent-insight/client/runtime（见安装器 installRuntime），
    // 此时 __dirname/.. 不再是包根，必须逐个候选实测而不是假定布局。
    const candidates = [
      path.join(__dirname, 'config_sync.js'),
      path.join(__dirname, '..', 'agent_ras', 'platform_adapter', 'opencode', 'config_sync.js'),
      path.join(CLIENT_HOME, 'agent_ras', 'platform_adapter', 'opencode', 'config_sync.js'),
    ]
    const found = candidates.find((p) => fs.existsSync(p))
    if (!found) throw new Error(`config_sync.js not found (tried ${candidates.length} paths)`)
    const mod = await import(found)
    // 某些加载器（tsx / ts-node）会把 ESM 包一层 default，取不到就是 undefined。
    const merge =
      mod.mergeCapabilityIntoLocalRasConfig || mod.default?.mergeCapabilityIntoLocalRasConfig
    if (typeof merge !== 'function') {
      throw new Error('mergeCapabilityIntoLocalRasConfig not exported')
    }
    merged = merge(
      existing,
      capability,
      { updatedAt: new Date().toISOString() },
      snapshot.platform,
    )
  } catch (err) {
    logErr(`ras config merge unavailable (${err.message}); 跳过运行时配置写入`)
    return
  }

  atomicWriteJson(target, merged)
  log(`ras runtime config updated: ${target}`)
}

// ---------------------------------------------------------------- FI collector

const activeChildren = new Map()
const activeFiRuns = new Set()
/** 可靠性 Case 独占槽：持有期间不领 FI run，避免多个故障注入互相污染。 */
let reliabilitySlotHeld = false
const parallelExecutionSlots = new Set()
const experimentChildren = new Set()
let fiBusy = 0
let benchmarkExecutor = null
const experimentControllers = new Map()
const experimentSettled = new Map()

function experimentCancellationFile(commandId) {
  if (!/^cmd_[A-Za-z0-9_-]+$/.test(String(commandId || ''))) throw new Error('Invalid experiment commandId')
  return path.join(CLIENT_HOME, 'cancelled-experiments', `${commandId}.json`)
}

function tryAcquireExecutionSlot(kind, id) {
  if (fiBusy > 0 || reliabilitySlotHeld) return false
  if (id && ['benchmark', 'ordinary', 'skill'].includes(kind)) {
    if (parallelExecutionSlots.has(id)) return false
    parallelExecutionSlots.add(id)
  } else {
    if (parallelExecutionSlots.size) return false
    reliabilitySlotHeld = true
  }
  return true
}

function releaseExecutionSlot(kind, id) {
  if (id && ['benchmark', 'ordinary', 'skill'].includes(kind)) parallelExecutionSlots.delete(id)
  else reliabilitySlotHeld = false
}

function resolveWorkspace(logical, workspaceBase) {
  const value = String(logical || '__default__').trim()
  if (!value || value === '__default__' || value === '~') return workspaceBase
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2))
  if (path.isAbsolute(value)) return value
  return path.resolve(workspaceBase, value)
}

function buildCollectorArgs(run, workspace, artifactsDir) {
  const args = [
    '-I',
    '-m', 'agent_fault_injection.cli', 'run',
    '--platform', run.platform,
    '--agent', run.agent,
    '--fault', run.fault,
    '--prompt', run.prompt,
    '--workspace', workspace,
    '--output-dir', artifactsDir,
    '--run-id', run.runId,
  ]
  if (run.model) args.push('--model', run.model)
  if (run.submode) args.push('--submode', run.submode)
  if (run.timeoutSeconds) args.push('--timeout-seconds', String(run.timeoutSeconds))
  return args
}

/** Preserve a pre-session platform failure instead of uploading an empty success payload. */
function readCollectResult(artifactsDir, runId) {
  const root = path.join(artifactsDir, runId)
  const readArtifact = (file) => {
    const payload = JSON.parse(fs.readFileSync(file, 'utf8'))
    const hasSignal = payload.taskId || payload.sessionTaskId || payload.faultActivated === true
      || (Array.isArray(payload.markers) && payload.markers.length > 0)
    if (!hasSignal) {
      const manifestFile = path.join(path.dirname(file), 'manifest.json')
      if (fs.existsSync(manifestFile)) {
        const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
        if (manifest.status === 'failed' && manifest.error) {
          const reason = String(manifest.termination_reason || 'platform_error')
          return { ...payload, error: reason + ': ' + sanitizeAgentDiagnostic(manifest.error, 4000) }
        }
      }
    }
    return payload
  }
  const direct = path.join(root, 'collect-result.json')
  if (fs.existsSync(direct)) return readArtifact(direct)
  if (!fs.existsSync(root)) throw new Error(`artifact dir missing: ${root}`)
  for (const entry of fs.readdirSync(root)) {
    const candidate = path.join(root, entry, 'collect-result.json')
    if (fs.existsSync(candidate)) return readArtifact(candidate)
  }
  throw new Error(`collect-result.json not found under ${root}`)
}

function runCollector(cfg, run) {
  return new Promise((resolve, reject) => {
    const python = resolvePython(cfg)
    const workspace = resolveWorkspace(run.workspaceLogical, cfg.workspaceBase)
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(cfg.artifactsDir, { recursive: true })
    const args = buildCollectorArgs(run, workspace, cfg.artifactsDir)
    // 必须与探测同一个 cwd —— 否则探测说 ready、实际 spawn 时 import 不到。
    const cwd = resolveFiCwd(cfg, python) || cfg.fiPackageRoot
    const child = spawn(python, args, {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    activeChildren.set(run.runId, child)
    let stderr = ''
    child.stderr.on('data', (c) => {
      stderr += String(c)
    })
    child.on('error', (err) => {
      activeChildren.delete(run.runId)
      reject(err)
    })
    child.on('close', (code) => {
      activeChildren.delete(run.runId)
      try {
        resolve(readCollectResult(cfg.artifactsDir, run.runId))
      } catch (err) {
        reject(code !== 0 ? new Error(stderr || `collector exited ${code}`) : err)
      }
    })
  })
}

function killRun(runId) {
  const child = activeChildren.get(runId)
  if (!child?.pid) return false
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM')
    else child.kill('SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      /* ignore */
    }
  }
  return true
}

// ---------------------------------------------------------------- actions

async function executeAction(cfg, frame, sendStatus) {
  const { action, payload = {} } = frame
  if (action === 'CANCEL_EXPERIMENT_RUN') {
    try {
      let result
      if (payload.kind === 'benchmark') {
        if (!benchmarkExecutor) throw new Error('Benchmark runtime unavailable')
        result = await benchmarkExecutor.cancel(payload.runId)
      } else if (payload.kind === 'ordinary') {
        ordinaryExperimentStore.requestCancellation(payload.runId)
        const active = experimentControllers.get(payload.runId)
        active?.abort()
        const confirmation = active ? { confirmed: false } : await ordinaryExperimentStore.reconcile(payload.runId)
        result = { runId: payload.runId, status: confirmation.confirmed ? 'cancelled' : 'cancelling',
          ...(confirmation.reason ? { reason: confirmation.reason } : {}) }
      } else throw new Error('Unsupported cancellation kind')
      await sendStatus('SUCCEEDED', { result })
    } catch (error) { await sendStatus('FAILED', { error: { code: 'CANCEL_FAILED', message: error.message } }) }
    return
  }

  // 本地白名单二次校验：服务端已校验过，但客户端不能只信服务端。
  if (!WHITELIST.has(action)) {
    await sendStatus('FAILED', { error: { code: 'ACTION_NOT_ALLOWED', message: `未知 action: ${action}` } })
    return
  }
  const forbidden = ['RUN_EXPERIMENT_CASE', 'RUN_BENCHMARK_CASE', 'PREPARE_EXECUTION_ENVIRONMENT'].includes(action)
    ? RUN_FORBIDDEN
    : CONFIG_FORBIDDEN
  const forbiddenKey = findForbiddenPayloadKey(payload, forbidden)
  if (forbiddenKey) {
    await sendStatus('FAILED', {
      error: { code: 'PAYLOAD_FORBIDDEN', message: `payload 不允许字段 ${forbiddenKey}` },
    })
    return
  }

  if (action === 'RUN_DEMO_STEP') {
    await sendStatus('RUNNING', { result: { state: 'RUNNING_DEMO' } })
    try {
      const result = await require('./demo-executor.cjs').runDemoStep({ cfg, payload })
      await sendStatus('SUCCEEDED', { result })
    } catch (error) {
      await sendStatus('FAILED', {
        error: { code: error.code || 'DEMO_STEP_FAILED', message: error.message },
      })
    }
    return
  }

  if (action === 'PRECHECK_SKILL_DEPLOYMENT') {
    try {
      const result = skillDeploymentRuntime.precheckDeployment(CLIENT_HOME, payload)
      await sendStatus('SUCCEEDED', { result: { state: 'READY', phase: 'preflight', ...result } })
    } catch (err) {
      await sendStatus('FAILED', {
        result: { state: 'BLOCKED', phase: 'preflight' },
        error: { code: err.code || 'DEPLOYMENT_PRECHECK_FAILED', message: err.message },
      })
    }
    return
  }

  if (action === 'DEPLOY_SKILL_ARTIFACT') {
    await sendStatus('RUNNING', { result: { state: 'DOWNLOADING', phase: 'downloading' } })
    try {
      const result = await skillDeploymentRuntime.executeDeployment(cfg, payload, CLIENT_HOME)
      await sendStatus('SUCCEEDED', {
        result: {
          ...result,
          phase: 'verifying',
          restartRequired: payload.platform === 'jiuwenswarm',
        },
      })
    } catch (err) {
      await sendStatus('FAILED', {
        result: { state: 'FAILED', phase: 'applying', restored: err.restored === true },
        error: { code: err.code || 'SKILL_DEPLOYMENT_FAILED', message: err.message },
      })
    }
    return
  }

  if (action === 'PREPARE_EXECUTION_ENVIRONMENT') {
    await sendStatus('RUNNING', { result: { state: 'checking' } })
    try {
      const { executePreparation, markPreparationReported } = require(path.join(path.dirname(require.resolve(executionRuntimePath())), 'environment/task-runner.cjs'))
      const result = await executePreparation(frame, { cfg, baseDir: CLIENT_HOME,
        report: progress => sendStatus('RUNNING', { result: progress }) })
      if (result.state === 'ready') {
        Object.assign(cfg, loadConfig())
        try { await reportEnvironmentCapabilities(cfg, result) }
        catch (cause) { logErr('environment capability report deferred until reconnect', cause.message); return }
      }
      const reported = await sendStatus(result.state === 'failed' ? 'FAILED' : 'SUCCEEDED', { result,
        ...(result.state === 'failed' ? { error: { code: result.issues[0]?.code, message: result.issues[0]?.message } } : {}) })
      if (reported !== false) await markPreparationReported(CLIENT_HOME, payload.contextDigest, frame.commandId)
    } catch {
      await sendStatus('FAILED', { error: { code: 'ENVIRONMENT_PREPARATION_FAILED', message: '运行环境准备中断或超时，请检查执行机后再次点击“下一步”。' } })
    }
    return
  }

  if (action === 'REFRESH_CAPABILITIES') {
    await sendStatus('RUNNING', {})
    await refreshCapabilityReports(cfg, { force: true })
    await sendStatus('SUCCEEDED', { result: { state: 'REFRESHED' } })
    return
  }

  if (action === 'APPLY_CLIENT_CONFIG' || action === 'PREPARE_EXPERIMENT_CASE') {
    await sendStatus('RUNNING', { result: { state: 'PULLING' } })
    try {
      const written = await applyConfigSnapshot(cfg, payload)
      await sendStatus('SUCCEEDED', {
        result: {
          state: 'WRITTEN',
          configRef: payload.configRef,
          configVersion: written.configVersion,
          checksum: written.checksum,
          writtenAt: new Date().toISOString(),
        },
      })
    } catch (err) {
      await sendStatus('FAILED', {
        result: { state: 'PULLING' },
        error: { code: err.code || 'CONFIG_APPLY_FAILED', message: err.message },
      })
    }
    return
  }

  if (action === 'RUN_EXPERIMENT_CASE') {
    const cancellationFile = experimentCancellationFile(frame.commandId)
    if (fs.existsSync(cancellationFile)) {
      atomicWriteJson(cancellationFile, { confirmed: true })
      ordinaryExperimentStore.accept(frame.commandId)
      ordinaryExperimentStore.finish(frame.commandId)
      await sendStatus('FAILED', { error: { code: 'EXECUTION_CANCELLED', message: '实验已取消' } })
      return
    }
    const executionKind = payload.skillExecution ? 'skill' : 'ordinary'
    if (!tryAcquireExecutionSlot(executionKind, frame.commandId)) {
      await sendStatus('FAILED', {
        error: { code: 'CLIENT_BUSY', message: '本机已有 Agent 或故障注入任务运行，拒绝并发执行实验 Case' },
      })
      return
    }
    const controller = new AbortController()
    experimentControllers.set(frame.commandId, controller)
    let markSettled
    experimentSettled.set(frame.commandId, new Promise((resolve) => { markSettled = resolve }))
    if (fs.existsSync(cancellationFile)) controller.abort()
    let terminationConfirmed = true
    try {
      ordinaryExperimentStore.accept(frame.commandId)
      await sendStatus('RUNNING', {})
      const result = await runExperimentCase(cfg, { ...payload, signal: controller.signal,
        onBeforeChildSpawn: () => ordinaryExperimentStore.launching(frame.commandId),
        onChildSpawn: (child) => ordinaryExperimentStore.started(frame.commandId, child),
      }, async ({ traceId, startedAt }) => {
        await sendStatus('RUNNING', {
          result: { state: 'TRACE_STARTED', traceId, startedAt },
        })
      })
      await sendStatus('SUCCEEDED', { result })
    } catch (err) {
      terminationConfirmed = !['CANCELLATION_UNCONFIRMED', 'RUN_STATE_WRITE_FAILED'].includes(err.code)
      await sendStatus('FAILED', {
        result: err.runFacts || undefined,
        error: { code: err.code || 'CASE_RUN_FAILED', message: err.message },
      })
    } finally {
      experimentControllers.delete(frame.commandId)
      try { ordinaryExperimentStore.finish(frame.commandId, terminationConfirmed) }
      finally {
        releaseExecutionSlot(executionKind, frame.commandId)
        experimentSettled.delete(frame.commandId)
        markSettled()
      }
    }
    return
  }

  if (action === 'RUN_BENCHMARK_CASE') {
    if (!benchmarkExecutor) {
      await sendStatus('FAILED', {
        error: { code: 'BENCHMARK_RUNTIME_UNAVAILABLE', message: 'Benchmark 执行运行时未就绪' },
      })
      return
    }
    try {
      const result = await benchmarkExecutor.accept(payload.request)
      await sendStatus('RUNNING', { result: { state: 'ACCEPTED', runId: result.runId } })
      await sendStatus('SUCCEEDED', { result })
    } catch (err) {
      await sendStatus('FAILED', {
        error: { code: err.code || 'BENCHMARK_ACCEPT_FAILED', message: err.message },
      })
    }
  }
}

/**
 * 通过已安装的平台适配器启动 Case。
 * 平台可执行文件、工作目录和启动参数都由本地决定 —— 指令只给结构化输入。
 */
function signalProcessTree(child, signal) {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    return spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5_000, stdio: 'ignore' }).status === 0
  }
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal)
      return
    } catch {
      /* fall through to the direct child */
    }
  }
  try {
    child.kill(signal)
  } catch {
    /* already exited */
  }
}

function inspectOpencodeRunEvent(line) {
  try {
    const parsed = JSON.parse(String(line || '').trim())
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const nestedEvent = parsed.event && typeof parsed.event === 'object' ? parsed.event : null
    const outerType = String(parsed.type || '').toLowerCase()
    const type = outerType === 'event' && nestedEvent?.type
      ? String(nestedEvent.type).toLowerCase()
      : String(outerType || nestedEvent?.type || '').toLowerCase()
    const properties = nestedEvent?.properties || parsed.properties || {}
    const rawStatus = properties?.status?.type
      || properties?.status
      || properties?.info?.status
      || parsed.status?.type
      || parsed.status
    const status = String(rawStatus || '').toLowerCase()
    const statusInfo = properties.status || parsed.status || {}
    const part = parsed.part || properties?.part || {}
    const partType = String(part?.type || '').toLowerCase()
    const messageInfo = parsed.message || parsed.info || properties?.info || {}
    const messageRole = String(messageInfo?.role || parsed.role || '').toLowerCase()
    const delta = properties?.delta ?? parsed.delta
    const directText = ['text', 'reasoning'].includes(type)
      && String(part?.text ?? parsed.text ?? '').length > 0
    const directModelEvent = directText || [
      'tool',
      'tool_use',
      'tool_result',
      'step_finish',
    ].includes(type)
    const assistantDelta = type === 'message.part.delta'
      && typeof delta === 'string'
      && delta.length > 0
    const assistantPart = type === 'message.part.updated'
      && (
        ['reasoning', 'tool', 'tool_use', 'step-finish', 'step_finish'].includes(partType)
        || (
          partType === 'text'
          && messageRole === 'assistant'
          && typeof part?.text === 'string'
          && part.text.length > 0
        )
      )
      && messageRole !== 'user'
    return {
      traceId: traceIdFromJson(parsed),
      idle: type === 'session.idle'
        || ((type === 'session.status' || type === 'session.updated') && status === 'idle'),
      error: extractStructuredAgentError(line),
      ...(type === 'session.status' && status === 'retry' ? {
        retry: { message: statusInfo.message || '模型请求重试', attempt: statusInfo.attempt },
      } : {}),
      modelResponse: directText || ['tool', 'tool_use'].includes(type) || assistantDelta
        || (assistantPart && !['step-finish', 'step_finish'].includes(partType)),
      modelActivity: directModelEvent || assistantDelta || assistantPart,
      type,
    }
  } catch {
    return null
  }
}

function inspectXiaooRunEvent(line) {
  try {
    const parsed = JSON.parse(String(line || '').trim())
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const type = String(parsed.type || '').toLowerCase()
    const data = parsed.data && typeof parsed.data === 'object' ? parsed.data : {}
    // Only lifecycle events own a session; tool output may mention another session.
    const candidate = type === 'session_start' ? traceIdFromJson(data) : null
    const nativeId = candidate?.includes(':') ? candidate.split(':').slice(1).join(':') : candidate
    return {
      traceId: nativeId && nativeId !== 'unknown' ? nativeId : null,
      idle: ['response', 'done', 'complete'].includes(type),
      error: extractStructuredAgentError(line),
      modelActivity: (type === 'response' && typeof data.raw_reply === 'string' && data.raw_reply.trim().length > 0)
        || (['text', 'reasoning', 'text_delta'].includes(type) && typeof data.text === 'string' && data.text.length > 0)
        || ['tool', 'tool_call', 'tool_use', 'tool_result'].includes(type),
      type,
    }
  } catch {
    return null
  }
}

function createXiaooActivityEvidence() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-xiaoo-activity-'))
  const startedAtMs = Date.now()
  return {
    env: { AGENT_INSIGHT_XIAOO_ACTIVITY_DIR: directory },
    read(sessionId) {
      if (!sessionId) return null
      try {
        const name = createHash('sha256').update(sessionId).digest('hex')
        const file = path.join(directory, `${name}.json`)
        if (fs.statSync(file).size > 4096) return null
        const record = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (record.sessionId !== sessionId || record.modelActivity !== true
          || !Number.isSafeInteger(record.observedAtMs)
          || record.observedAtMs < startedAtMs || record.observedAtMs > Date.now()) return null
        return record
      } catch { return null }
    },
    cleanup() {
      try { fs.rmSync(directory, { recursive: true, force: true }) } catch {}
    },
  }
}

function createPiEventInspector(invocation) {
  let sessionSeen = false
  let pendingError = null
  let settled = false
  return (line, final = false) => {
    let event
    try { event = JSON.parse(String(line || '').trim()) } catch { event = null }
    const type = event?.type
    if (type === 'session') {
      if (event.id !== invocation.sessionId) {
        return { failureCode: 'TRACE_ID_MISMATCH', error: 'Pi 返回的 Session ID 与本次执行不一致' }
      }
      sessionSeen = true
    }
    const message = event?.message
    if (type === 'message_end' && message?.role === 'assistant') {
      pendingError = ['error', 'aborted'].includes(message.stopReason)
        ? `Pi runtime: ${message.errorMessage || message.stopReason}` : null
    }
    if (type === 'auto_retry_end' && event.success === false) pendingError = String(event.error || pendingError || 'Pi retry exhausted')
    if (type === 'error') pendingError = extractStructuredAgentError(line) || 'Pi runtime error'
    if (type === 'agent_settled') settled = true
    const delta = event?.assistantMessageEvent
    const modelActivity = (type === 'message_update'
      && ((['text_delta', 'thinking_delta', 'toolcall_delta'].includes(delta?.type) && Boolean(delta.delta))
        || delta?.type === 'toolcall_start'))
      || (type === 'message_end' && message?.role === 'assistant'
        && Array.isArray(message.content) && message.content.some(part =>
          (part.type === 'text' && Boolean(part.text)) || (part.type === 'thinking' && Boolean(part.thinking))
          || part.type === 'toolCall'))
      || ['tool_execution_start', 'tool_execution_end'].includes(type)
    return {
      type, modelActivity,
      traceId: sessionSeen ? `${invocation.sessionId}__task0` : null,
      error: (settled || final) ? pendingError : null,
      idle: settled,
      deferFailureUntilExit: settled,
      ...(final && !settled && !pendingError ? {
        failureCode: 'AGENT_INCOMPLETE', error: 'Pi 进程退出前未收到 agent_settled',
      } : {}),
    }
  }
}

const runtimeAdapters = {
  opencode: {
    inspectEvent: inspectOpencodeRunEvent,
    buildInvocation: buildOpencodeInvocation,
    probe: inspectOpencodeRuntime,
    requireReady: true,
    noOutputCode: 'MODEL_NO_RESPONSE',
    firstResponseTimeoutSeconds: DEFAULT_FIRST_MODEL_RESPONSE_TIMEOUT_SECONDS,
  },
  xiaoo: {
    useLoginShell: true,
    inspectEvent: inspectXiaooRunEvent,
    createActivityEvidence: createXiaooActivityEvidence,
    // Native JSON CLI omits intermediate tool events and can end with an empty raw_reply.
    deferNoOutputUntilExit: true,
    buildInvocation: buildXiaooInvocation,
    probe: probeXiaooRuntime,
    noOutputCode: 'AGENT_NO_OUTPUT',
  },
  'pi-agent': {
    executableName: 'pi',
    useLoginShell: true,
    createEventInspector: createPiEventInspector,
    requireReady: true,
    buildInvocation: buildPiInvocation,
    probe: probePiRuntime,
    noOutputCode: 'AGENT_NO_OUTPUT',
    firstResponseTimeoutSeconds: DEFAULT_FIRST_MODEL_RESPONSE_TIMEOUT_SECONDS,
  },
}

async function runExperimentCase(cfg, payload, onTraceId = async () => {}) {
  payload.signal?.throwIfAborted()
  const conversation = normalizeExecutionConversation(payload.conversation)
  const { conversationSessionId: ignoredSessionId, ...safePayload } = payload
  payload = safePayload
  if (conversation && (payload.platform !== 'opencode' || payload.skillExecution?.version === 2)) {
    throw createAgentRunError('MULTI_TURN_UNSUPPORTED', '当前执行端或评测模式不支持多轮对话')
  }
  if (payload.platform === 'jiuwenswarm') {
    if (payload.skillExecution) throw createAgentRunError('AGENT_RUNTIME_UNAVAILABLE', 'JiuwenSwarm 暂不支持 Skill 版本隔离实验')
    return require('./jiuwen-experiment-runtime.cjs').run(payload)
  }
  const executable = which(runtimeAdapters[String(payload.platform)]?.executableName || String(payload.platform))
  if (conversation && inspectOpencodeRuntime(executable).major !== 2) throw createAgentRunError('MULTI_TURN_UNSUPPORTED', '多轮执行需要支持会话续接的 OpenCode v2')
  let isolated = payload.skillExecution && executable ? prepareSkillExperimentWorkspace(executable, payload, undefined, cfg.clientId) : null
  if (!payload.skillExecution && !payload.cwd) {
    const root = path.join(cfg.workspaceBase || CLIENT_HOME, 'experiment-workspaces')
    fs.mkdirSync(root, { recursive: true })
    const cwd = fs.mkdtempSync(path.join(root, 'case-'))
    isolated = { cwd, env: {}, cleanup() { fs.rmSync(cwd, { recursive: true, force: true }) } }
  }
  let discardWorkspace = false
  try {
    if (payload.platform === 'opencode' && executable) {
      const cwd = isolated?.cwd || path.resolve(payload.cwd || cfg.workspaceBase)
      fs.mkdirSync(cwd, { recursive: true })
      const checked = await checkOpenCodeModelConfigAsync(executable, { agent: payload.agent, model: payload.model }, {
        cwd, env: { ...process.env, ...isolated?.env, PWD: cwd }, signal: payload.signal,
      })
      payload = { ...payload, model: checked.model }
      payload.signal?.throwIfAborted()
    }
    if (!conversation) return await runExperimentCaseImpl(cfg, payload, onTraceId, isolated)
    if (String(payload.input || '').trim() !== conversation.turns[0].input.trim()) throw createAgentRunError('INVALID_CONVERSATION', 'Case 输入与首轮输入不一致')
    const sessionId = `ses_${randomBytes(13).toString('hex')}`
    const completedTurnIds = []
    const startedAt = new Date().toISOString()
    const deadline = Date.now() + Math.max(1, Number(payload.timeoutSeconds) || 600) * 1000
    let result, reported = false
    for (const turn of conversation.turns) {
      payload.signal?.throwIfAborted()
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw createAgentRunError('AGENT_TIMEOUT', '多轮 Case 执行超时')
      result = await runExperimentCaseImpl(cfg, { ...payload, conversationSessionId: sessionId,
        input: turn.input, timeoutSeconds: remaining / 1000,
      }, async facts => {
        if (!reported) { reported = true; await onTraceId(facts) }
      }, isolated)
      if (result.traceId !== sessionId) throw createAgentRunError('TRACE_ID_MISMATCH', '逐轮执行返回了不同的会话')
      completedTurnIds.push(turn.id)
    }
    return { ...result, startedAt, conversation: { version: 1, sessionId, completedTurnIds } }
  } catch (error) {
    discardWorkspace = error.code === 'MODEL_UNAVAILABLE'
    if (payload.signal?.aborted && error.code !== 'EXECUTION_CANCELLED') throw createAgentRunError('EXECUTION_CANCELLED', '实验已取消')
    throw error
  } finally { isolated?.cleanup(discardWorkspace || Boolean(payload.signal?.aborted)) }
}

function normalizeExecutionConversation(value) {
  if (value === undefined) return undefined
  const invalid = () => { throw createAgentRunError('INVALID_CONVERSATION', '无效的逐轮 conversation 合同，只允许版本、轮次标识和输入') }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1
    || Object.keys(value).some(key => !['version', 'turns'].includes(key)) || !Array.isArray(value.turns)
    || value.turns.length < 1 || value.turns.length > 20) invalid()
  const ids = new Set()
  const turns = value.turns.map(turn => {
    if (!turn || typeof turn !== 'object' || Array.isArray(turn) || Object.keys(turn).some(key => !['id', 'input'].includes(key))
      || typeof turn.id !== 'string' || !turn.id || turn.id.length > 100 || ids.has(turn.id)
      || typeof turn.input !== 'string' || !turn.input.trim() || turn.input.length > 20000) invalid()
    ids.add(turn.id)
    return { id: turn.id, input: turn.input }
  })
  return { version: 1, turns }
}

function flushOpencodeTrace(traceId, { home = getAgentInsightHome(), timeoutMs = 20_000 } = {}) {
  const uploader = path.join(home, 'opencode_uploader_client.js')
  if (!/^ses_[a-zA-Z0-9_-]+$/.test(traceId || '') || !fs.existsSync(uploader)) return Promise.resolve(false)
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(process.execPath, [uploader], {
        cwd: home,
        env: { ...process.env, AGENT_INSIGHT_HOME: home, AGENT_INSIGHT_UPLOADER_NO_MAIN: '0',
          AGENT_INSIGHT_UPLOADER_FORCE: '1', AGENT_INSIGHT_UPLOADER_FORCE_SESSION: traceId,
          AGENT_INSIGHT_UPLOADER_RECHECK_ONLY: '1',
          AGENT_INSIGHT_UPLOADER_SPOOL_FILE: '' },
        stdio: 'ignore',
      })
    } catch { resolve(false); return }
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false) }, timeoutMs)
    child.once('error', () => { clearTimeout(timer); resolve(false) })
    child.once('close', code => { clearTimeout(timer); resolve(code === 0) })
  })
}

async function runExperimentCaseImpl(cfg, payload, onTraceId, isolated) {
  payload.signal?.throwIfAborted()
  const platform = String(payload.platform || '')
  const runtime = runtimeAdapters[platform]
  const agent = String(payload.agent || '')
  const model = payload.model ? String(payload.model) : null
  const input = String(payload.input || '')
  const triggerRouting = payload.skillExecution?.version === 2 && payload.skillExecution.mode === 'trigger'
  const triggerTarget = triggerRouting
    ? String(payload.skillExecution.targetSkillName || '') : null
  if (!platform || !agent || !input) throw new Error('platform、agent 与 input 必填')
  if (triggerRouting && (!triggerTarget || !payload.skillExecution.skills?.some((skill) => skill.name === triggerTarget))) {
    throw createAgentRunError('TRIGGER_EVIDENCE_MISSING', '触发分析目标 Skill 不在冻结快照中')
  }

  const executable = which(runtime?.executableName || platform)
  if (!executable) {
    const err = new Error(`平台可执行文件不可用: ${platform}`)
    err.code = 'PLATFORM_NOT_AVAILABLE'
    throw err
  }
  if (runtime?.requireReady) {
    const availability = runtime.probe(executable)
    if (!availability.ready) throw createAgentRunError('AGENT_RUNTIME_UNAVAILABLE', availability.reason || `${platform} CLI 或 Trace Collector 未就绪，请检查安装注册与上传配置`)
  }

  const cwd = isolated?.cwd || (payload.cwd ? path.resolve(String(payload.cwd)) : cfg.workspaceBase)
  const correlation = payload.correlation || {}
  const env = {
    ...process.env,
    ...isolated?.env,
    PWD: cwd,
    AGENT_INSIGHT_CLIENT_ID: cfg.clientId,
    AGENT_INSIGHT_EXPERIMENT_ID: String(correlation.experimentId || ''),
    AGENT_INSIGHT_EXPERIMENT_RUN_ID: String(correlation.experimentRunId || ''),
    AGENT_INSIGHT_CASE_RUN_ID: String(correlation.caseRunId || ''),
    AGENT_INSIGHT_CONFIG_VERSION: String(payload.configVersion || ''),
    AGENT_INSIGHT_PLATFORM: platform,
  }
  const invocation = buildExperimentCaseInvocation(executable, {
    platform,
    agent,
    model,
    input,
    literalInput: triggerRouting,
    correlation,
    conversationSessionId: payload.conversationSessionId,
  })
  if (invocation.sessionId && platform === 'opencode') env.AGENT_INSIGHT_EXPERIMENT_SESSION_ID = invocation.sessionId
  const runtimePlan = agentRuntimeOptions().runtimeInvocationOptions(platform, agent, payload.agentOptions)
  const effectiveAgentOptions = runtimePlan.agentOptions
  const preparedRuntime = agentRuntimeOptions().prepareRuntimeInvocation(runtimePlan, cwd)
  let eventChannel
  try {
  invocation.args.push(...preparedRuntime.args)
  Object.assign(env, preparedRuntime.env)
  const launch = buildAgentProcessLaunch(platform, executable, invocation, cwd)
  eventChannel = platform === 'opencode' ? prepareOpencodeEventChannel(env, inspectOpencodeRuntime(executable).major) : null
  if (eventChannel) {
    Object.assign(env, eventChannel.env)
    launch.stdio = [...launch.stdio, 'pipe']
  }
  const inspectEvent = runtime?.createEventInspector?.(invocation) || runtime?.inspectEvent
  const timeoutMs = Math.max(1, Number(payload.timeoutSeconds) || 600) * 1000
  const startupTimeoutSeconds = Math.max(1, Math.min(120, Number(payload.startupTimeoutSeconds) || 120))
  const configuredFirstResponseSeconds = payload.firstModelResponseTimeoutSeconds === null
    || payload.firstModelResponseTimeoutSeconds === undefined
    || payload.firstModelResponseTimeoutSeconds === ''
    ? Number.NaN
    : Number(payload.firstModelResponseTimeoutSeconds)
  const firstModelResponseTimeoutSeconds = Number.isFinite(configuredFirstResponseSeconds)
    ? Math.max(1, Math.min(300, configuredFirstResponseSeconds))
    : runtime?.firstResponseTimeoutSeconds || timeoutMs / 1000
  const firstModelResponseTimeoutMs = firstModelResponseTimeoutSeconds * 1000
  const startedAt = new Date().toISOString()

  return await new Promise((resolve, reject) => {
    fs.mkdirSync(cwd, { recursive: true })
    const activityEvidence = runtime?.createActivityEvidence?.()
    let child
    try {
      payload.onBeforeChildSpawn?.()
      child = spawn(launch.executable, launch.args, {
        cwd,
        env: { ...env, ...activityEvidence?.env },
        stdio: launch.stdio,
        detached: process.platform !== 'win32',
      })
    } catch (err) {
      activityEvidence?.cleanup()
      reject(err)
      return
    }
    experimentChildren.add(child)
    if (payload.onChildSpawn) {
      try { payload.onChildSpawn(child) }
      catch (error) {
        signalProcessTree(child, 'SIGKILL')
        activityEvidence?.cleanup()
        experimentChildren.delete(child)
        error.code ||= 'RUN_STATE_WRITE_FAILED'
        reject(error)
        return
      }
    }
    let stderr = ''
    let stdoutBuffer = ''
    let traceId = null
    let stdinError = null
    let timedOut = false
    let settled = false
    let earlyFailure = null
    let cancellationTreeConfirmed = false
    let modelActivityObserved = false
    let modelActivitySource = null
    let firstModelActivityAt = null
    const structuredErrors = []
    let traceReport = Promise.resolve()
    let timeoutTimer = null
    let modelStartTimer = null
    let forceKillTimer = null
    let hardStopTimer = null
    let failureMonitor = null
    let eventReader = null
    let eventPoll = null
    let eventOffset = 0
    const eventDecoder = new StringDecoder('utf8')
    const drainEventFile = () => {
      if (!eventChannel?.eventFile || !eventReader) return
      let fd
      try {
        fd = fs.openSync(eventChannel.eventFile, 'r')
        const end = fs.fstatSync(fd).size
        const buffer = Buffer.alloc(Math.min(64 * 1024, Math.max(0, end - eventOffset)))
        while (eventOffset < end) {
          const size = fs.readSync(fd, buffer, 0, Math.min(buffer.length, end - eventOffset), eventOffset)
          if (!size) break
          eventOffset += size
          eventReader.push(eventDecoder.write(buffer.subarray(0, size)))
        }
      } catch {} finally { if (fd !== undefined) fs.closeSync(fd) }
    }
    let eventReadyTimer = null
    let startupTimer = null
    let routingStartedAt = null
    let observedModel = null
    let triggerHit = false
    const triggeredSkills = new Set()
    if (invocation.stdin !== null && child.stdin) {
      child.stdin.on('error', (err) => {
        stdinError = err
        signalProcessTree(child, 'SIGTERM')
      })
      child.stdin.end(invocation.stdin, 'utf8')
    }
    const captureTraceId = (candidate) => {
      if (traceId || !candidate || (platform === 'opencode' && invocation.sessionId && candidate !== invocation.sessionId)) return
      traceId = candidate
      traceReport = Promise.resolve(onTraceId({ traceId, startedAt })).catch((err) => {
        logErr(`early trace id report failed (${traceId}):`, err.message)
      })
    }
    const clearTimers = () => {
      if (eventPoll) clearInterval(eventPoll)
      if (startupTimer) clearTimeout(startupTimer)
      if (eventReadyTimer) clearTimeout(eventReadyTimer)
      failureMonitor?.dispose()
      payload.signal?.removeEventListener('abort', cancelAgent)
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (modelStartTimer) clearTimeout(modelStartTimer)
      if (forceKillTimer) clearTimeout(forceKillTimer)
      if (hardStopTimer) clearTimeout(hardStopTimer)
    }
    const observeModelActivity = (source = 'stdout', observedAtMs = Date.now()) => {
      if (modelActivityObserved) return
      modelActivityObserved = true
      modelActivitySource = source
      firstModelActivityAt = new Date(observedAtMs).toISOString()
      if (modelStartTimer) {
        clearTimeout(modelStartTimer)
        modelStartTimer = null
      }
    }
    const terminateForEarlyFailure = (code, message) => {
      if (settled || earlyFailure || (triggerHit && !payload.signal?.aborted)) return
      earlyFailure = { code, message, detectedAt: new Date().toISOString() }
      failureMonitor?.dispose()
      if (modelStartTimer) {
        clearTimeout(modelStartTimer)
        modelStartTimer = null
      }
      cancellationTreeConfirmed = signalProcessTree(child, 'SIGTERM') === true
      forceKillTimer = setTimeout(() => { cancellationTreeConfirmed = signalProcessTree(child, 'SIGKILL') === true }, 2_000)
      hardStopTimer = setTimeout(() => void finishAgentRun(null, 'SIGKILL'), 5_000)
    }
    const stopAfterTriggerHit = () => {
      if (triggerHit || settled || earlyFailure || timedOut || payload.signal?.aborted) return
      triggerHit = true
      failureMonitor?.dispose()
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null }
      if (modelStartTimer) { clearTimeout(modelStartTimer); modelStartTimer = null }
      signalProcessTree(child, 'SIGTERM')
      forceKillTimer = setTimeout(() => signalProcessTree(child, 'SIGKILL'), 2_000)
      hardStopTimer = setTimeout(() => {
        earlyFailure = { code: 'CANCELLATION_UNCONFIRMED', message: 'Skill 已触发，但 Agent 进程未确认退出' }
        void finishAgentRun(null, 'SIGKILL')
      }, 5_000)
    }
    const cancelAgent = () => {
      terminateForEarlyFailure('EXECUTION_CANCELLED', '实验已取消')
      // Cancellation is acknowledged only after the child actually closes.
      if (hardStopTimer) { clearTimeout(hardStopTimer); hardStopTimer = null }
    }
    const startModelResponseTimer = () => {
      if (runtime && !modelActivityObserved && !modelStartTimer && firstModelResponseTimeoutMs < timeoutMs) {
        modelStartTimer = setTimeout(() => terminateForEarlyFailure(
          'MODEL_START_TIMEOUT',
          `${platform} 会话在 ${firstModelResponseTimeoutSeconds} 秒内未产生首个模型输出或工具调用，已提前终止`,
        ), firstModelResponseTimeoutMs)
      }
    }
    const startExecutionTimers = () => {
      if (timeoutTimer || settled || earlyFailure || payload.signal?.aborted) return
      if (startupTimer) { clearTimeout(startupTimer); startupTimer = null }
      if (triggerRouting) routingStartedAt = new Date().toISOString()
      timeoutTimer = setTimeout(() => {
        if (payload.signal?.aborted || settled || earlyFailure || triggerHit) return
        timedOut = true
        terminateForEarlyFailure(triggerRouting ? 'TRIGGER_ROUTING_TIMEOUT' : 'AGENT_TIMEOUT', triggerRouting
          ? `Skill 路由在会话就绪后超过 ${Math.ceil(timeoutMs / 1000)} 秒，无法判定是否触发`
          : `平台 ${platform} Agent 执行超过 ${Math.ceil(timeoutMs / 1000)} 秒，已终止进程组`)
      }, timeoutMs)
      if (triggerRouting || !eventChannel) startModelResponseTimer()
    }
    const consumeStdoutLine = (line, final = false, source = 'stdout') => {
      const event = inspectEvent?.(line, final)
      if (!triggerHit) failureMonitor?.onEvent(event)
      captureTraceId(runtime ? event?.traceId : extractTraceIdFromJsonLine(line))
      const structuredError = event?.error || (!runtime?.createEventInspector && extractStructuredAgentError(line))
      if (structuredError && !triggerHit) structuredErrors.push(structuredError)
      if (!runtime || !event) return
      if (event.modelActivity) observeModelActivity(source)
      if (event.error && !triggerHit) {
        const classified = classifyAgentExitFailure({
          platform,
          exitCode: null,
          signal: null,
          diagnostic: event.error,
          structured: true,
        })
        const code = event.failureCode || (classified.code === 'AGENT_EXIT_NONZERO' ? 'MODEL_ERROR' : classified.code)
        const message = classified.code === 'AGENT_EXIT_NONZERO'
          ? `${platform} 会话报告运行错误: ${sanitizeAgentDiagnostic(event.error) || '未知错误'}`
          : classified.message
        if (settled || event.deferFailureUntilExit) {
          if (!earlyFailure) earlyFailure = { code, message, detectedAt: new Date().toISOString() }
        } else {
          terminateForEarlyFailure(code, message)
        }
      } else if (event.idle && !modelActivityObserved && !triggerHit && !runtime.deferNoOutputUntilExit) {
        const code = runtime.noOutputCode
        const message = `${platform} 会话已结束，但未观察到任何模型输出或工具调用`
        if (settled || event.deferFailureUntilExit) {
          if (!earlyFailure) earlyFailure = { code, message, detectedAt: new Date().toISOString() }
        } else {
          terminateForEarlyFailure(code, message)
        }
      }
    }
    if (platform === 'opencode') failureMonitor = createOpencodeFailureMonitor({
      inspectEvent, onFailure: terminateForEarlyFailure,
    })
    if (eventChannel) {
      eventReader = createOpencodeEventReader(eventChannel.token, {
        onReady: () => {},
        onSession: (sessionId) => {
          captureTraceId(sessionId)
          if (triggerRouting) startExecutionTimers()
          else {
            if (eventReadyTimer) { clearTimeout(eventReadyTimer); eventReadyTimer = null }
            startModelResponseTimer()
          }
        },
        onEvent: (event) => { if (!settled && !earlyFailure && !triggerHit) consumeStdoutLine(JSON.stringify(event), false, 'event-channel') },
        onModel: (value) => {
          if (typeof value === 'string' && value.trim() && !observedModel) observedModel = value.trim()
        },
        onTrigger: (skillName) => {
          if (settled || earlyFailure || timedOut || payload.signal?.aborted) return
          if (!triggerTarget || typeof skillName !== 'string' || !payload.skillExecution.skills.some((skill) => skill.name === skillName)) return
          triggeredSkills.add(skillName)
          observeModelActivity('event-channel')
          if (skillName === triggerTarget) stopAfterTriggerHit()
        },
      })
      if (!triggerRouting) eventReadyTimer = setTimeout(() => terminateForEarlyFailure(
        'EVENT_MONITOR_UNAVAILABLE', eventReader?.ready
          ? `OpenCode 启动准备超过 ${startupTimeoutSeconds} 秒，尚未创建根会话；请查看启动日志`
          : `OpenCode 启动准备超过 ${startupTimeoutSeconds} 秒，尚未收到监测通道就绪信号；请查看启动日志`,
      ), startupTimeoutSeconds * 1000)
      if (eventChannel.eventFile) eventPoll = setInterval(drainEventFile, 25)
      child.stdio[3].setEncoding('utf8')
      child.stdio[3].on('data', (chunk) => eventReader.push(String(chunk)))
      child.stdio[3].on('error', () => terminateForEarlyFailure('EVENT_MONITOR_UNAVAILABLE', 'OpenCode 失败监测通道异常断开'))
    }
    child.stdio[launch.stdoutIndex].setEncoding('utf8')
    child.stdio[launch.stderrIndex].setEncoding('utf8')
    child.stdio[launch.stdoutIndex].on('data', (c) => {
      stdoutBuffer += String(c)
      const lines = stdoutBuffer.split(/\r?\n/)
      stdoutBuffer = lines.pop() || ''
      for (const line of lines) {
        consumeStdoutLine(line)
      }
      if (structuredErrors.length > 20) structuredErrors.splice(0, structuredErrors.length - 20)
      if (platform === 'opencode' && inspectEvent(stdoutBuffer)) {
        consumeStdoutLine(stdoutBuffer)
        stdoutBuffer = ''
      } else if (!runtime?.createEventInspector) {
        captureTraceId(runtime ? inspectEvent(stdoutBuffer)?.traceId : extractTraceIdFromJsonLine(stdoutBuffer))
      }
      if (stdoutBuffer.length > 1024 * 1024) stdoutBuffer = stdoutBuffer.slice(-1024 * 1024)
    })
    child.stdio[launch.stderrIndex].on('data', (c) => {
      stderr += String(c)
      if (!triggerHit) failureMonitor?.onStderr(String(c))
      if (stderr.length > 1024 * 1024) stderr = stderr.slice(-1024 * 1024)
    })
    const waitForTraceReport = () => new Promise((done) => {
      const reportTimer = setTimeout(done, 5_000)
      traceReport.finally(() => {
        clearTimeout(reportTimer)
        done()
      })
    })
    const finishAgentRun = async (code, signal) => {
      if (settled) return
      settled = true
      consumeStdoutLine(stdoutBuffer)
      stdoutBuffer = ''
      const monitorFailure = triggerHit ? null : failureMonitor?.finish()
      if (!earlyFailure && monitorFailure) earlyFailure = monitorFailure
      if (!earlyFailure && !timedOut && !payload.signal?.aborted && eventReader && !eventReader.ready) {
        earlyFailure = { code: 'EVENT_MONITOR_UNAVAILABLE', message: 'OpenCode 失败监测通道未就绪，请检查插件加载' }
      }
      clearTimers()
      if (payload.signal?.aborted) {
        let confirmed = cancellationTreeConfirmed || signalProcessTree(child, 'SIGKILL') === true
        if (process.platform !== 'win32') {
          const deadline = Date.now() + 2_000
          do {
            try { process.kill(-child.pid, 0) }
            catch (error) { confirmed = error.code === 'ESRCH'; break }
            await new Promise((resolve) => setTimeout(resolve, 50))
          } while (Date.now() < deadline)
        }
        if (!confirmed) earlyFailure = { code: 'CANCELLATION_UNCONFIRMED', message: '已请求终止，但进程树退出尚未确认' }
      }
      experimentChildren.delete(child)
      consumeStdoutLine(stdoutBuffer)
      if (runtime?.createEventInspector && code === 0 && !timedOut && !earlyFailure && !stdinError) consumeStdoutLine('', true)
      if (code === 0 && !timedOut && !earlyFailure && !stdinError && !modelActivityObserved) {
        const evidence = activityEvidence?.read(traceId)
        if (evidence) observeModelActivity('collector', evidence.observedAtMs)
      }
      activityEvidence?.cleanup()
      await waitForTraceReport()
      if (platform === 'opencode' && traceId) {
        const flushed = await flushOpencodeTrace(traceId)
        if (!flushed) logErr(`OpenCode Trace 收尾上传未完成，等待采集器重试 (${traceId})`)
      }
      const finishedAt = new Date().toISOString()
      const runFacts = {
        state: 'AGENT_EXITED',
        ...(effectiveAgentOptions ? { agentOptions: effectiveAgentOptions } : {}),
        ...(traceId ? { traceId } : {}),
        exitCode: code,
        signal: signal || undefined,
        timedOut,
        modelActivityObserved,
        ...(eventReader ? { eventMonitorReady: eventReader.ready, eventSignalCount: eventReader.signalCount } : {}),
        ...(triggerTarget ? { observedModel } : {}),
        ...(triggerRouting ? {
          routingStartedAt, startupTimeoutSeconds,
          startupDurationMs: routingStartedAt ? Date.parse(routingStartedAt) - Date.parse(startedAt) : null,
          workspaceReused: Boolean(isolated?.reused),
        } : {}),
        modelActivitySource: modelActivitySource || undefined,
        firstModelActivityAt: firstModelActivityAt || undefined,
        firstModelResponseTimeoutSeconds: runtime
          ? firstModelResponseTimeoutSeconds
          : undefined,
        failureDetectedAt: earlyFailure?.detectedAt || undefined,
        stderr: sanitizeAgentDiagnostic(stderr, 2_000) || undefined,
        startedAt,
        finishedAt,
      }
      let failure = null
      if (earlyFailure) {
        failure = createAgentRunError(earlyFailure.code, earlyFailure.message, runFacts)
      } else if (timedOut) {
        failure = createAgentRunError(
          'AGENT_TIMEOUT',
          `平台 ${platform} Agent 执行超过 ${Math.ceil(timeoutMs / 1000)} 秒，已终止进程组`,
          runFacts,
        )
      } else if (stdinError) {
        failure = createAgentRunError(
          'INPUT_DELIVERY_FAILED',
          `向平台 ${platform} 传递实验输入失败: ${stdinError.message}`,
          runFacts,
        )
      } else {
        const structuredFailure = classifyAgentExitFailure({
          platform,
          exitCode: code,
          signal,
          diagnostic: structuredErrors.join('\n'),
          structured: true,
        })
        if (!triggerHit && structuredErrors.length && structuredFailure.code !== 'AGENT_EXIT_NONZERO') {
          failure = createAgentRunError(structuredFailure.code, structuredFailure.message, runFacts)
        }
      }
      if (!failure && code !== 0 && !(triggerTarget && triggerHit)) {
        const classified = classifyAgentExitFailure({
          platform,
          exitCode: code,
          signal,
          diagnostic: [...structuredErrors, stderr].filter(Boolean).join('\n'),
        })
        failure = createAgentRunError(classified.code, classified.message, runFacts)
      } else if (!failure && runtime && !modelActivityObserved) {
        failure = createAgentRunError(
          runtime.noOutputCode,
          `${platform} Agent 已结束，但未观察到任何模型输出或工具调用`,
          runFacts,
        )
      } else if (!failure && !triggerTarget && !traceId) {
        failure = createAgentRunError(
          runtime ? 'TRACE_ID_MISSING' : 'TRACE_ID_UNSUPPORTED',
          `平台 ${platform} 未返回 Trace ID，无法安全绑定本次执行`,
          runFacts,
        )
      }
      if (!failure && platform === 'opencode' && invocation.sessionId && (!eventReader?.sessionId || !eventReader.completed) && !triggerHit) {
        failure = createAgentRunError('AGENT_INCOMPLETE', 'OpenCode v2 未确认当前会话正常结束，不进入评测', runFacts)
      }
      if (!failure && triggerTarget && (!eventReader?.sessionId || !observedModel || (!triggerHit && !eventReader.completed))) {
        failure = createAgentRunError('TRIGGER_EVIDENCE_MISSING', '触发分析缺少会话、实际模型或正常结束证据，无法判定', runFacts)
      }
      if (failure) {
        reject(failure)
        return
      }
      if (triggerTarget) runFacts.triggerDecision = {
        triggered: triggerHit,
        targetSkillName: triggerTarget,
        competingSkill: [...triggeredSkills].find((skill) => skill !== triggerTarget) || null,
        actualModel: observedModel,
        sessionId: eventReader.sessionId,
        endReason: triggerHit ? 'skill_loaded' : 'completed',
      }
      // Agent 进程结束 ≠ Trace 已入库；这里只回报进程级结果。
      resolve(runFacts)
    }
    payload.signal?.addEventListener('abort', cancelAgent, { once: true })
    if (payload.signal?.aborted) cancelAgent()
    if (triggerRouting && !payload.signal?.aborted) {
      startupTimer = setTimeout(() => {
        if (settled || earlyFailure || triggerHit || payload.signal?.aborted) return
        timedOut = true
        terminateForEarlyFailure('AGENT_STARTUP_TIMEOUT',
          `OpenCode 启动准备超过 ${startupTimeoutSeconds} 秒，${eventReader?.ready ? '路由会话尚未就绪' : '尚未收到插件就绪信号'}；请检查启动日志与依赖加载`)
      }, startupTimeoutSeconds * 1000)
    } else startExecutionTimers()
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimers()
      activityEvidence?.cleanup()
      experimentChildren.delete(child)
      reject(err)
    })
    child.on('close', (code, signal) => {
      drainEventFile()
      void finishAgentRun(code, signal)
    })
  })
  } finally { eventChannel?.cleanup(); preparedRuntime.cleanup() }
}

function buildAgentProcessLaunch(platform, executable, invocation, cwd) {
  const direct = {
    executable,
    args: invocation.args,
    stdio: [invocation.stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    stdoutIndex: 1,
    stderrIndex: 2,
  }
  if (!runtimeAdapters[platform]?.useLoginShell || !['launchd', 'systemd'].includes(process.env.AGENT_INSIGHT_SUPERVISOR)) {
    return direct
  }
  const shell = process.env.SHELL || os.userInfo().shell || '/bin/sh'
  const shellName = path.basename(shell)
  if (!path.isAbsolute(shell) || !['zsh', 'bash', 'sh', 'dash', 'ksh'].includes(shellName)) {
    throw createAgentRunError('AGENT_RUNTIME_UNAVAILABLE', `${platform} 后台执行需要兼容 POSIX 的用户 shell（如 bash 或 zsh）`)
  }
  const bashLogin = shellName === 'bash' || (shellName === 'sh' && process.platform === 'darwin')
  const redirect = bashLogin ? 'exec 1>&20 2>&21 20>&- 21>&-' : 'exec 1>&3 2>&4 3>&- 4>&-'
  const args = ['-lic', `${redirect} || exit; cd -- "$1" && shift && exec "$@"`,
    `agent-insight-${platform}`, cwd, executable, ...invocation.args]
  // Bash login shells close fd 3–19; move the private pipes before loading profiles.
  if (bashLogin) args.unshift('--noprofile', '--norc', '-ic',
    'exec 20>&3 21>&4 3>&- 4>&- || exit; exec "$@"', `agent-insight-${platform}-bootstrap`, shell)
  return {
    executable: shell,
    args,
    stdio: [invocation.stdin === null ? 'ignore' : 'pipe', 'ignore', 'ignore', 'pipe', 'pipe'],
    stdoutIndex: 3,
    stderrIndex: 4,
  }
}

function buildExperimentCaseArgs(executable, input) {
  if (input.platform === 'opencode') {
    const cli = inspectOpencodeRuntime(executable)
    const args = ['run', '--format', 'json', '--agent', input.agent]
    if (cli.major === 2) args.push('--standalone')
    if (cli.supportsAuto) args.push('--auto')
    if (input.correlation?.caseRunId) args.push('--title', String(input.correlation.caseRunId))
    if (input.model) args.push('--model', input.model)
    return args
  }
  const args = ['run', '--agent', input.agent]
  if (input.model) args.push('--model', input.model)
  args.push(input.input)
  return args
}

function parseOpencodeSlashCommand(value) {
  const match = String(value || '').match(/^\/([A-Za-z0-9][A-Za-z0-9_.:/-]*)(?:[ \t\r\n]([\s\S]*))?$/)
  if (!match) return null
  return {
    command: match[1],
    arguments: match[2] || '',
  }
}

function buildExperimentCaseInvocation(executable, input) {
  const adapter = runtimeAdapters[input.platform]
  if (adapter) return adapter.buildInvocation(executable, input)
  return { args: buildExperimentCaseArgs(executable, input), stdin: null }
}

function buildOpencodeInvocation(executable, input) {
  const args = buildExperimentCaseArgs(executable, input)
  if (inspectOpencodeRuntime(executable).major === 2) {
    const sessionId = input.conversationSessionId || `ses_${randomBytes(13).toString('hex')}`
    args.push('--session', sessionId)
    return { args, stdin: input.input, sessionId }
  }
  const slashCommand = input.literalInput ? null : parseOpencodeSlashCommand(input.input)
  if (slashCommand) {
    args.push('--command', slashCommand.command)
    if (slashCommand.arguments) args.push(slashCommand.arguments)
    return { args, stdin: null }
  }
  return { args, stdin: input.input }
}

function buildXiaooInvocation(executable, input) {
  const cli = inspectXiaooCli(executable)
  if (!cli.supportsFormatJson || !cli.supportsAgent || !cli.supportsTitle) {
    throw createAgentRunError('AGENT_RUNTIME_UNAVAILABLE', 'xiaoo CLI 不支持实验所需的 --format json、--agent 或 --title')
  }
  const args = cli.requiresCliPrefix ? ['--cli', 'run'] : ['run']
  args.push('--format', 'json', '--agent', input.agent, '-p', input.input)
  if (input.correlation?.caseRunId) args.push('--title', String(input.correlation.caseRunId))
  if (input.model) {
    const separator = input.model.indexOf('/')
    if (!cli.supportsModel || (separator > 0 && !cli.supportsProvider)) {
      throw createAgentRunError('AGENT_RUNTIME_UNAVAILABLE', 'xiaoo CLI 不支持所选模型的 --provider/--model 参数')
    }
    if (separator > 0) {
      args.push('--provider', input.model.slice(0, separator), '--model', input.model.slice(separator + 1))
    } else {
      args.push('--model', input.model)
    }
  }
  return { args, stdin: null }
}

function buildPiInvocation(executable, input) {
  if (input.agent !== 'pi-agent') throw createAgentRunError('AGENT_RUNTIME_UNAVAILABLE', 'Pi 实验执行只支持根 Agent pi-agent')
  if (!inspectPiCli(executable).supported) throw createAgentRunError('AGENT_RUNTIME_UNAVAILABLE', 'Pi CLI 版本或参数不支持实验执行')
  // --session-id resumes existing sessions; every launch, including a redelivery, must be fresh.
  const sessionId = `agent-insight-${randomBytes(16).toString('hex')}`
  const args = ['--mode', 'json', '--session-id', sessionId, '--no-approve', '--print']
  if (input.correlation?.caseRunId) args.push('--name', String(input.correlation.caseRunId))
  if (input.model) args.push('--model', input.model)
  return { args, stdin: input.input, sessionId }
}

function traceIdFromJson(value, depth = 0) {
  if (!value || depth > 8) return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = traceIdFromJson(item, depth + 1)
      if (found) return found
    }
    return null
  }
  if (typeof value !== 'object') return null
  for (const key of ['sessionID', 'sessionId', 'session_id']) {
    const candidate = value[key]
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  if (value.session && typeof value.session === 'object') {
    const candidate = value.session.id || value.session.sessionID || value.session.sessionId
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  for (const nested of Object.values(value)) {
    const found = traceIdFromJson(nested, depth + 1)
    if (found) return found
  }
  return null
}

function extractTraceIdFromJsonLine(line) {
  const text = String(line || '').trim()
  if (!text) return null
  try {
    return traceIdFromJson(JSON.parse(text))
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- reporting

let capabilitiesRevision = 0
// 进程启动时间做前缀：revision 只用于幂等去重，重启后必须换一批，
// 否则服务端会把首次上报当成重放而丢弃（表现为 platforms 一直是空）。
const REVISION_EPOCH = Date.now().toString(36)

async function reportCapabilities(cfg, capabilities = buildCapabilities(cfg)) {
  capabilitiesRevision += 1
  await api(cfg, 'PUT', '/api/reliability/client/v1/capabilities', {
    revision: `cap_${REVISION_EPOCH}_${capabilitiesRevision}`,
    hostname: os.hostname(),
    reportedIp: pickReportedIp(),
    os: process.platform,
    arch: process.arch,
    platforms: capabilities.platforms,
    actions: capabilities.actions,
    components: capabilities.components,
    executionProfiles: capabilities.executionProfiles,
    executionBindings: capabilities.executionBindings,
    faultInjection: capabilities.faultInjection,
  })
  log(
    `capabilities reported: platforms=${capabilities.platforms.map((p) => p.id).join(',') || 'none'}` +
      ` agents=${capabilities.platforms.map((p) => `${p.id}:${p.agents?.length || 0}`).join(',') || 'none'}` +
      ` models=${capabilities.platforms.map((p) => `${p.id}:${p.models?.length || 0}`).join(',') || 'none'}` +
      ` fi=${capabilities.faultInjection.ready}`,
  )
  return capabilities
}

let lastCapabilityFingerprint = null
let capabilityRefreshInFlight = null

async function reportEnvironmentCapabilities(cfg, result) {
  const capabilities = result.capabilities && { ...result.capabilities,
    platforms: (result.capabilities.platforms || []).map(platform => {
      if (!platform.runExperimentCase) return platform
      const run = { ...platform.runExperimentCase }
      const supportsConversation = platform.id === 'opencode' && /^v?2(?:\.|$)/.test(String(platform.version || ''))
        && run.ready === true && run.returnsTraceId === true && run.multiTurn === true
        && run.sessionContinuation === true && run.conversationVersion === 1
      for (const key of ['multiTurn', 'sessionContinuation', 'conversationVersion']) delete run[key]
      if (supportsConversation) Object.assign(run, { multiTurn: true, sessionContinuation: true, conversationVersion: 1 })
      return { ...platform, runExperimentCase: run }
    }),
  }
  if (capabilities) {
    capabilitiesRevision += 1
    await api(cfg, 'PUT', '/api/reliability/client/v1/capabilities', {
      revision: `cap_${REVISION_EPOCH}_${capabilitiesRevision}`, partial: true, ...capabilities,
    })
    const ready = benchmarkAgentPlatformsFromCapabilities(capabilities)
    benchmarkExecutor?.setAgentPlatforms([...new Set([...benchmarkExecutor.agentPlatforms, ...ready])])
  }
  if (result.fiInventory) {
    const platforms = { ...cachedProbe?.platforms }
    const mergeRows = (left, right) => [...new Map([...(Array.isArray(left) ? left : []), ...(Array.isArray(right) ? right : [])].map(item => [typeof item === 'string' ? item : item?.id || item?.name, item])).values()]
    for (const [key, platform] of Object.entries(result.fiInventory.platforms)) {
      const previous = platforms[key]
      platforms[key] = { ...previous, ...platform, agents: mergeRows(previous?.agents, platform.agents), models: mergeRows(previous?.models, platform.models) }
    }
    cacheSuccessfulProbe({ ready: true, platforms })
    await api(cfg, 'POST', '/api/fault-injection/worker/heartbeat', {
      workerId: cfg.clientId, hostname: os.hostname(), version: AGENT_VERSION,
      partial: true, inventory: result.fiInventory, busySlots: fiBusy,
    })
  }
}

function syncBenchmarkExecutorCapabilities(executor, capabilities) {
  const platforms = benchmarkAgentPlatformsFromCapabilities(capabilities)
  executor?.setAgentPlatforms(platforms)
  return platforms
}

async function refreshCapabilityReports(cfg, { force = false } = {}) {
  const fingerprint = capabilityDiscoveryFingerprint(cfg)
  if (!force && fingerprint === lastCapabilityFingerprint) return false
  if (capabilityRefreshInFlight) return capabilityRefreshInFlight
  capabilityRefreshInFlight = (async () => {
    const [fi] = await Promise.all([probeFaultInjectionIsolated(cfg), refreshPiModelCatalog(),
      require('./jiuwen-enterprise-ws.cjs').enterpriseWs.refresh().catch(error => logErr('enterprise discovery failed', error.message))])
    cacheSuccessfulProbe(fi)
    const capabilities = buildCapabilities(cfg)
    syncBenchmarkExecutorCapabilities(benchmarkExecutor, capabilities)
    await reportCapabilities(cfg, capabilities)
    await sendFiHeartbeat(cfg)
    lastCapabilityFingerprint = fingerprint
    return true
  })()
  try {
    return await capabilityRefreshInFlight
  } finally {
    capabilityRefreshInFlight = null
  }
}

const processStartedAt = new Date().toISOString()

/** WSS 是否已接管；长轮询据此让路，避免两条通道重复取同一条指令。 */
let wssConnected = false
let warnedNoWss = false

async function sendHeartbeat(cfg) {
  await api(cfg, 'POST', '/api/reliability/client/v1/heartbeat', {
    agentVersion: AGENT_VERSION,
    status: 'healthy',
    service: {
      processStartedAt,
      supervisor: process.env.AGENT_INSIGHT_SUPERVISOR || null,
      watchdog: 'healthy',
      restartCount: Number(process.env.AGENT_INSIGHT_RESTART_COUNT || 0),
    },
    sentAt: new Date().toISOString(),
  })
  notifyWatchdog()
}

/**
 * 同一台机器再上报一份 FI Worker 心跳（workerId = clientId）。
 *
 * 实验页与注入页只读 FaultInjectionWorker，不写这张表客户端就等于不存在。
 * 与 FI 能力是否就绪无关——不就绪也要上报，页面据 ready/note 区分
 * 「没装」与「装了但缺 python3」。失败不抛：FI 可见性是附加能力，
 * 不能拖垮控制面心跳。
 */
async function sendFiHeartbeat(cfg) {
  try {
    await api(cfg, 'POST', '/api/fault-injection/worker/heartbeat', {
      workerId: cfg.clientId,
      hostname: os.hostname(),
      version: AGENT_VERSION,
      inventory: { ...buildFiInventory(cfg), activeRunIds: Array.from(activeFiRuns) },
      busySlots: fiBusy,
    })
  } catch (err) {
    logErr('fi heartbeat failed', err.message)
  }
}

/**
 * systemd Type=notify / WatchdogSec。
 * Node 核心 dgram 不支持 unix_dgram（仅 udp4/udp6），故走 systemd-notify CLI；
 * 必须带 --pid=本进程，否则 systemd 会把通知记到短命子进程上而忽略。
 */
function sdNotify(payload) {
  if (!process.env.NOTIFY_SOCKET || !payload) return false
  try {
    const args = [`--pid=${process.pid}`, String(payload)]
    const r = spawnSync('systemd-notify', args, {
      stdio: 'ignore',
      env: process.env,
      timeout: 2_000,
    })
    return r.status === 0
  } catch {
    /* notify 失败不应拖垮主循环（前台/launchd 无 NOTIFY_SOCKET） */
    return false
  }
}

function notifyReady() {
  return sdNotify('READY=1')
}

function notifyWatchdog() {
  return sdNotify('WATCHDOG=1')
}

// ---------------------------------------------------------------- spool

function readSpool() {
  try {
    return JSON.parse(fs.readFileSync(SPOOL_PATH, 'utf8'))
  } catch {
    return []
  }
}

function writeSpool(entries) {
  fs.mkdirSync(CLIENT_HOME, { recursive: true })
  const tmp = `${SPOOL_PATH}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2))
  fs.renameSync(tmp, SPOOL_PATH)
}

/** 回执发送失败时落盘，网络恢复后重试。指令本身不补发，只补发回执。 */
function spoolReceipt(entry) {
  const entries = readSpool()
  entries.push({ ...entry, spooledAt: new Date().toISOString() })
  writeSpool(entries.slice(-500))
}

async function flushSpool(cfg) {
  const entries = readSpool()
  if (!entries.length) return
  const remaining = []
  for (const entry of entries) {
    try {
      await api(
        cfg,
        'POST',
        `/api/reliability/client/v1/commands/${encodeURIComponent(entry.commandId)}/status`,
        entry.body,
      )
    } catch (err) {
      // Rejected or expired receipts cannot become valid by replaying them.
      if (![404, 409, 410].includes(err.status)) remaining.push(entry)
    }
  }
  writeSpool(remaining)
}

// ---------------------------------------------------------------- main loop

let environmentRecoveryInFlight = null
function recoverEnvironmentTasks(cfg) {
  if (environmentRecoveryInFlight) return environmentRecoveryInFlight
  const runtime = require(path.join(path.dirname(executionRuntimePath()), 'environment/task-runner.cjs'))
  environmentRecoveryInFlight = runtime.recoverPreparations(CLIENT_HOME, async (commandId, result) => {
    if (result.state === 'ready') {
      Object.assign(cfg, loadConfig())
      await reportEnvironmentCapabilities(cfg, result)
    }
    try { await sendCommandStatus(cfg, commandId, result.state === 'failed' ? 'FAILED' : 'SUCCEEDED', { result }, { spool: false }) }
    catch (cause) { if (![404, 410].includes(cause.status)) throw cause }
  }, { isActive: commandId => executingCommands.has(commandId), recheck: saved => {
    Object.assign(cfg, loadConfig())
    return runtime.executePreparation({ commandId: saved.taskId, createdAt: new Date().toISOString(), expiresAt: new Date(Math.min(Date.parse(saved.expiresAt), Date.now() + 120000)).toISOString(),
      payload: { context: saved.context, contextDigest: saved.contextDigest } }, {
      cfg, baseDir: CLIENT_HOME, report: async () => {},
      worker: (context, config, signal, report, lease) => runtime.runWorker(context, config, signal, report, { ...lease, checkOnly: true }),
    })
  } }).finally(() => { environmentRecoveryInFlight = null })
  return environmentRecoveryInFlight
}

async function main() {
  const cfg = loadConfig()
  if (!cfg.insightBaseUrl || !cfg.clientId || !cfg.deviceCredential) {
    logErr('缺少 insightBaseUrl / clientId / deviceCredential，请先执行安装脚本完成注册')
    process.exit(1)
  }
  fs.mkdirSync(CLIENT_HOME, { recursive: true })
  await ordinaryExperimentStore.recover()
  const staleProbeJobs = cleanupStaleFiProbeJobs()
  const staleOpencodeServers = cleanupStaleInventoryOpencodeServers()
  const staleProbeSandboxes = cleanupStaleInventorySandboxes()
  if (staleProbeJobs || staleOpencodeServers || staleProbeSandboxes) {
    log(
      `cleaned stale inventory resources: launchd=${staleProbeJobs}` +
      ` opencode=${staleOpencodeServers} sandboxes=${staleProbeSandboxes}`,
    )
  }
  log(`clientId=${cfg.clientId} host=${cfg.insightBaseUrl}`)
  log(`fi probe cwd=${resolveFiCwd(cfg) || 'unavailable'}`)

  // Type=notify：必须在 capabilities / 网络探测之前 READY，否则 TimeoutStartSec≈90s 杀进程。
  notifyReady()
  setInterval(notifyWatchdog, WATCHDOG_MS)
  notifyWatchdog()

  recoverEnvironmentTasks(cfg).catch(error => logErr('environment task recovery failed', error.message))

  const runtimeCandidates = [
    path.join(__dirname, 'executor', 'index.cjs'),
    path.join(__dirname, '..', 'services', 'executor', 'src', 'index.cjs'),
  ]
  const runtimePath = runtimeCandidates.find((candidate) => fs.existsSync(candidate))
  if (!runtimePath) throw new Error('Benchmark executor runtime 不存在')
  const { createBenchmarkExecutor } = require(runtimePath)
  const executorCapabilities = buildCapabilities(cfg, {
    probe: { ready: false, note: 'initial inventory pending', platforms: {} },
  })
  benchmarkExecutor = createBenchmarkExecutor({
    clientId: cfg.clientId,
    deviceCredential: cfg.deviceCredential,
    insightBaseUrl: cfg.insightBaseUrl,
    baseDir: CLIENT_HOME,
    agentInsightHome: getAgentInsightHome(),
    mctsConfig: { mctsRepoDir: cfg.mctsRepoDir },
    publicBundleDir: cfg.publicBundleDir,
    log: (...args) => log(...args),
    tryAcquireSlot: tryAcquireExecutionSlot,
    releaseSlot: releaseExecutionSlot,
    agentPlatforms: benchmarkAgentPlatformsFromCapabilities(executorCapabilities),
    runAgent: (payload) => ['pi-mcts', 'xiao-mcts'].includes(payload.platform)
      ? mctsRuntime().runMctsBenchmarkCase(cfg, payload)
      : runExperimentCase(cfg, payload, payload.onTraceId),
    logError: (...args) => logErr(...args),
  })
  await benchmarkExecutor.recover()
  log('benchmark executor ready on client control channel')

  const heartbeatAll = () => {
    sendHeartbeat(cfg).catch((err) => logErr('heartbeat failed', err.message))
    // FI 心跳节拍必须快于服务端的 online 判定窗口（workerOnlineMs ≤ 60s）。
    sendFiHeartbeat(cfg)
  }
  setInterval(heartbeatAll, HEARTBEAT_MS)
  // 启动阶段只先发控制面心跳。首次权威能力探测会同时发送 FI inventory，
  // 避免 launchd 下连续启动两个 OpenCode catalog 进程时缓存不完整结果。
  sendHeartbeat(cfg).catch((err) => logErr('heartbeat failed', err.message))

  setInterval(() => {
    flushSpool(cfg).catch(() => {})
    recoverEnvironmentTasks(cfg).catch(error => logErr('environment task recovery failed', error.message))
  }, 15_000)

  // 能力探测可能 spawn opencode / FI inventory，耗时长；不得阻塞 systemd 就绪与喂狗。
  const initialCapabilityRefresh = refreshCapabilityReports(cfg, { force: true })
    .catch((err) => logErr('capabilities failed', err.message))
  const refreshCapabilities = () => {
    // 插件可以在配置文件不再变化后动态注册 Agent；定时轮询必须重新读取
    // OpenCode resolved catalog，不能只依赖配置文件指纹。
    refreshCapabilityReports(cfg, { force: true })
      .catch((err) => logErr('capability refresh failed', err.message))
  }
  setTimeout(() => {
    refreshCapabilities()
    setInterval(refreshCapabilities, CAPABILITY_DISCOVERY_SCAN_MS)
  }, CAPABILITY_DISCOVERY_SCAN_MS / 2)

  initialCapabilityRefresh.then(() => fiLoop(cfg))
  controlLoop(cfg)
  pollLoop(cfg)
  if (process.send) process.send({ type: 'agent-insight-client-ready' })
}

async function sendCommandStatus(cfg, commandId, status, extra = {}, { spool = true, timeoutMs = 10_000 } = {}) {
  const body = {
    type: 'COMMAND_STATUS',
    commandId,
    status,
    occurredAt: new Date().toISOString(),
    ...extra,
  }
  try {
    const response = await api(cfg, 'POST', `/api/reliability/client/v1/commands/${encodeURIComponent(commandId)}/status`, body, {}, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (status === 'RECEIVED' && response?.ok !== true) throw new Error('command receipt acceptance was not confirmed')
  } catch (err) {
    if (spool && ![404, 409, 410].includes(err.status)) spoolReceipt({ commandId, body })
    throw err
  }
}

/** 已处理过的 commandId —— 同一指令不得重复执行。 */
const handledCommands = new Set()
const executingCommands = new Set()

async function handleCommand(cfg, frame, sendVia) {
  if (!frame?.commandId) return
  if (handledCommands.has(frame.commandId)) return
  handledCommands.add(frame.commandId)
  executingCommands.add(frame.commandId)
  if (handledCommands.size > 1000) {
    for (const id of [...handledCommands].filter((id) => !executingCommands.has(id)).slice(0, 500)) handledCommands.delete(id)
  }

  const remainingMs = Date.parse(frame.expiresAt) - Date.now()
  const receiptTimeoutMs = Number.isFinite(remainingMs) ? Math.min(30_000, Math.max(1, remainingMs)) : 10_000
  const sendStatus = async (status, extra) => {
    try {
      if (status === 'RECEIVED') await sendCommandStatus(cfg, frame.commandId, status, extra, { spool: false, timeoutMs: receiptTimeoutMs })
      else if (frame.action === 'PREPARE_EXECUTION_ENVIRONMENT' && ['SUCCEEDED', 'FAILED'].includes(status)) await sendCommandStatus(cfg, frame.commandId, status, extra, { spool: false })
      else await sendVia(frame.commandId, status, extra)
      return true
    } catch (err) {
      logErr(`status ${status} failed for ${frame.commandId}:`, err.message)
      return false
    }
  }

  // 先 ACK：服务端据此把指令从 SENT 推进到 RECEIVED。
  try {
    // WSS writes cannot confirm receipt acceptance; obtain it before starting work.
    if (!await sendStatus('RECEIVED', {})) {
      handledCommands.delete(frame.commandId)
      return
    }
    await executeAction(cfg, frame, sendStatus)
  } finally { executingCommands.delete(frame.commandId) }
}

async function controlLoop(cfg) {
  let backoff = RECONNECT_BASE_MS
  for (;;) {
    let conn = null
    try {
      const wsUrl = controlUrls(cfg).websocketUrl
      conn = await connectWebSocket(wsUrl, {
        headers: {
          authorization: `Bearer ${cfg.deviceCredential}`,
          'x-agent-insight-client-id': cfg.clientId,
        },
      })
      log('control channel connected (wss)')
      backoff = RECONNECT_BASE_MS
      wssConnected = true
      warnedNoWss = false

      const sendVia = async (commandId, status, extra) => {
        const frame = {
          type: 'COMMAND_STATUS',
          commandId,
          status,
          occurredAt: new Date().toISOString(),
          ...extra,
        }
        if (!conn.send(JSON.stringify(frame))) {
          await sendCommandStatus(cfg, commandId, status, extra)
        }
      }

      await new Promise((resolve) => {
        // 服务端每 30s 发一次 ping；只要连接活着就会有帧到达。
        // 服务端进程被杀时可能不发 FIN（半开连接），OS 不会通知我们，
        // 光等 close 会永远挂住 —— 所以这里自己判活。
        let lastSeen = Date.now()
        const watchdog = setInterval(() => {
          if (Date.now() - lastSeen > LIVENESS_TIMEOUT_MS) {
            logErr('control channel silent; assuming dead and reconnecting')
            clearInterval(watchdog)
            try {
              conn.close(1001)
            } catch {
              /* ignore */
            }
            resolve()
          }
        }, LIVENESS_CHECK_MS)

        conn.on('message', (raw) => {
          lastSeen = Date.now()
          let frame
          try {
            frame = JSON.parse(raw)
          } catch {
            return
          }
          if (frame?.type !== 'COMMAND') return
          handleCommand(cfg, frame, sendVia).catch((err) => logErr('command failed', err.message))
        })
        conn.on('ping', () => {
          lastSeen = Date.now()
        })
        conn.on('close', () => {
          clearInterval(watchdog)
          resolve()
        })
      })
      log('control channel closed; reconnecting')
      wssConnected = false
    } catch (err) {
      wssConnected = false
      // 只记一次，避免无 WSS 的部署把日志刷满。
      if (!warnedNoWss) {
        logErr(`control channel unavailable (${err.message}); falling back to long-poll`)
        warnedNoWss = true
      }
    }
    // 退避只作用于 WSS 重连（避免猛敲服务端）。长轮询在另一个循环里独立跑，
    // 不受这里影响 —— 否则 backoff 涨到上限后轮询空窗会超过指令 TTL，
    // 指令还没被取走就过期了（COMMAND_EXPIRED）。
    await new Promise((r) => setTimeout(r, backoff))
    backoff = Math.min(RECONNECT_MAX_MS, backoff * 2)
  }
}

/**
 * 长轮询兜底（IF-N07）。
 *
 * 必须独立于 WSS 重连退避：它是 WSS 不可用时的**唯一**取指令通道，
 * 一旦间隔超过服务端的指令 TTL（默认 30s），指令就会在空窗期过期。
 * 因此这里的节奏只由 TTL 决定，与重连快慢无关。
 */
async function pollLoop(cfg) {
  let lastFailure = ''
  for (;;) {
    if (wssConnected) {
      // WSS 已接管，不必重复取指令，短睡后再看。
      await new Promise((r) => setTimeout(r, 1_000))
      continue
    }
    try {
      await pollOnce(cfg)
      lastFailure = ''
    } catch (error) {
      const code = String(error?.code || error?.cause?.code || error?.name || 'UNKNOWN').replace(/[^A-Za-z0-9_]/g, '').slice(0, 80)
      if (code !== lastFailure) logErr(`command polling failed (${code}); retrying`)
      lastFailure = code
      // 服务端不可达时别空转打满 CPU，稍等再试。
      await new Promise((r) => setTimeout(r, POLL_RETRY_MS))
    }
  }
}

function pollWaitSeconds(env = process.env) {
  const value = Number(env.AGENT_INSIGHT_RAS_POLL_WAIT_SEC)
  return Number.isInteger(value) && value >= 1 && value <= 30 ? value : 5
}

async function pollOnce(cfg) {
  const waitSeconds = pollWaitSeconds()
  const frame = await api(cfg, 'GET', `/api/reliability/client/v1/commands/next?waitSeconds=${waitSeconds}`, undefined, {}, {
    signal: AbortSignal.timeout((waitSeconds + 10) * 1000),
  })
  if (!frame) return
  const handling = handleCommand(cfg, frame, (commandId, status, extra) =>
    sendCommandStatus(cfg, commandId, status, extra),
  )
  if (frame.action === 'RUN_EXPERIMENT_CASE') {
    void handling.catch((error) => logErr('command failed', error.message))
  } else await handling
}

/**
 * Hold one FI slot through collection and upload; duplicate claims never spawn
 * another collector or write concurrently into the same artifacts directory.
 */
async function executeClaimedFiRun(cfg, run, options = {}) {
  if (activeFiRuns.has(run.runId)) return false
  activeFiRuns.add(run.runId)
  fiBusy += 1
  const collect = options.collect || runCollector
  const postResult = options.postResult || ((payload) => api(
    cfg, 'POST',
    '/api/fault-injection/runs/' + encodeURIComponent(run.runId) + '/collect-result',
    { ...payload, workerId: cfg.clientId, ...(run.claimToken ? { claimToken: run.claimToken } : {}) },
  ))
  try {
    const payload = await collect(cfg, run)
    await postResult(payload)
    log('fi run completed: ' + run.runId)
  } catch (err) {
    logErr('fi run failed ' + run.runId + ':', err.message)
    await postResult({ error: err.message, interactions: [] }).catch((uploadErr) => {
      logErr('fi result upload failed ' + run.runId + ':', uploadErr.message)
    })
  } finally {
    activeFiRuns.delete(run.runId)
    fiBusy = Math.max(0, fiBusy - 1)
  }
  return true
}

/**
 * FI run 领取循环：可靠性 Case 持槽时不领，避免故障注入互相污染。
 *
 * FI 组件不可用时只跳过 claim，**不影响心跳** —— 心跳由 main 的
 * heartbeatAll 负责，机器照样出现在 Worker 列表里并标记 not ready。
 */
async function fiLoop(cfg) {
  const caps = buildCapabilities(cfg)
  if (!caps.faultInjection.ready) {
    log(`fault injection not ready (${caps.faultInjection.note || 'unknown'}); 仍上报心跳，仅不领取注入任务`)
    return
  }
  for (;;) {
    try {
      if (!reliabilitySlotHeld && !parallelExecutionSlots.size && fiBusy < cfg.maxParallelFi) {
        const claim = await api(cfg, 'POST', '/api/fault-injection/worker/claim', {
          workerId: cfg.clientId,
          limit: Math.max(0, cfg.maxParallelFi - fiBusy),
        })
        for (const cmd of claim?.commands || []) {
          if (cmd.type === 'stop' && cmd.runId) killRun(cmd.runId)
        }
        for (const run of claim?.runs || []) {
          void executeClaimedFiRun(cfg, run).catch((error) => {
            logErr('fi run handler failed ' + run.runId + ':', error.message)
          })
        }
      }
    } catch (err) {
      logErr('fi claim error', err.message)
    }
    await new Promise((r) => setTimeout(r, 2000))
  }
}

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  require(path.join(path.dirname(require.resolve(executionRuntimePath())), 'environment/task-runner.cjs')).stopPreparations()
  for (const child of piModelProbeChildren) signalProcessTree(child, 'SIGKILL')
  for (const controller of experimentControllers.values()) controller.abort()
  const settled = [...experimentSettled.values()]
  if (settled.length) await Promise.race([Promise.allSettled(settled), new Promise((resolve) => setTimeout(resolve, 6000))])
  for (const child of experimentChildren) signalProcessTree(child, 'SIGKILL')
  for (const runId of activeChildren.keys()) killRun(runId)
  benchmarkExecutor?.close().catch(() => {})
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())

module.exports = {
  pollOnce,
  pollWaitSeconds,
  clearEnvironmentProbeCache,
  loadConfig,
  executeAction,
  handleCommand,
  buildAgentProcessLaunch,
  controlUrls,
  rasRuntimeConfigPath,
  writeRasRuntimeConfig,
  resolveFiCwd,
  withInventoryProbeSandbox,
  cleanupStaleFiProbeJobs,
  cleanupStaleInventorySandboxes,
  cleanupStaleInventoryOpencodeServers,
  buildFiInventory,
  buildCapabilities,
  reportCapabilities,
  mergePiRuntimeCapability,
  benchmarkAgentPlatformsFromCapabilities,
  syncBenchmarkExecutorCapabilities,
  buildExperimentCaseInvocation,
  runExperimentCase,
  normalizeExecutionConversation,
  flushOpencodeTrace,
  tryAcquireExecutionSlot,
  releaseExecutionSlot,
  parseOpencodeSlashCommand,
  capabilityDiscoveryFingerprint,
  refreshCapabilityReports,
  reportEnvironmentCapabilities,
  recoverEnvironmentTasks,
  normalizeModelIds,
  extractTraceIdFromJsonLine,
  extractStructuredAgentError,
  inspectOpencodeRunEvent,
  inspectXiaooRunEvent,
  createPiEventInspector,
  probeExperimentRuntime,
  refreshJiuwenRuntime: () => require('./jiuwen-enterprise-ws.cjs').enterpriseWs.refresh(),
  refreshPiModelCatalog,
  PI_MODEL_PROBE_TIMEOUT_MS,
  sanitizeAgentDiagnostic,
  classifyAgentExitFailure,
  buildCollectorArgs,
  readCollectResult,
  executeClaimedFiRun,
  configTargetPath,
  atomicWriteJson,
  probeFaultInjection,
  sdNotify,
  notifyReady,
  notifyWatchdog,
  WHITELIST,
  CONFIG_FORBIDDEN,
  RUN_FORBIDDEN,
  WATCHDOG_MS,
  CAPABILITY_DISCOVERY_SCAN_MS,
}

if (require.main === module && process.argv.includes(FI_PROBE_CHILD_ARG)) {
  try {
    const cfg = JSON.parse(fs.readFileSync(0, 'utf8') || '{}')
    process.stdout.write(JSON.stringify(probeFaultInjection(cfg)))
  } catch (err) {
    process.stderr.write(String(err?.stack || err))
    process.exitCode = 1
  }
} else if (require.main === module) {
  main().catch((err) => {
    logErr('fatal', err)
    process.exit(1)
  })
}
