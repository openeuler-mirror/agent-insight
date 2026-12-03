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
 * 统一安装入口：注册客户端，优先由 systemd / launchd 托管，Linux 无 manager 时后台运行。
 *
 * 用法：
 *   node scripts/install-ras-client.js --host <url> --token <installToken> [--start]
 *   node scripts/install-ras-client.js --status | --uninstall
 *
 * Linux 优先使用 systemd，不可用时以独立后台进程运行；macOS 使用 launchd。
 * Windows Service 注册通常需要管理员权限并依赖外部工具，与「不依赖外部下载源」冲突，
 * 因此不在本期范围 —— 在 Windows 上给出明确提示而不是静默降级。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const { ensureManagedFiRuntime } = require('./lib/fi-python-runtime.cjs')
const { getAgentInsightHome } = require('./agent-insight-home.cjs')
const { backgroundStatus, startBackgroundClient, stopBackgroundClient } = require('./client-process.cjs')
const { RUNTIME_FILES: XIAOO_COLLECTOR_FILES } = require('./xiaoo-trace-collector/manifest.js')

const CLIENT_HOME = path.join(getAgentInsightHome(), 'client')
const CONFIG_PATH = path.join(CLIENT_HOME, 'config.json')
const PACKAGE_ROOT = path.join(__dirname, '..')
/**
 * 常驻进程的运行位置。
 *
 * **不能**直接用 __dirname：安装器可能是从服务端制品解压到 /tmp 后执行的，
 * 装完临时目录就被删，systemd/launchd 会指向一个不存在的文件而反复崩溃。
 * 因此把运行时拷到这个稳定目录，服务只引用它。
 */
const RUNTIME_DIR = path.join(CLIENT_HOME, 'runtime')
const CLIENT_SCRIPT = path.join(RUNTIME_DIR, 'reliability-client.cjs')
const USER_CONFIG_DIR = path.join(getAgentInsightHome(), 'config')

/** 常驻进程自身及其本地依赖 —— 少拷一个都会在启动时 MODULE_NOT_FOUND。 */
const RUNTIME_FILES = ['client-process.cjs', 'reliability-client.cjs', 'jiuwen-experiment-runtime.cjs', 'jiuwen-enterprise-ws.cjs', 'install-jiuwen-enterprise.py', 'install-jiuwen-enterprise-rail.cjs', 'ordinary-experiment-state.cjs', 'skill-experiment-workspace.cjs', 'skill-deployment-runtime.cjs', 'opencode-connection-config.cjs', 'agent-run-diagnostics.cjs', 'opencode-experiment-events.cjs', 'opencode-experiment-events.mjs', 'opencode-experiment-events-v2.mjs', 'opencode-runtime.cjs', 'ws-client.cjs', 'agent-insight-home.cjs', 'xgovernor.cjs']

function installRuntime() {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true })
  for (const name of RUNTIME_FILES) {
    const src = path.join(PACKAGE_ROOT, 'scripts', name)
    if (!fs.existsSync(src)) {
      fail(`缺少运行时文件: ${src}`, '制品不完整；请重新执行安装命令。')
    }
    fs.copyFileSync(src, path.join(RUNTIME_DIR, name))
  }
  const executorSrc = path.join(PACKAGE_ROOT, 'services', 'executor', 'src')
  const executorDest = path.join(RUNTIME_DIR, 'executor')
  if (!fs.existsSync(executorSrc)) {
    fail(`缺少执行器运行时: ${executorSrc}`, '制品不完整；请重新执行安装命令。')
  }
  fs.rmSync(executorDest, { recursive: true, force: true })
  fs.cpSync(executorSrc, executorDest, { recursive: true })
  fs.mkdirSync(path.join(RUNTIME_DIR, 'lib'), { recursive: true })
  fs.copyFileSync(path.join(PACKAGE_ROOT, 'scripts/lib/fi-python-runtime.cjs'), path.join(RUNTIME_DIR, 'lib/fi-python-runtime.cjs'))
  fs.cpSync(path.join(PACKAGE_ROOT, 'agent_fault_injection'), path.join(RUNTIME_DIR, 'fi-source'), {
    recursive: true,
    filter: file => !['__pycache__', '.venv', 'venv', '.pytest_cache'].includes(path.basename(file)),
  })
  fs.mkdirSync(path.join(executorDest, 'vendor'), { recursive: true })
  fs.copyFileSync(path.join(PACKAGE_ROOT, 'scripts', 'agent-trace-collectors', 'shared', 'trace-transport.cjs'), path.join(executorDest, 'vendor', 'trace-transport.cjs'))
  fs.mkdirSync(path.join(executorDest, 'harbor'), { recursive: true })
  for (const file of ['benchmark.py', 'atif_trace.py', 'harness_cache.py', 'opencode_v2.py', 'opencode_profile.py', 'jiuwen-runtime.Dockerfile', 'jiuwen-runtime.lock', 'jiuwen_agent.py', 'jiuwen_enterprise_agent.py', 'jiuwen_enterprise_ws.cjs', 'jiuwen_sandbox.py', 'xiaoo_agent.py']) {
    fs.copyFileSync(path.join(PACKAGE_ROOT, 'services/harbor', file), path.join(executorDest, 'harbor', file))
  }
  fs.cpSync(path.join(PACKAGE_ROOT, 'services/harbor/reliability'), path.join(executorDest, 'harbor', 'reliability'), {
    recursive: true,
    filter: file => path.basename(file) !== '__pycache__',
  })
  const rawMirror = path.join(executorDest, 'harbor', 'swe_raw')
  fs.mkdirSync(rawMirror, { recursive: true })
  fs.copyFileSync(path.join(PACKAGE_ROOT, 'services/harbor/swe_raw/sitecustomize.py'), path.join(rawMirror, 'sitecustomize.py'))
  const enterpriseRail = path.join(executorDest, 'harbor', 'enterprise_rail')
  fs.mkdirSync(enterpriseRail, { recursive: true })
  for (const file of ['__init__.py', 'rail.py', 'bridge.py', 'client_config.py', 'sandbox_search.py']) {
    fs.copyFileSync(path.join(PACKAGE_ROOT, 'services/harbor/enterprise_rail', file), path.join(enterpriseRail, file))
  }
  const jiuwenExtension = path.join(executorDest, 'harbor', 'jiuwen_extension')
  fs.mkdirSync(jiuwenExtension, { recursive: true })
  for (const file of ['extension.py', 'extension.yaml']) {
    fs.copyFileSync(path.join(PACKAGE_ROOT, 'scripts', 'jiuwen_extension', file), path.join(jiuwenExtension, file))
  }
  const collectorDest = path.join(executorDest, 'harbor', 'xiaoo-trace-collector')
  fs.mkdirSync(collectorDest, { recursive: true })
  for (const file of ['hooks.json', ...XIAOO_COLLECTOR_FILES]) {
    fs.copyFileSync(path.join(__dirname, 'xiaoo-trace-collector', file), path.join(collectorDest, file))
  }
  const configRuntime = path.join(PACKAGE_ROOT, 'packages', 'project-config')
  if (!fs.existsSync(configRuntime)) fail(`缺少配置加载器: ${configRuntime}`, '制品不完整；请重新执行安装命令。')
  fs.cpSync(configRuntime, path.join(RUNTIME_DIR, 'packages', 'project-config'), { recursive: true })
  for (const [source, destination] of [['packages/benchmark-protocol', 'packages/benchmark-protocol'], ['packages/agent-runtime', 'packages/agent-runtime'], ['services/executor/runtimes', 'executor/runtimes']]) {
    const input = path.join(PACKAGE_ROOT, source)
    if (!fs.existsSync(input)) fail(`缺少 Runtime 参数定义: ${input}`, '制品不完整；请重新执行安装命令。')
    fs.cpSync(input, path.join(RUNTIME_DIR, destination), { recursive: true })
  }

  fs.mkdirSync(path.join(RUNTIME_DIR, 'config', 'benchmark'), { recursive: true })
  fs.copyFileSync(path.join(PACKAGE_ROOT, 'config', 'benchmark', 'executor.yaml'), path.join(RUNTIME_DIR, 'config', 'benchmark', 'executor.yaml'))
  fs.mkdirSync(USER_CONFIG_DIR, { recursive: true, mode: 0o700 })
  // 配置合并要用 OpenCode 插件自己的 config_sync.js（复用它保证两条写入路径
  // 结构一致）。运行时被搬到 RUNTIME_DIR 后相对路径失效，故与主脚本放在一起。
  const syncSrc = path.join(
    PACKAGE_ROOT,
    'agent_ras',
    'platform_adapter',
    'opencode',
    'config_sync.js',
  )
  if (fs.existsSync(syncSrc)) {
    fs.copyFileSync(syncSrc, path.join(RUNTIME_DIR, 'config_sync.js'))
  } else {
    console.warn('[install-ras-client] ⚠ 未找到 config_sync.js，RAS 运行时配置将无法写入')
  }

  // FI 采集要用到 agent_fault_injection 源码；解压目录会被删，故一并固化。
  const fiSrc = path.join(PACKAGE_ROOT, 'agent_fault_injection')
  const fiDest = path.join(CLIENT_HOME, 'agent_fault_injection')
  if (fs.existsSync(fiSrc) && path.resolve(fiSrc) !== path.resolve(fiDest)) {
    fs.rmSync(fiDest, { recursive: true, force: true })
    fs.cpSync(fiSrc, fiDest, { recursive: true })
  }
  log(`✓ 运行时已部署到 ${RUNTIME_DIR}`)
  log(`用户配置（可选）：${path.join(USER_CONFIG_DIR, 'executor.local.yaml')}`)
}

const SERVICE_NAME = 'agent-insight-client'
const LAUNCHD_LABEL = 'ai.agent-insight.client'

function parseArgs(argv) {
  // withFi 默认 true：默认尝试安装故障注入组件，失败只告警不中断。
  const out = { start: true, withFi: true }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--host') out.host = argv[++i]
    else if (arg === '--token') out.token = argv[++i]
    // 令牌对应的账号，由安装脚本从 install-tokens 响应带入，用于判断是否改绑。
    else if (arg === '--user') out.user = argv[++i]
    else if (arg === '--name') out.name = argv[++i]
    else if (arg === '--frameworks') out.frameworks = argv[++i]
    else if (arg === '--no-start') out.start = false
    else if (arg === '--start') out.start = true
    else if (arg === '--no-fi') out.withFi = false
    else if (arg === '--with-fi') out.withFi = true
    else if (arg === '--status') out.status = true
    else if (arg === '--uninstall') out.uninstall = true
    else if (arg === '--help' || arg === '-h') out.help = true
  }
  return out
}

function log(...args) {
  console.log('[install-ras-client]', ...args)
}

function fail(message, hint) {
  console.error(`[install-ras-client] ✗ ${message}`)
  if (hint) console.error(`  ${hint}`)
  process.exit(1)
}

/**
 * 稳定的机器标识，服务端据此判断「是不是同一台机器」。
 *
 * 不能用 hostname 或 IP：前者会改、且多台机器可能重名（一堆 localhost），
 * 后者换网络就变。也不能只靠本机 config.json —— 那个文件一删，服务端就
 * 完全认不出这是同一台机器，于是每次安装都新建一条记录。
 *
 * 优先取系统级 UUID（重装才变）：macOS 的 IOPlatformUUID、Linux 的 machine-id。
 * 容器或克隆的虚拟机可能共用同一个 machine-id，此时用环境变量覆盖。
 */
function resolveMachineId(runner = spawnSync) {
  const override = String(process.env.AGENT_INSIGHT_MACHINE_ID || '').trim()
  if (override) return override

  if (process.platform === 'darwin') {
    const r = runner('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8' })
    const uuid = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(String(r.stdout || ''))?.[1]
    if (uuid) return uuid.trim()
  } else {
    for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      try {
        const id = fs.readFileSync(p, 'utf8').trim()
        if (id) return id
      } catch {
        /* 换下一个候选 */
      }
    }
  }

  // 回退：主机名 + 首个非回环 MAC。比 hostname 单独用可靠，但换网卡会变，
  // 因此只作兜底 —— 取不到系统 UUID 的环境本就少见。
  const nets = os.networkInterfaces() || {}
  const mac = Object.values(nets)
    .flat()
    .map((e) => e && e.mac)
    .find((m) => m && m !== '00:00:00:00:00:00')
  if (!mac) return null
  return `fallback:${require('crypto')
    .createHash('sha256')
    .update(`${os.hostname()}|${mac}`)
    .digest('hex')
    .slice(0, 32)}`
}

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

// ------------------------------------------------------------- register

/** 读取本机已有绑定；文件缺失或损坏都按「未绑定」处理，不阻断安装。 */
function readExistingBinding() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
    return {
      clientId: raw.clientId || null,
      user: raw.user || null,
      insightBaseUrl: raw.insightBaseUrl || null,
    }
  } catch {
    return { clientId: null, user: null, insightBaseUrl: null }
  }
}

function normalizeInsightBaseUrl(value) {
  try {
    const raw = String(value || '').trim()
    if (!raw) return null
    const url = new URL(raw.match(/^https?:\/\//i) ? raw : `http://${raw}`)
    const pathname = url.pathname.replace(/\/+$/, '')
    return `${url.origin.toLowerCase()}${pathname}`
  } catch {
    return null
  }
}

async function register({ host, token, name, previousClientId, previousDeviceCredential, supervisor }) {
  const base = String(host || '').replace(/\/+$/, '')
  const res = await fetch(`${base}/api/reliability/client/v1/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(previousDeviceCredential ? { authorization: `Bearer ${previousDeviceCredential}` } : {}) },
    body: JSON.stringify({
      installToken: token,
      client: {
        name: name || null,
        hostname: os.hostname(),
        ip: pickReportedIp(),
        os: process.platform,
        arch: process.arch,
        agentVersion: '1.0.0',
        supervisor,
        // 服务端据此认出「同一台机器」，避免每次安装都新建一条记录。
        machineId: resolveMachineId(),
      },
      capabilities: { platforms: [], actions: [] },
      // 改绑时告诉服务端解绑哪一个：旧凭证要立即撤销，
      // 否则原账号仍能向这台机器下发配置。
      previousClientId: previousClientId || null,
    }),
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  if (!res.ok) {
    const code = json?.error?.code || `HTTP ${res.status}`
    const message = json?.error?.message || text
    fail(`注册失败 (${code}): ${message}`, '安装令牌一次性且有短有效期；请在页面重新生成。')
  }

  fs.mkdirSync(CLIENT_HOME, { recursive: true, mode: 0o700 })
  let previous = {}
  try {
    previous = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
  } catch {
    previous = {}
  }
  const retained = { ...previous }
  delete retained.executorBaseUrl
  delete retained.executorListenHost
  delete retained.executorListenPort
  const config = {
    ...retained,
    insightBaseUrl: base,
    // 归属落盘：下次安装靠它判断是否需要改绑，缺了就只能盲目跳过。
    user: json.user || null,
    clientId: json.clientId,
    // 设备凭证只返回一次，且只能当前用户可读。
    deviceCredential: json.deviceCredential,
    websocketUrl: json.control?.websocketUrl || '',
    pollUrl: json.control?.pollUrl || '',
  }
  const tmp = `${CONFIG_PATH}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, CONFIG_PATH)
  fs.chmodSync(CONFIG_PATH, 0o600)
  log(
    `✓ ${json.reused ? '复用本机原记录' : '注册成功'}: clientId=${json.clientId}` +
      `${json.user ? ` user=${json.user}` : ''}`,
  )
  if (json.unboundPrevious) {
    log(`  已解绑原账号 ${json.unboundPrevious.user}（旧凭证已撤销，其页面将显示「已解绑」）`)
  }
  return config
}

// ------------------------------------------------------------- fault injection

/**
 * 安装故障注入组件（Python 包 + 数据目录）。
 *
 * **不带 --start**：注入任务的领取与采集由常驻客户端接管，
 * 不再另起一个 fi-worker 独立进程 —— 一台机器只应有一个常驻服务。
 *
 * 失败只告警不中断：没有 Python 的机器仍应能作为纯可靠性客户端上线，
 * 届时客户端心跳会上报 faultInjection.ready=false，页面据此提示。
 */
function installFaultInjection() {
  log('正在安装故障注入组件…')
  const sourceRoot = path.join(PACKAGE_ROOT, 'agent_fault_injection')
  try {
    const runtime = ensureManagedFiRuntime({
      sourceRoot,
      editable: process.env.AGENT_INSIGHT_CLIENT_SOURCE === 'local',
    })
    patchClientConfig({
      fiPython: runtime.python,
      fiPackageRoot: runtime.packageRoot,
      fiRuntimeRoot: runtime.runtimeRoot,
      fiRuntimeMode: runtime.runtimeMode,
    })
    log(
      `✓ 故障注入组件已${runtime.reused ? '复用' : '安装'}到独立 venv: ${runtime.runtimeRoot}`,
    )
    return true
  } catch (err) {
    console.warn(`[install-ras-client] ⚠ 故障注入组件安装失败，已跳过: ${err.message}`)
    console.warn('  客户端仍会上线；实验页会显示「FI 未就绪」。修复 Python/venv 环境后重跑本命令即可。')
    return false
  }
}

function patchClientConfig(patch) {
  try {
    const prev = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {}
    const tmp = `${CONFIG_PATH}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ ...prev, ...patch }, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, CONFIG_PATH)
  } catch (err) {
    console.warn(`[install-ras-client] ⚠ 写入客户端配置失败: ${err.message}`)
  }
}

// ------------------------------------------------------------- systemd

const SYSTEMD_SYSTEM_UNIT_PATH = path.join('/etc', 'systemd', 'system', `${SERVICE_NAME}.service`)

function systemdUserUnitPath() {
  return path.join(os.homedir(), '.config', 'systemd', 'user', `${SERVICE_NAME}.service`)
}

function resolveSystemdTarget({
  uid = process.getuid ? process.getuid() : null,
  existsSync = fs.existsSync,
  userServiceActive = () =>
    systemctl('user', 'is-active', '--quiet', `${SERVICE_NAME}.service`).status === 0,
} = {}) {
  const userUnitPath = systemdUserUnitPath()
  if (existsSync(SYSTEMD_SYSTEM_UNIT_PATH)) {
    return { scope: 'system', unitPath: SYSTEMD_SYSTEM_UNIT_PATH, legacySystemUnit: true, uid }
  }
  if (uid === 0 && existsSync(userUnitPath) && userServiceActive()) {
    return { scope: 'user', unitPath: userUnitPath, legacySystemUnit: false, uid }
  }
  if (uid === 0) {
    return { scope: 'system', unitPath: SYSTEMD_SYSTEM_UNIT_PATH, legacySystemUnit: false, uid }
  }
  return { scope: 'user', unitPath: userUnitPath, legacySystemUnit: false, uid }
}

function servicePath() {
  return String(process.env.PATH || '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin')
}

function quoteSystemdValue(value) {
  return `"${String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/%/g, '%%')}"`
}

function buildSystemdUnit(scope = 'user') {
  const nodeBin = process.execPath
  const environmentPath = quoteSystemdValue(`PATH=${servicePath()}`)
  const wantedBy = scope === 'system' ? 'multi-user.target' : 'default.target'
  // Type=notify 要求客户端先 sd_notify(READY=1)；WatchdogSec 再收 WATCHDOG=1。
  // StartLimit* 必须在 [Unit]：写在 [Service] 会被较新 systemd 忽略。
  return `[Unit]
Description=Agent Insight Reliability Client
After=network-online.target
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
Type=notify
NotifyAccess=all
ExecStart=${nodeBin} ${CLIENT_SCRIPT}
Environment=AGENT_INSIGHT_SUPERVISOR=systemd
Environment=${environmentPath}
Environment=${quoteSystemdValue(`AGENT_INSIGHT_HOME=${getAgentInsightHome()}`)}
${process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG ? `Environment=${quoteSystemdValue(`AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG=${path.resolve(process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG)}`)}\n` : ''}Restart=on-failure
RestartSec=5s
WatchdogSec=30s
StandardOutput=append:${path.join(CLIENT_HOME, 'client.log')}
StandardError=append:${path.join(CLIENT_HOME, 'client.log')}

[Install]
WantedBy=${wantedBy}
`
}

function writeSystemdUnit(target = resolveSystemdTarget()) {
  const unitPath = target.unitPath
  fs.mkdirSync(path.dirname(unitPath), { recursive: true })
  const unit = buildSystemdUnit(target.scope)
  fs.writeFileSync(unitPath, unit)
  log(`✓ 已写入 systemd unit: ${unitPath}`)
  return unitPath
}

function systemctlArgs(scope, ...args) {
  return scope === 'user' ? ['--user', ...args] : args
}

function systemdEnvironment(scope, {
  env = process.env,
  uid = process.geteuid ? process.geteuid() : null,
  statSync = fs.statSync,
} = {}) {
  const result = { ...env }
  if (scope !== 'user' || !Number.isInteger(uid) || uid < 0) return result
  if (result.XDG_RUNTIME_DIR && result.DBUS_SESSION_BUS_ADDRESS) return result
  const runtimeDir = result.XDG_RUNTIME_DIR || `/run/user/${uid}`
  if (!path.isAbsolute(runtimeDir)) return result
  try {
    const directory = statSync(runtimeDir)
    const busPath = path.join(runtimeDir, 'bus')
    const bus = statSync(busPath)
    if (!directory.isDirectory() || directory.uid !== uid || !bus.isSocket() || bus.uid !== uid) return result
    result.XDG_RUNTIME_DIR ||= runtimeDir
    result.DBUS_SESSION_BUS_ADDRESS ||= `unix:path=${busPath}`
  } catch {}
  return result
}

function systemctl(scope, ...args) {
  return spawnSync('systemctl', systemctlArgs(scope, ...args), {
    encoding: 'utf8', stdio: 'pipe', env: systemdEnvironment(scope),
  })
}

function systemdCommand(scope, command) {
  return `systemctl${scope === 'user' ? ' --user' : ''} ${command}`
}

function preflightSystemd(target, runner = systemctl) {
  if (target.scope === 'system' && target.uid !== 0) {
    return {
      ok: false,
      detail: `检测到系统级服务 ${target.unitPath}，当前用户无权更新；请使用 root 重新执行安装命令。`,
    }
  }
  const result = runner(target.scope, 'show-environment')
  const detail = (result.stderr || result.stdout || '').trim()
  return {
    ok: result.status === 0,
    detail: result.status !== 0 && target.scope === 'user'
      ? `${detail}\n安装器会自动补全缺失的用户会话环境；请确认当前用户的 systemd user manager 已启动且 /run/user/${target.uid}/bus 可访问。若已设置 XDG_RUNTIME_DIR 或 DBUS_SESSION_BUS_ADDRESS，请确认其属于当前用户。`
      : detail,
  }
}

function requireSystemctlSuccess(result, action, scope) {
  if (result.status === 0) return
  const detail = (result.stderr || result.stdout || '').trim()
  if (detail) console.error(detail)
  fail(`systemd ${action}失败`, `排查: ${systemdCommand(scope, `status ${SERVICE_NAME} --no-pager`)}`)
}

function installSystemd(start, target = resolveSystemdTarget()) {
  if (target.legacySystemUnit) {
    log(`检测到历史系统级服务，将沿用并重启: ${target.unitPath}`)
  }
  writeSystemdUnit(target)
  requireSystemctlSuccess(systemctl(target.scope, 'daemon-reload'), 'daemon-reload', target.scope)
  requireSystemctlSuccess(
    systemctl(target.scope, 'enable', `${SERVICE_NAME}.service`),
    'enable',
    target.scope,
  )
  if (start) {
    const r = systemctl(target.scope, 'restart', `${SERVICE_NAME}.service`)
    requireSystemctlSuccess(r, 'restart', target.scope)
    log('✓ 服务已启动 (systemd)')
  }
  log(`  状态: ${systemdCommand(target.scope, `status ${SERVICE_NAME}`)}`)
  log(`  日志: journalctl${target.scope === 'user' ? ' --user' : ''} -u ${SERVICE_NAME} -f`)
}

// ------------------------------------------------------------- launchd

function launchdPlistPath() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
}

function writeLaunchdPlist() {
  const plistPath = launchdPlistPath()
  fs.mkdirSync(path.dirname(plistPath), { recursive: true })
  const logPath = path.join(CLIENT_HOME, 'client.log')
  const environmentPath = servicePath()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
  // launchd 没有 watchdog 概念；KeepAlive.SuccessfulExit=false 覆盖崩溃重启，
  // 假死检测由服务端心跳窗口体现为 offline，需人工介入。
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${CLIENT_SCRIPT}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>AGENT_INSIGHT_SUPERVISOR</key><string>launchd</string>
    <key>AGENT_INSIGHT_HOME</key><string>${getAgentInsightHome().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</string>
    ${process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG ? `<key>AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG</key><string>${path.resolve(process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</string>` : ''}
    <key>PATH</key><string>${environmentPath}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
  </dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${logPath}</string>
  <key>StandardErrorPath</key><string>${logPath}</string>
</dict>
</plist>
`
  fs.writeFileSync(plistPath, plist)
  log(`✓ 已写入 launchd plist: ${plistPath}`)
  return plistPath
}

function sleepMs(ms) {
  const state = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(state, 0, 0, ms)
}

function launchdServiceLoaded(uid, runner = spawnSync) {
  return runner('launchctl', ['print', `gui/${uid}/${LAUNCHD_LABEL}`], {
    encoding: 'utf8',
    stdio: 'pipe',
  }).status === 0
}

function bootstrapLaunchdService(
  plistPath,
  { uid = process.getuid ? process.getuid() : 501, runner = spawnSync, wait = sleepMs } = {},
) {
  runner('launchctl', ['bootout', `gui/${uid}/${LAUNCHD_LABEL}`], { stdio: 'ignore' })

  for (let attempt = 0; attempt < 30 && launchdServiceLoaded(uid, runner); attempt++) {
    wait(100)
  }

  let last = null
  for (let attempt = 0; attempt < 20; attempt++) {
    last = runner('launchctl', ['bootstrap', `gui/${uid}`, plistPath], {
      encoding: 'utf8',
      stdio: 'pipe',
    })
    if (launchdServiceLoaded(uid, runner)) {
      return { ok: true, uid }
    }
    if (last.status === 0) {
      wait(100)
      if (launchdServiceLoaded(uid, runner)) return { ok: true, uid }
    }
    const detail = `${last.stderr || ''}\n${last.stdout || ''}`
    if (!/operation already in progress|already in progress/i.test(detail)) break
    wait(100)
  }

  // 兼容没有 bootstrap 子命令的旧版 macOS；同样必须以 print 结果为准。
  const fallback = runner('launchctl', ['load', '-w', plistPath], {
    encoding: 'utf8',
    stdio: 'pipe',
  })
  if (launchdServiceLoaded(uid, runner)) {
    return { ok: true, uid }
  }
  const detail = String(fallback.stderr || last?.stderr || fallback.stdout || last?.stdout || '').trim()
  return { ok: false, uid, detail }
}

function installLaunchd(start) {
  const plistPath = writeLaunchdPlist()
  const uid = process.getuid ? process.getuid() : 501
  const loaded = bootstrapLaunchdService(plistPath, { uid })
  if (!loaded.ok) {
    fail('launchd 注册失败', loaded.detail || `请检查 plist: ${plistPath}`)
  }
  if (start) {
    const kicked = spawnSync('launchctl', ['kickstart', '-k', `gui/${uid}/${LAUNCHD_LABEL}`], {
      encoding: 'utf8',
      stdio: 'pipe',
    })
    if (kicked.status !== 0 || !launchdServiceLoaded(uid)) {
      fail('launchd 启动失败', String(kicked.stderr || kicked.stdout || '').trim())
    }
    log('✓ 服务已启动 (launchd)')
  }
  log(`  状态: launchctl print gui/${uid}/${LAUNCHD_LABEL} | head -20`)
  log(`  日志: tail -f ${path.join(CLIENT_HOME, 'client.log')}`)
}

// ------------------------------------------------------------- status / uninstall

function status() {
  if (!fs.existsSync(CONFIG_PATH)) {
    log('未注册（缺少 config.json）')
    return
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
  log(`clientId: ${cfg.clientId}`)
  log(`host:     ${cfg.insightBaseUrl}`)
  if (cfg.supervisor === 'background') {
    const state = backgroundStatus()
    log(`background: ${state.running ? `running (pid=${state.pid})` : 'stopped'}`)
    return
  }
  if (process.platform === 'linux') {
    const target = resolveSystemdTarget()
    const r = systemctl(target.scope, 'is-active', `${SERVICE_NAME}.service`)
    log(`systemd (${target.scope}): ${(r.stdout || r.stderr || '').trim() || 'unknown'}`)
  } else if (process.platform === 'darwin') {
    const uid = process.getuid ? process.getuid() : 501
    const r = spawnSync('launchctl', ['print', `gui/${uid}/${LAUNCHD_LABEL}`], { encoding: 'utf8' })
    log(`launchd:  ${r.status === 0 ? 'loaded' : 'not loaded'}`)
  }
}

async function uninstall() {
  if (fs.existsSync(path.join(CLIENT_HOME, 'background.json')) || readClientSupervisor() === 'background') {
    await stopBackgroundClient()
    log('✓ 已停止后台客户端，配置与运行时保留')
    return
  }
  if (process.platform === 'linux') {
    const target = resolveSystemdTarget()
    systemctl(target.scope, 'stop', `${SERVICE_NAME}.service`)
    systemctl(target.scope, 'disable', `${SERVICE_NAME}.service`)
    const unitPath = target.unitPath
    if (fs.existsSync(unitPath)) fs.unlinkSync(unitPath)
    systemctl(target.scope, 'daemon-reload')
    log(`✓ 已卸载 systemd ${target.scope} 服务`)
  } else if (process.platform === 'darwin') {
    const uid = process.getuid ? process.getuid() : 501
    spawnSync('launchctl', ['bootout', `gui/${uid}/${LAUNCHD_LABEL}`], { stdio: 'ignore' })
    const plistPath = launchdPlistPath()
    if (fs.existsSync(plistPath)) fs.unlinkSync(plistPath)
    log('✓ 已卸载 launchd 服务')
  }
  log(`  配置保留在 ${CLIENT_HOME}，如需彻底清理请手动删除`)
}

function readClientSupervisor() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).supervisor } catch { return null }
}

async function installBackground(start) {
  if (start) log(`✓ 后台进程已启动 (pid=${await startBackgroundClient()})`)
  else { await stopBackgroundClient(); log('后台模式已配置，按 --no-start 保持停止') }
  const quote = value => `'${value.replace(/'/g, "'\\''")}'`
  const command = `AGENT_INSIGHT_HOME=${quote(getAgentInsightHome())} ${quote(process.execPath)} ${quote(path.join(RUNTIME_DIR, 'client-process.cjs'))}`
  log(`  启动: ${command} start`)
  log(`  停止: ${command} stop`)
  log(`  状态: ${command} status`)
  log(`  日志: ${path.join(CLIENT_HOME, 'client.log')}`)
  log('  后台模式不提供自动重启；容器重建后需重新启动，正式部署可由 OpenShift 托管前台进程。')
}

// ------------------------------------------------------------- main

async function main() {
  const args = parseArgs(process.argv.slice(2))

  if (args.help) {
    console.log(`用法:
  install-ras-client --host <url> --token <installToken> [--user <account>] [--no-start] [--no-fi]
  install-ras-client --status
  install-ras-client --uninstall

说明:
  默认同时安装故障注入组件（失败仅告警不中断）；--no-fi 可跳过。
  注入任务由常驻客户端统一领取，不再单独启动 fi-worker 进程。`)
    return
  }
  if (args.status) return status()
  if (args.uninstall) return uninstall()

  if (process.platform === 'win32') {
    fail(
      'Windows 暂不支持自动注册为系统服务',
      '本期仅支持 Linux (systemd) 与 macOS (launchd)。' +
        `Windows 上可手动运行: node ${CLIENT_SCRIPT}`,
    )
  }
  if (process.platform !== 'linux' && process.platform !== 'darwin') {
    fail(`不支持的平台: ${process.platform}`)
  }
  let supervisor = process.platform === 'darwin' ? 'launchd' : 'systemd'
  let systemdTarget = null
  if (process.platform === 'linux') {
    systemdTarget = resolveSystemdTarget()
    const preflight = preflightSystemd(systemdTarget)
    if (!preflight.ok) {
      if (systemdTarget.legacySystemUnit) {
        fail('无法接管历史 systemd 服务，尚未刷新设备凭证', preflight.detail)
      }
      supervisor = 'background'
      log('systemd 服务管理器不可用，改用独立后台进程，不阻塞安装注册。')
    }
  }

  // 先准备所有本地运行时，再刷新设备凭证。否则 pip/venv 耗时期间旧客户端
  // 已被撤销却还没重启，会持续产生无意义的 401。
  installRuntime()
  const enterprise = require(path.join(RUNTIME_DIR, 'jiuwen-enterprise-ws.cjs')).enterpriseWs
  if (enterprise.configured()) {
    try {
      const cap = await enterprise.refresh()
      if (!cap.ready) fail(cap.reason, '请在企业管理面配置可用模型并授予账号 Agent 使用权限，再重新安装。')
      log(`企业账号登录成功：${cap.agents.length} 个授权 Agent，${cap.agentCatalog.filter(a => a.ready).length} 个就绪；可在实验页面选择目标。`)
    } catch (error) { fail(error.message, '请修正本机 client/jiuwen-enterprise.json 后重新执行安装；不会回退个人版。') }
  }
  const fiOk = args.withFi ? installFaultInjection() : false
  if (!args.withFi) log('已按 --no-fi 跳过故障注入组件')

  const existing = readExistingBinding()
  if (args.token) {
    if (!args.host) fail('缺少 --host')
    const existingBaseUrl = normalizeInsightBaseUrl(existing.insightBaseUrl)
    const targetBaseUrl = normalizeInsightBaseUrl(args.host)
    const hostChanged = Boolean(
      existing.clientId &&
      existingBaseUrl &&
      targetBaseUrl &&
      existingBaseUrl !== targetBaseUrl,
    )
    const sameService = Boolean(
      existing.clientId &&
      existingBaseUrl &&
      targetBaseUrl &&
      existingBaseUrl === targetBaseUrl,
    )
    if (existing.clientId && existing.user && args.user && existing.user !== args.user) {
      log(`检测到账号变更：${existing.user} → ${args.user}，正在改绑…`)
    } else if (hostChanged) {
      log(`检测到平台地址变更：${existing.insightBaseUrl} → ${args.host}，正在重新绑定…`)
    } else if (existing.clientId && !existing.user) {
      log('本机绑定信息缺少归属（旧版本安装），正在重新绑定…')
    } else {
      log('正在刷新本机绑定与设备凭证…')
    }
    // 每份安装令牌都重新注册。即使账号和 Host 没变，服务重建后旧设备凭证也可能
    // 已失效；服务端会按 machineId 复用记录，同时换发并撤销旧凭证。
    await register({
      host: args.host,
      token: args.token,
      name: args.name,
      // clientId 只在签发它的完整服务基址内有意义；来源缺失或跨路径时都不能带旧 ID。
      previousClientId: sameService ? existing.clientId : null,
      previousDeviceCredential: sameService ? existing.deviceCredential : undefined,
      supervisor,
    })
  } else if (!existing.clientId) {
    fail('缺少 --token 且本机尚未注册', '请在「客户端安装」页生成安装命令。')
  } else {
    log('已存在注册信息，跳过注册')
  }

  patchClientConfig({ supervisor })
  const { saveSetupContext } = require(path.join(RUNTIME_DIR, 'executor/xgovernor/setup.cjs'))
  await saveSetupContext({ frameworks: args.frameworks })

  if (supervisor === 'background') await installBackground(args.start)
  else {
    await stopBackgroundClient()
    if (process.platform === 'linux') installSystemd(args.start, systemdTarget)
    else installLaunchd(args.start)
  }

  log('')
  log(supervisor === 'background'
    ? '安装完成。客户端使用独立后台进程，当前终端可继续执行命令。'
    : '安装完成。客户端独立于 Agent 平台运行，崩溃后由系统进程管理器自动拉起。')
  log(
    fiOk
      ? '故障注入已就绪：本机同时出现在「客户端配置」与「实验 / 故障注入」页面。'
      : '故障注入未就绪：本机仍会出现在「客户端配置」与实验页，但标记为 FI 不可用。',
  )
}

module.exports = {
  resolveMachineId,
  CLIENT_SCRIPT,
  installRuntime,
  RUNTIME_DIR,
  buildSystemdUnit,
  writeSystemdUnit,
  resolveSystemdTarget,
  systemctlArgs,
  systemdEnvironment,
  preflightSystemd,
  writeLaunchdPlist,
  bootstrapLaunchdService,
  parseArgs,
  installFaultInjection,
  SERVICE_NAME,
  LAUNCHD_LABEL,
}

if (require.main === module) {
  main().catch((err) => {
    fail(err.message)
  })
}
