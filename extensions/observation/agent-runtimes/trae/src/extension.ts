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

import * as vscode from 'vscode'
function getAgentInsightHome() {
  if (process.env.AGENT_INSIGHT_DATA_DIR) throw new Error('AGENT_INSIGHT_DATA_DIR is no longer supported; use AGENT_INSIGHT_HOME.')
  return resolveTraeHome(os.homedir(), hooksDirectory(), process.env.AGENT_INSIGHT_HOME)
}
import { UploadEngine } from './uploader/upload-engine'
import { SpoolReader } from './uploader/spool'
import { connectionFile, loadTraeConnection, resolveTraeHome, scopedSpool } from './connection'
import * as path from 'path'
import * as fs from 'fs'
import * as os from 'os'

function hooksDirectory() {
  return process.env.AGENT_INSIGHT_TRAE_CONFIG_DIR ||
    path.join(os.homedir(), vscode.env.appName === 'Trae' ? '.trae' : '.trae-cn')
}

let statusBarItem: vscode.StatusBarItem | undefined
let uploadEngine: UploadEngine | undefined
let uploadTimer: NodeJS.Timeout | undefined
let outputChannel: vscode.OutputChannel | undefined
let envWatcher: fs.FSWatcher | undefined
let spoolWatcher: fs.FSWatcher | undefined
let uploadDirectory: string | undefined
let sessionEndDebounce: NodeJS.Timeout | undefined
let heartbeatTimer: NodeJS.Timeout | undefined
let lastSpoolActivity = 0
let lastHeartbeatAt = 0
export interface TraeConfig {
  enabled: boolean
  host: string
  apiKey: string
  endpoint?: string
  uploadIntervalMs: number
  requestTimeoutMs: number
  maxRetries: number
  retryBaseDelayMs: number
  llmEnabled: boolean
  llmPollIntervalMs: number
  logLevel: string
  spoolDir: string
  heartbeatEnabled: boolean
  heartbeatIntervalMs: number
  modelName: string
}

function getConfig(): TraeConfig {
  const cfg = vscode.workspace.getConfiguration('agentInsight.trae')
  const root = getAgentInsightHome()
  const stored = loadTraeConnection(root)
  let host = ''
  let apiKey = ''
  if (stored === undefined) {
    const configuredHost = cfg.get<string>('host', '')
    const configuredKey = cfg.get<string>('apiKey', '')
    if (configuredHost && configuredKey) {
      host = configuredHost
      apiKey = configuredKey
    } else {
      const legacyHost = readEnvValue('AGENT_INSIGHT_HOST')
      const legacyKey = readEnvValue('AGENT_INSIGHT_API_KEY')
      if (legacyHost && legacyKey) {
        host = legacyHost
        apiKey = legacyKey
      }
    }
  }
  return {
    enabled: cfg.get<boolean>('enabled', true),
    host: stored ? new URL(stored.endpoint).origin : host,
    apiKey: stored?.apiKey ?? apiKey,
    endpoint: stored?.endpoint,
    uploadIntervalMs: cfg.get<number>('uploadIntervalMs', 30000),
    requestTimeoutMs: cfg.get<number>('requestTimeoutMs', 15000),
    maxRetries: cfg.get<number>('maxRetries', 3),
    retryBaseDelayMs: cfg.get<number>('retryBaseDelayMs', 10000),
    llmEnabled: cfg.get<boolean>('llmEnabled', true),
    llmPollIntervalMs: cfg.get<number>('llmPollIntervalMs', 30000),
    logLevel: cfg.get<string>('logLevel', 'info'),
    spoolDir: stored ? scopedSpool(root, stored) : (cfg.get<string>('spoolDir', '') || '').replace(/^~/, os.homedir()),
    heartbeatEnabled: cfg.get<boolean>('heartbeatEnabled', true),
    heartbeatIntervalMs: cfg.get<number>('heartbeatIntervalMs', 30000),
    modelName: cfg.get<string>('modelName', ''),
  }
}
function getEnvFilePath(): string {
  return path.join(getAgentInsightHome(), '.env')
}

function readEnvValue(key: string): string | null {
  try {
    const envFile = getEnvFilePath()
    if (!fs.existsSync(envFile)) return null
    const envText = fs.readFileSync(envFile, 'utf8')
    const m = envText.match(new RegExp(`^${key}=(.+)$`, 'm'))
    return m ? m[1].trim() : null
  } catch {
    return null
  }
}

function startEnvWatcher() {
  try {
    const envFile = getEnvFilePath()
    const envDir = path.dirname(envFile)

    if (!fs.existsSync(envDir)) {
      fs.mkdirSync(envDir, { recursive: true })
    }

    envWatcher = fs.watch(envDir, (eventType: string, filename: string | null) => {
      if (filename === '.env' || filename === connectionFile) {
        updateStatusBar()
        restartUploadTimer()
      }
    })
    log('env watcher started')
  } catch (err) {
    log(`failed to start env watcher: ${err instanceof Error ? err.message : String(err)}`, 'warn')
  }
}

function stopEnvWatcher() {
  if (envWatcher) {
    try {
      envWatcher.close()
      log('env watcher stopped')
    } catch {}
    envWatcher = undefined
  }
}

function startSpoolWatcher() {
  try {
    const cfg = getConfig()
    const spoolDir = cfg.spoolDir || path.join(getAgentInsightHome(), 'otel_data', 'trae')

    if (!fs.existsSync(spoolDir)) {
      fs.mkdirSync(spoolDir, { recursive: true })
    }

    spoolWatcher = fs.watch(spoolDir, { recursive: true }, (eventType: string, filename: string | null) => {
      if (!filename || !filename.endsWith('.jsonl')) return
      // Record activity for heartbeat
      lastSpoolActivity = Date.now()

      // Debounce to avoid triggering too frequently
      if (sessionEndDebounce) clearTimeout(sessionEndDebounce)
      sessionEndDebounce = setTimeout(() => {
        const cfg = getConfig()
        if (cfg.enabled && cfg.host && cfg.apiKey) {
          log('spool file changed, triggering upload...', 'debug')
          flushSpool()
          // Start heartbeat for active sessions
          if (cfg.heartbeatEnabled) {
            startHeartbeat()
          }
        }
      }, 3000) // 3 second debounce
    })
    log('spool watcher started')
  } catch (err) {
    log(`failed to start spool watcher: ${err instanceof Error ? err.message : String(err)}`, 'warn')
  }
}

function stopSpoolWatcher() {
  if (spoolWatcher) {
    try {
      spoolWatcher.close()
      log('spool watcher stopped')
    } catch {}
    spoolWatcher = undefined
  }
}

// AC29: 清理 spool 目录和配置文件
function cleanupOnUninstall() {
  try {
    const cfg = getConfig()
    const spoolDir = cfg.spoolDir || path.join(getAgentInsightHome(), 'otel_data', 'trae')

    // AC22: 先尝试上传所有未上传的数据
    flushSpool().catch(() => {})

    // 清理 spool 目录（保留最近24小时的文件）
    if (fs.existsSync(spoolDir)) {
      const now = Date.now()
      const keepAfter = now - 24 * 60 * 60 * 1000 // 24小时
      const files = fs.readdirSync(spoolDir, { recursive: true, encoding: 'utf8' }) as string[]
      files.forEach(filePath => {
        const fullPath = path.join(spoolDir, filePath)
        if (fs.statSync(fullPath).isFile()) {
          const mtime = fs.statSync(fullPath).mtime.getTime()
          if (mtime < keepAfter) {
            fs.unlinkSync(fullPath)
          }
        }
      })
      log('spool directory cleaned up')
    }

    // 清理 hooks 目录
    const hooksDir = path.join(getAgentInsightHome(), 'trae-hooks')
    if (fs.existsSync(hooksDir)) {
      try {
        fs.rmSync(hooksDir, { recursive: true, force: true })
        log('hooks directory cleaned up')
      } catch {}
    }

    // 清理 checkpoint 文件
    const checkpointFile = path.join(getAgentInsightHome(), 'trae_uploader_checkpoint.json')
    if (fs.existsSync(checkpointFile)) {
      fs.unlinkSync(checkpointFile)
      log('checkpoint file cleaned up')
    }

    // AC30: 不清理 .env 文件（可能被其他采集器使用）
  } catch (err) {
    log(`cleanup error: ${err instanceof Error ? err.message : String(err)}`, 'warn')
  }
}

// AC27: 内存泄漏检测 - 定期检查 EventEmitter 监听器数量
function startMemoryMonitor() {
  if (process.env.NODE_ENV !== 'development') return

  setInterval(() => {
    const eventListeners = (process as any).eventNames?.().length || 0
    const heapUsed = process.memoryUsage().heapUsed / 1024 / 1024
    log(`memory: ${heapUsed.toFixed(2)}MB, eventListeners: ${eventListeners}`, 'debug')

    // AC27: 检测异常内存增长
    if (heapUsed > 200) {
      log(`memory warning: ${heapUsed.toFixed(2)}MB exceeded threshold`, 'warn')
    }
  }, 60000)
}

function startHeartbeat() {
  const cfg = getConfig()
  if (!cfg.heartbeatEnabled) return
  const interval = cfg.heartbeatIntervalMs
  if (heartbeatTimer) clearInterval(heartbeatTimer)
  heartbeatTimer = setInterval(() => {
    const now = Date.now()
    // Only heartbeat if spool has had recent activity (within 3x interval)
    if (now - lastSpoolActivity > interval * 3) {
      stopHeartbeat()
      return
    }
    // Rate-limit: don't heartbeat more often than the configured interval
    if (now - lastHeartbeatAt < interval) return
    lastHeartbeatAt = now
    log('heartbeat: triggering upload', 'debug')
    flushSpool()
  }, interval)
  log('heartbeat started: interval=' + interval + 'ms')
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
    log('heartbeat stopped')
  }
}

function restartUploadTimer() {
  if (uploadTimer) clearInterval(uploadTimer)
  const cfg = getConfig()
  const directory = cfg.spoolDir || path.join(getAgentInsightHome(), 'otel_data', 'trae')
  if (uploadDirectory !== directory) {
    stopSpoolWatcher()
    uploadEngine?.dispose()
    uploadDirectory = directory
    uploadEngine = new UploadEngine(new SpoolReader(directory), log, getConfig)
    startSpoolWatcher()
  }
  if (cfg.enabled && cfg.host && cfg.apiKey) {
    uploadTimer = setInterval(() => flushSpool(), cfg.uploadIntervalMs)
    log('upload timer started: interval=' + cfg.uploadIntervalMs + 'ms')
  }
}

function log(msg: string, level: string = 'info') {
  if (!outputChannel) return
  const logLevel = vscode.workspace.getConfiguration('agentInsight.trae').get<string>('logLevel', 'info')
  const levels = ['error', 'warn', 'info', 'debug']
  const cfgIdx = levels.indexOf(logLevel)
  const msgIdx = levels.indexOf(level)
  if (msgIdx < 0 || msgIdx > cfgIdx) return
  const ts = new Date().toISOString().slice(0, 19)
  outputChannel.appendLine(`[${ts}] [${level.toUpperCase()}] ${msg}`)
}

function updateStatusBar() {
  if (!statusBarItem) return
  const cfg = getConfig()
  if (!cfg.enabled) {
    statusBarItem.text = '$(eye-closed) Agent Insight'
    statusBarItem.tooltip = 'TRAE 采集器已禁用'
    return
  }
  const hasHost = !!cfg.host
  const hasKey = !!cfg.apiKey
  statusBarItem.text = hasHost && hasKey ? '$(eye) Agent Insight' : '$(eye) Agent Insight \u26a0\ufe0f'
  statusBarItem.tooltip = hasHost && hasKey
    ? 'Agent Insight TRAE Collector \u2014 \u8fd0\u884c\u4e2d'
    : `Agent Insight TRAE Collector \u2014 \u672a\u914d\u7f6e${!cfg.host ? ' HOST' : ''}${!cfg.apiKey ? ' API_KEY' : ''}`
  statusBarItem.color = hasHost && hasKey ? new vscode.ThemeColor('statusBarItem.prominentForeground') : new vscode.ThemeColor('errorForeground')
}

async function flushSpool() {
  const cfg = getConfig()
  if (!cfg.enabled || !cfg.host || !cfg.apiKey) {
    log('flush skipped: missing config')
    return
  }
  try {
    log('flush started', 'debug')
    await uploadEngine?.uploadAll()
    log('flush completed', 'debug')
  } catch (err) {
    log(`flush error: ${err instanceof Error ? err.message : String(err)}`)
  }
}

export function activate(context: vscode.ExtensionContext) {
  outputChannel = vscode.window.createOutputChannel('Agent Insight TRAE')
  log('activating...')

  // --- Auto-deploy Hook scripts (always run to ensure updates) ---
  try {
    const { execFileSync } = require('child_process')
    const isWindows = process.platform === 'win32'
    const setupScript = path.join(context.extensionPath, isWindows ? 'setup.ps1' : 'setup.sh')
    if (fs.existsSync(setupScript)) {
      log('Auto-deploying hook scripts (setup ' + (isWindows ? 'ps1' : 'sh') + ')...')
      if (isWindows) {
        execFileSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', setupScript], { timeout: 30000, stdio: 'pipe' })
      } else {
        const env = { ...process.env, AGENT_INSIGHT_HOME: getAgentInsightHome(), AGENT_INSIGHT_TRAE_CONFIG_DIR: hooksDirectory(),
          AGENT_INSIGHT_TRAE_SETUP_SPOOL: getConfig().spoolDir }
        execFileSync('bash', [setupScript], { env, timeout: 30000, stdio: 'pipe' })
      }
      log('Hook scripts auto-deployed successfully')
    } else {
      log('setup script not found at: ' + setupScript, 'warn')
    }
  } catch (e) {
    log('auto-deploy hook scripts failed: ' + (e instanceof Error ? e.message : String(e)), 'warn')
  }

  // --- Status Bar ---
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  statusBarItem.command = 'agent-insight-trae.showStatus'
  statusBarItem.show()
  context.subscriptions.push(statusBarItem)
  updateStatusBar()

  context.subscriptions.push({ dispose: () => uploadEngine?.dispose() })

  // --- LLM Trace Collector (disabled — TRAE DB is encrypted) ---
  log('LLM collector disabled (TRAE database is encrypted, model/token unavailable from DB)')

  // --- Commands ---
  context.subscriptions.push(
    vscode.commands.registerCommand('agent-insight-trae.showStatus', () => {
      const cfg = getConfig()
      const msg = cfg.enabled
        ? 'Agent Insight TRAE: ' + (cfg.host ? '\u5df2\u8fde\u63a5' : '\u672a\u914d\u7f6e HOST') + ' | API Key: ' + (cfg.apiKey ? '\u5df2\u8bbe\u7f6e' : '\u672a\u8bbe\u7f6e')
        : 'Agent Insight TRAE: \u5df2\u7981\u7528'
      vscode.window.showInformationMessage(msg)
    }),

    vscode.commands.registerCommand('agent-insight-trae.flushNow', async () => {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: '\u6b63\u5728\u4e0a\u4f20 TRAE Trace \u6570\u636e...' }, async () => {
        await flushSpool()
      })
      vscode.window.showInformationMessage('TRAE Trace \u6570\u636e\u4e0a\u4f20\u5b8c\u6210')
    }),

    vscode.commands.registerCommand('agent-insight-trae.openSpoolDir', async () => {
      const cfg = getConfig()
      const dir = cfg.spoolDir || path.join(getAgentInsightHome(), 'otel_data', 'trae')
      try {
        await vscode.env.clipboard.writeText(dir)
        vscode.window.showInformationMessage('Spool \u76ee\u5f55: ' + dir + '\n(\u8def\u5f84\u5df2\u590d\u5236\u5230\u526a\u8d34\u677f)')
      } catch {
        vscode.window.showInformationMessage('Spool \u76ee\u5f55: ' + dir)
      }
    }),

    vscode.commands.registerCommand('agent-insight-trae.openLogs', () => {
      outputChannel?.show()
    }),

    // AC29: 卸载清理命令
    vscode.commands.registerCommand('agent-insight-trae.cleanup', async () => {
      const confirm = await vscode.window.showWarningMessage(
        '确定要清理所有 TRAE 采集器数据吗？这将删除 spool 目录、hooks 脚本和 checkpoint 文件。',
        { modal: true },
        '确定清理'
      )
      if (confirm === '确定清理') {
        cleanupOnUninstall()
        vscode.window.showInformationMessage('清理完成')
      }
    }),
  )

  // --- Config Change Listener ---
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e: vscode.ConfigurationChangeEvent) => {
      if (e.affectsConfiguration('agentInsight.trae')) {
        updateStatusBar()
        restartUploadTimer()
      }
    }),
  )

  restartUploadTimer()

  // --- Deactivation Handler (best-effort shutdown entry) ---
  context.subscriptions.push({
    dispose: () => {
      try {
        const entry = JSON.stringify({
          t: new Date().toISOString(),
          kind: 'plugin.shutdown',
          sessionID: 'all',
          payload: { reason: 'extension-deactivate', pid: process.pid }
        }) + '\n'
        const dir = getConfig().spoolDir || path.join(getAgentInsightHome(), 'otel_data', 'trae')
        fs.mkdirSync(dir, { recursive: true })
        fs.appendFileSync(path.join(dir, 'plugin-shutdown.jsonl'), entry, 'utf8')
      } catch {}
    },
  })

  // Push outputChannel AFTER dispose callback so it's disposed last
  context.subscriptions.push(outputChannel)

  // --- Env File Watcher ---
  startEnvWatcher()

  // AC27: 启动内存监控
  startMemoryMonitor()

  log('activated')
}

export async function deactivate() {
  stopHeartbeat()
  stopEnvWatcher()
  stopSpoolWatcher()
  if (uploadTimer) clearInterval(uploadTimer)
  if (sessionEndDebounce) clearTimeout(sessionEndDebounce)
  try { await flushSpool() } catch {}
  log('deactivated')
}
