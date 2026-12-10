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

import crypto from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  ensureQoderTokenUsageEnvironment,
  releaseQoderTokenUsageEnvironment,
} from "./qoder_token_usage_env.mjs"

export const QODER_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "SessionEnd",
]

const HOOK_NAME = "agent-insight-qoder"
const CONFIG_KEYS = [
  "AGENT_INSIGHT_QODER_SPOOL_DIR",
  "AGENT_INSIGHT_QODER_UPLOADER",
]
const QODER_PRODUCTS = new Set(["cli", "desktop", "jetbrains"])

function clone(value) {
  return JSON.parse(JSON.stringify(value ?? {}))
}

function stableHex(value, length = 16) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, length)
}

function atomicWrite(file, content, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  fs.writeFileSync(temporary, content, { encoding: "utf8", mode })
  fs.renameSync(temporary, file)
}

function readSettings(file) {
  if (!fs.existsSync(file)) return {}
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`Cannot update invalid Qoder settings JSON at ${file}: ${error?.message || String(error)}`)
  }
}

function readEnvFile(file) {
  let text = ""
  try { text = fs.readFileSync(file, "utf8") } catch {}
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/)
    if (match) values[match[1]] = match[2]
  }
  return values
}

function quoteHookCommandArgument(value) {
  const normalized = process.platform === "win32" ? String(value).replace(/\\/g, "/") : String(value)
  return `"${normalized.replace(/(["\\$`])/g, "\\$1")}"`
}

/** @param {any} settings @param {{ nodePath?: string, collectorPath?: string, productHint?: string }} options */
export function mergeQoderHooks(settings, { nodePath, collectorPath, productHint } = {}) {
  // Remove handlers from older installs first, including event names that a
  // newer Qoder product may no longer accept (for example StopFailure).
  const result = removeQoderHooks(settings)
  result.hooks = result.hooks && typeof result.hooks === "object" && !Array.isArray(result.hooks) ? result.hooks : {}
  const resolvedNodePath = nodePath || process.execPath
  const hookNodePath = process.platform === "win32"
    ? path.basename(resolvedNodePath, path.extname(resolvedNodePath))
    : resolvedNodePath
  let command
  if (process.platform === "win32") {
    // Qoder CN Desktop invokes the whole command as one `cmd.exe /c` argument.
    // In that mode cmd preserves argument quotes as literal characters, so
    // Node resolves `"C:\path\collector.mjs"` relative to cwd. The managed
    // runtime path is deliberately shell-safe and must remain unquoted.
    const windowsCollectorPath = String(collectorPath).replace(/\\/g, "/")
    if (/[\s&()^%!]/.test(windowsCollectorPath)) {
      throw new Error(`Qoder CN Hook runtime path must not contain cmd metacharacters: ${collectorPath}`)
    }
    command = `${hookNodePath} --no-warnings ${windowsCollectorPath}`
  } else {
    command = [hookNodePath, "--no-warnings", collectorPath].map(quoteHookCommandArgument).join(" ")
  }
  if (productHint === "desktop") command += " --product-hint=desktop"
  const handler = {
    type: "command",
    // Qoder CN CLI accepts an args array, while Qoder CN Desktop currently ignores it
    // and passes only command to `bash -c`. Keep the complete invocation in the
    // documented command field so the same user-level hook works in both products.
    // On Windows Qoder invokes commands through Git Bash. Using the PATH name
    // avoids `C:\Program Files\...` being split after native argument parsing.
    command,
    name: HOOK_NAME,
    async: true,
    timeout: 15,
  }
  for (const eventName of QODER_HOOK_EVENTS) {
    const groups = Array.isArray(result.hooks[eventName]) ? result.hooks[eventName] : []
    const retained = groups.flatMap((group) => {
      const hooks = Array.isArray(group?.hooks) ? group.hooks.filter((item) => item?.name !== HOOK_NAME) : []
      return hooks.length ? [{ ...group, hooks }] : []
    })
    retained.push({ hooks: [handler] })
    result.hooks[eventName] = retained
  }
  return result
}

/** @param {any} settings */
export function removeQoderHooks(settings) {
  const result = clone(settings)
  if (!result.hooks || typeof result.hooks !== "object" || Array.isArray(result.hooks)) return result
  for (const [eventName, rawGroups] of Object.entries(result.hooks)) {
    if (!Array.isArray(rawGroups)) continue
    const groups = rawGroups.flatMap((group) => {
      const hooks = Array.isArray(group?.hooks) ? group.hooks.filter((item) => item?.name !== HOOK_NAME) : []
      return hooks.length ? [{ ...group, hooks }] : []
    })
    if (groups.length) result.hooks[eventName] = groups
    else delete result.hooks[eventName]
  }
  if (Object.keys(result.hooks).length === 0) delete result.hooks
  return result
}

/** @param {string} text @param {Record<string, string>} updates @param {string[]} removals */
export function updateEnvText(text, updates, removals = []) {
  const removeSet = new Set(removals)
  const updateMap = new Map(Object.entries(updates))
  const written = new Set()
  const lines = String(text || "").split(/\r?\n/)
  const output = []
  for (const line of lines) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/)
    if (!match) {
      if (line || output.length) output.push(line)
      continue
    }
    const key = match[1]
    if (removeSet.has(key)) continue
    if (updateMap.has(key)) {
      if (!written.has(key)) output.push(`${key}=${updateMap.get(key)}`)
      written.add(key)
      continue
    }
    output.push(line)
  }
  for (const [key, value] of updateMap) {
    if (!written.has(key)) output.push(`${key}=${value}`)
  }
  return `${output.join("\n").replace(/^\n+|\n+$/g, "")}\n`
}

function settingsPath(scope, homeDir, projectDir, product = "cli", distribution = "cn") {
  if (!["user", "project", "local"].includes(scope)) throw new Error(`Unsupported Qoder settings scope: ${scope}`)
  if (scope === "project") return path.join(projectDir, ".qoder", "settings.json")
  if (scope === "local") return path.join(projectDir, ".qoder", "settings.local.json")
  if (product === "jetbrains" || product === "desktop" && distribution === "global") {
    return path.join(homeDir, ".qoder", "settings.json")
  }
  return path.join(homeDir, ".qoder-cn", "settings.json")
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function pauseSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

function stopUploader(spoolDir, { isOwned = () => true, locks = ["uploader.lock", "upload-run.lock"] } = {}) {
  const pids = new Set()
  for (const name of locks) {
    try {
      const lock = JSON.parse(fs.readFileSync(path.join(spoolDir, name), "utf8"))
      const pid = Number(lock.pid)
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) pids.add(pid)
    } catch {}
  }
  for (const pid of pids) {
    if (!isOwned(pid)) { pids.delete(pid); continue }
    try { process.kill(pid, "SIGTERM") } catch {}
  }
  return [...pids]
}

function waitForUploaderExit(pids, isOwned = processIsAlive, graceMs = 2_000) {
  const unique = [...new Set(pids)].filter((pid) => pid !== process.pid)
  const deadline = Date.now() + graceMs
  while (unique.some(isOwned) && Date.now() < deadline) pauseSync(25)
  for (const pid of unique.filter(isOwned)) {
    try { process.kill(pid, "SIGKILL") } catch {}
  }
  const forcedDeadline = Date.now() + 500
  while (unique.some(isOwned) && Date.now() < forcedDeadline) pauseSync(25)
  return unique.filter((pid) => !isOwned(pid))
}

function normalizeProduct(value) {
  const product = String(value || "cli").trim().toLowerCase()
  if (!QODER_PRODUCTS.has(product)) throw new Error(`Unsupported Qoder product: ${product}`)
  return product
}

function normalizeOwner(value, product) {
  const owner = String(value || product).trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]*$/.test(owner)) throw new Error(`Unsupported Qoder owner: ${owner}`)
  return owner
}

function ownerDirectory(insightDir) {
  return path.join(insightDir, "qoder-owners")
}

function ownerMarkerPath(insightDir, owner) {
  return path.join(ownerDirectory(insightDir), `${owner}.json`)
}

function readOwnerMarkers(insightDir) {
  const markers = []
  try {
    for (const entry of fs.readdirSync(ownerDirectory(insightDir), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue
      try {
        const value = JSON.parse(fs.readFileSync(path.join(ownerDirectory(insightDir), entry.name), "utf8"))
        if (value?.owner && value?.settingsPath) markers.push(value)
      } catch {}
    }
  } catch {}
  return markers
}

function productSpoolDir(insightDir, accountHash, product) {
  return path.join(insightDir, "otel_data", "qoder", product, accountHash)
}

function stopQoderUploaders(insightDir, product, options) {
  const pids = []
  const roots = [
    path.join(insightDir, "otel_data", "qoder", product),
    path.join(insightDir, "otel_data", `qoder-${product}`),
  ]
  for (const root of roots) {
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) pids.push(...stopUploader(path.join(root, entry.name), options))
      }
    } catch {}
  }
  const stopped = waitForUploaderExit(pids, options?.isOwned)
  if (options?.isOwned && stopped.length !== new Set(pids).size) throw new Error("Could not stop the previous Qoder CLI uploader.")
  return [...new Set(pids)]
}

function retireCliWatchers(insightDir, uploaderPath) {
  stopQoderUploaders(insightDir, "cli", {
    locks: ["uploader.lock"],
    isOwned(pid) {
      const processInfo = spawnSync("ps", ["-ww", "-p", String(pid), "-o", "uid=", "-o", "args="], { encoding: "utf8", timeout: 1_000 })
      const command = processInfo.stdout?.trim().match(/^(\d+)\s+(.+)$/)
      return processInfo.status === 0 && Number(command?.[1]) === process.getuid() && command[2].endsWith(` ${uploaderPath} --watch`)
    },
  })
}

function startUploader(uploaderPath, spoolDir, host, apiKey, insightDir, product) {
  const child = spawn(process.execPath, [uploaderPath, "--watch"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      AGENT_INSIGHT_HOME: insightDir,
      AGENT_INSIGHT_HOST: host,
      AGENT_INSIGHT_API_KEY: apiKey,
      AGENT_INSIGHT_QODER_PRODUCT: product,
      AGENT_INSIGHT_QODER_SPOOL_DIR: spoolDir,
    },
  })
  child.unref()
  return child.pid
}

/** @param {any} options */
export function installQoderCollector(options = {}) {
  const homeDir = options.homeDir || os.homedir()
  const projectDir = options.projectDir || process.cwd()
  const insightDir = options.insightDir || getAgentInsightHome(homeDir)
  const sourceDir = options.sourceDir || path.dirname(fileURLToPath(import.meta.url))
  const scope = options.scope || "user"
  const product = normalizeProduct(options.product)
  const owner = normalizeOwner(options.owner, product)
  const isolatedCapture = product === "cli" && options.isolatedCapture === true
  const configFile = path.join(insightDir, isolatedCapture ? "qoder-cli.config" : "config")
  const installedConfig = options.fromConfig ? readEnvFile(configFile) : {}
  const host = String(options.host || installedConfig.AGENT_INSIGHT_HOST || "").trim().replace(/\/+$/, "")
  const apiKey = String(options.apiKey || installedConfig.AGENT_INSIGHT_API_KEY || "").trim()
  if (!host) throw new Error("--host is required")
  if (!apiKey) throw new Error("--api-key is required")
  if (/[\r\n]/.test(host) || /[\r\n]/.test(apiKey)) throw new Error("Qoder setup values cannot contain newlines")

  const collectorPath = path.join(insightDir, "qoder_trace_collector.mjs")
  const uploaderPath = path.join(insightDir, "qoder_uploader_client.mjs")
  const accountHash = stableHex(isolatedCapture ? JSON.stringify([host, apiKey]) : apiKey)
  const baseSpoolDir = productSpoolDir(insightDir, accountHash, "cli")
  const spoolDir = productSpoolDir(insightDir, accountHash, product)
  const targetSettings = settingsPath(scope, homeDir, projectDir, product, options.distribution)
  const settings = mergeQoderHooks(readSettings(targetSettings), {
    nodePath: process.execPath,
    collectorPath,
    productHint: product === "desktop" && options.distribution === "global" ? product : undefined,
  })
  if (isolatedCapture && process.platform !== "win32") retireCliWatchers(insightDir, uploaderPath)
  fs.mkdirSync(spoolDir, { recursive: true, mode: 0o700 })
  fs.copyFileSync(path.join(sourceDir, "qoder_trace_collector.mjs"), collectorPath)
  fs.copyFileSync(path.join(sourceDir, "qoder_uploader_client.mjs"), uploaderPath)
  atomicWrite(targetSettings, `${JSON.stringify(settings, null, 2)}\n`)
  const markerPath = ownerMarkerPath(insightDir, owner)
  atomicWrite(markerPath, `${JSON.stringify({ owner, product, scope, settingsPath: targetSettings, ...(isolatedCapture && { isolatedCapture }) }, null, 2)}\n`)
  const tokenUsageEnvironment = product === "cli" && (options.configureTokenUsageEnvironment ?? options.homeDir === undefined)
    ? ensureQoderTokenUsageEnvironment({
        homeDir,
        insightDir,
        owner: "cli",
        adapter: options.tokenUsageEnvironmentAdapter,
      })
    : undefined

  let configText = ""
  try { configText = fs.readFileSync(configFile, "utf8") } catch {}
  atomicWrite(configFile, updateEnvText(configText, {
    AGENT_INSIGHT_HOST: host,
    AGENT_INSIGHT_API_KEY: apiKey,
    AGENT_INSIGHT_QODER_SPOOL_DIR: baseSpoolDir,
    AGENT_INSIGHT_QODER_UPLOADER: uploaderPath,
  }))

  const uploaderPid = options.startUploader === false ? undefined : startUploader(uploaderPath, spoolDir, host, apiKey, insightDir, product)
  return { settingsPath: targetSettings, collectorPath, uploaderPath, spoolDir, accountHash, product, owner, markerPath, tokenUsageEnvironment, uploaderPid }
}

/** @param {any} options */
export function uninstallQoderCollector(options = {}) {
  const homeDir = options.homeDir || os.homedir()
  const projectDir = options.projectDir || process.cwd()
  const insightDir = options.insightDir || getAgentInsightHome(homeDir)
  const scope = options.scope || "user"
  const product = normalizeProduct(options.product)
  const owner = normalizeOwner(options.owner, product)
  const targetSettings = settingsPath(scope, homeDir, projectDir, product, options.distribution)
  const markerPath = ownerMarkerPath(insightDir, owner)
  const markers = readOwnerMarkers(insightDir)
  const currentMarker = markers.find((marker) => marker.owner === owner)
  try { fs.unlinkSync(markerPath) } catch {}
  const remainingOwners = readOwnerMarkers(insightDir)
  const ownedSettingsPath = currentMarker?.settingsPath || targetSettings
  const settingsStillShared = remainingOwners.some((marker) => path.resolve(marker.settingsPath) === path.resolve(ownedSettingsPath))
  if (!settingsStillShared && fs.existsSync(ownedSettingsPath)) {
    const settings = removeQoderHooks(readSettings(ownedSettingsPath))
    atomicWrite(ownedSettingsPath, `${JSON.stringify(settings, null, 2)}\n`)
  }

  const isolatedCapture = currentMarker?.isolatedCapture === true
  const configFile = path.join(insightDir, isolatedCapture ? "qoder-cli.config" : "config")
  let configText = ""
  try { configText = fs.readFileSync(configFile, "utf8") } catch {}
  const spoolMatch = configText.match(/^AGENT_INSIGHT_QODER_SPOOL_DIR=(.+)$/m)
  const spoolDir = spoolMatch?.[1]?.trim()
  const stoppedUploaderPids = stopQoderUploaders(insightDir, product)
  const tokenUsageEnvironment = product === "cli"
    ? releaseQoderTokenUsageEnvironment({
        homeDir,
        insightDir,
        owner: "cli",
        adapter: options.tokenUsageEnvironmentAdapter,
      })
    : undefined
  if (configText && (isolatedCapture || !remainingOwners.length)) {
    const keys = isolatedCapture ? [...CONFIG_KEYS, "AGENT_INSIGHT_HOST", "AGENT_INSIGHT_API_KEY"] : CONFIG_KEYS
    atomicWrite(configFile, updateEnvText(configText, {}, keys))
  }

  if (!remainingOwners.length) {
    for (const file of [path.join(insightDir, "qoder_trace_collector.mjs"), path.join(insightDir, "qoder_uploader_client.mjs")]) {
      try { fs.unlinkSync(file) } catch {}
    }
    try { fs.rmdirSync(ownerDirectory(insightDir)) } catch {}
  }
  const qoderSpoolRoot = path.resolve(insightDir, "otel_data", "qoder", product)
  const legacySpoolRoot = path.resolve(insightDir, "otel_data", `qoder-${product}`)
  if (options.purge) {
    const insightRoot = path.resolve(insightDir) + path.sep
    for (const root of [qoderSpoolRoot, legacySpoolRoot]) {
      if (root.startsWith(insightRoot)) fs.rmSync(root, { recursive: true, force: true })
    }
  }
  return {
    settingsPath: ownedSettingsPath,
    spoolDir,
    product,
    owner,
    remainingOwners: remainingOwners.map((marker) => marker.owner),
    stoppedUploaderPids,
    tokenUsageEnvironment,
    purged: Boolean(options.purge),
  }
}

function getAgentInsightHome(homeDir = os.homedir()) {
  if (process.env.AGENT_INSIGHT_DATA_DIR) throw new Error('AGENT_INSIGHT_DATA_DIR is no longer supported; use AGENT_INSIGHT_HOME.')
  const root = process.env.AGENT_INSIGHT_HOME || path.join(homeDir, '.agent-insight')
  return path.resolve(root.replace(/^(?:~|\$HOME|\$\{HOME\})(?=[/\\]|$)/, () => homeDir))
}

function parseArgs(args) {
  const command = args[0] || "status"
  const options = {}
  for (const arg of args.slice(1)) {
    if (arg === "--purge") options.purge = true
    else if (arg === "--no-start") options.startUploader = false
    else if (arg === "--from-config") options.fromConfig = true
    else if (arg.startsWith("--") && arg.includes("=")) {
      const [key, ...rest] = arg.slice(2).split("=")
      options[key.replace(/-([a-z])/g, (_, char) => char.toUpperCase())] = rest.join("=")
    }
  }
  return { command, options }
}

function main() {
  const { command, options } = parseArgs(process.argv.slice(2))
  if (command === "install") {
    process.stdout.write(`${JSON.stringify(installQoderCollector(options), null, 2)}\n`)
    return
  }
  if (command === "uninstall") {
    process.stdout.write(`${JSON.stringify(uninstallQoderCollector(options), null, 2)}\n`)
    return
  }
  process.stdout.write("Usage: node qoder_setup.mjs install --host=<url> --api-key=<key> [--scope=user|project|local] [--product=cli|desktop|jetbrains] [--owner=<id>] [--no-start]\n")
  process.stdout.write("       node qoder_setup.mjs install --from-config [--scope=user|project|local] [--product=cli|desktop|jetbrains] [--owner=<id>] [--no-start]\n")
  process.stdout.write("       node qoder_setup.mjs uninstall [--scope=user|project|local] [--product=cli|desktop|jetbrains] [--owner=<id>] [--purge]\n")
}

const invokedPath = process.argv[1]
  ? pathToFileURL(fs.realpathSync(path.resolve(process.argv[1]))).href
  : ""
if (import.meta.url === invokedPath) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`agent-insight-qoder-setup: ${error?.message || String(error)}\n`)
    process.exitCode = 1
  }
}
