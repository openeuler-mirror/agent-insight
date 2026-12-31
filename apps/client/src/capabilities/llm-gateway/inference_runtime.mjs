#!/usr/bin/env node
/* Copyright (c) 2026 Huawei Technologies Co., Ltd. Licensed under Apache-2.0. */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const components = ['inference_proxy.mjs', 'inference_config.mjs', 'inference_gateway.mjs']
export const releaseComponents = [...components, 'inference_runtime.mjs', 'model-proxy.sh', 'model-proxy.ps1']
function exists(file) {
  try { fs.lstatSync(file); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}
function regular(file) {
  if (!fs.statSync(file).isFile()) throw new Error(`Inference runtime file is not a regular file: ${file}`)
  return file
}
function inside(parent, child) {
  const relative = path.relative(parent, child)
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}
function versioned(insightDir, manifest) {
  if (!manifest || manifest.version !== 1 || typeof manifest.release !== 'string'
      || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(manifest.release)
      || typeof manifest.nodePath !== 'string' || !path.isAbsolute(manifest.nodePath)) {
    throw new Error('Invalid inference runtime manifest; reinstall the inference runtime')
  }
  const home = fs.realpathSync(insightDir)
  const versions = fs.realpathSync(path.join(home, 'inference-versions'))
  const directory = fs.realpathSync(path.join(versions, manifest.release))
  if (!inside(home, versions) || !inside(versions, directory)) throw new Error('Inference runtime release escapes its version directory')
  for (const component of components) {
    const file = fs.realpathSync(path.join(directory, component))
    if (!inside(directory, file)) throw new Error('Inference runtime component escapes its release directory')
    regular(file)
  }
  const nodePath = regular(manifest.nodePath)
  return { source: 'manifest', release: manifest.release, directory, entryPath: path.join(directory, 'inference_proxy.mjs'), nodePath }
}

export function resolveInferenceRuntime(insightDir, options = {}) {
  const home = path.resolve(insightDir)
  const manifestFile = path.join(home, 'inference-runtime.json')
  if (exists(manifestFile)) {
    if (fs.lstatSync(manifestFile).isSymbolicLink()) throw new Error('Inference runtime manifest must be a regular file')
    let manifest
    try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8').replace(/^\uFEFF/, '')) }
    catch { throw new Error('Invalid inference runtime manifest; reinstall the inference runtime') }
    return versioned(home, manifest)
  }
  const directory = path.join(home, 'inference-runtime')
  for (const component of components) regular(path.join(directory, component))
  let nodePath
  try { nodePath = fs.readFileSync(path.join(directory, 'node-path'), 'utf8').trim() }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (!nodePath || !path.isAbsolute(nodePath) || !exists(nodePath) || !fs.statSync(nodePath).isFile()) {
    nodePath = options.fallbackNodePath || process.execPath
  }
  regular(nodePath)
  return { source: 'legacy', directory, entryPath: path.join(directory, 'inference_proxy.mjs'), nodePath }
}

export function publishInferenceRuntime(insightDir, { release, nodePath }) {
  const home = path.resolve(insightDir)
  const manifest = { version: 1, release, nodePath }
  const resolved = versioned(home, manifest)
  const destination = path.join(home, 'inference-runtime.json')
  if (exists(destination) && !fs.lstatSync(destination).isFile()) throw new Error('Inference runtime manifest must be a regular file')
  const temporary = `${destination}.${crypto.randomUUID()}.tmp`
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600)
    try { fs.writeFileSync(fd, JSON.stringify(manifest, null, 2) + '\n'); fs.fsyncSync(fd) }
    finally { fs.closeSync(fd) }
    fs.renameSync(temporary, destination)
  } finally {
    try { fs.unlinkSync(temporary) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return resolved
}

function replaceFile(file, bytes) {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600)
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(temporary, file)
  } finally {
    try { fs.unlinkSync(temporary) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

function validateRelease(directory, manifest) {
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.components) || manifest.components.length !== releaseComponents.length) {
    throw new Error('Invalid inference release metadata')
  }
  const canonical = manifest.components.map((entry, index) => {
    if (entry.name !== releaseComponents[index] || !/^[a-f0-9]{64}$/.test(entry.sha256)
        || !Number.isInteger(entry.bytes) || entry.bytes < 1 || entry.bytes > 2 * 1024 * 1024) throw new Error('Invalid inference component metadata')
    const file = path.join(directory, entry.name)
    if (fs.lstatSync(file).isSymbolicLink() || !inside(fs.realpathSync(directory), fs.realpathSync(file))) throw new Error('Inference component is outside staging')
    const bytes = fs.readFileSync(file)
    if (bytes.length !== entry.bytes || hashBytes(bytes) !== entry.sha256) throw new Error(`Inference component checksum mismatch: ${entry.name}`)
    return { name: entry.name, sha256: entry.sha256, bytes: entry.bytes }
  })
  if (manifest.release !== `release-${hashBytes(JSON.stringify(canonical)).slice(0, 24)}`) throw new Error('Inference release identity mismatch')
}
const hashBytes = value => crypto.createHash('sha256').update(value).digest('hex')

export function installPreparedInferenceRuntime(insightDir, stagingDir, manifest, { nodePath = process.execPath, agents = ['opencode'] } = {}) {
  const home = fs.realpathSync(insightDir)
  const versions = fs.realpathSync(path.join(home, 'inference-versions'))
  const stage = fs.realpathSync(stagingDir)
  if (!inside(home, versions) || !inside(versions, stage) || path.dirname(stage) !== versions
      || !/^\.staging-[a-f0-9]{32}$/.test(path.basename(stage)) || fs.lstatSync(stagingDir).isSymbolicLink()) throw new Error('Invalid inference staging directory')
  if (!agents.length || agents.some(agent => !['opencode', 'qoder'].includes(agent))) throw new Error('Unsupported inference Agent selection')
  validateRelease(stage, manifest)
  for (const component of releaseComponents.filter(name => name.endsWith('.mjs'))) {
    const check = spawnSync(nodePath, ['--check', path.join(stage, component)], { timeout: 10000, windowsHide: true, stdio: 'ignore' })
    if (check.status !== 0) throw new Error(`Invalid inference component syntax: ${component}`)
  }
  if (process.platform !== 'win32') {
    const check = spawnSync('sh', ['-n', path.join(stage, 'model-proxy.sh')], { timeout: 10000, stdio: 'ignore' })
    if (check.status !== 0) throw new Error('Invalid shell entry syntax')
  } else {
    const encodedFile = Buffer.from(path.join(stage, 'model-proxy.ps1'), 'utf8').toString('base64')
    const command = `$e=$null;$t=$null;[System.Management.Automation.Language.Parser]::ParseFile([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedFile}')),[ref]$t,[ref]$e)|Out-Null;if($e.Count){exit 1}`
    const check = spawnSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { timeout: 10000, windowsHide: true, stdio: 'ignore' })
    if (check.status !== 0) throw new Error('Invalid PowerShell entry syntax')
  }
  const lock = path.join(home, 'inference-install.lock')
  const owner = `${process.pid}:${crypto.randomUUID()}`
  const lockFd = fs.openSync(lock, 'wx', 0o600)
  try { fs.writeFileSync(lockFd, owner) }
  catch (error) { fs.closeSync(lockFd); fs.unlinkSync(lock); throw error }
  const changed = []
  try {
    const launcher = process.platform === 'win32' ? 'model-proxy.ps1' : 'model-proxy.sh'
    const stable = ['inference_runtime.mjs', launcher].map(name => {
      const file = path.join(home, name)
      const info = exists(file) ? fs.lstatSync(file) : undefined
      let legacyLink
      if (info && !info.isFile()) {
        if (name !== 'model-proxy.sh' || !info.isSymbolicLink() ||
            fs.realpathSync(file) !== fs.realpathSync(path.join(home, 'inference-runtime', name))) {
          throw new Error(`Runtime entry must be a regular file: ${name}`)
        }
        legacyLink = fs.readlinkSync(file)
      }
      return { file, before: info?.isFile() ? fs.readFileSync(file) : null, legacyLink, next: fs.readFileSync(path.join(stage, name)) }
    })
    // Preparing a fresh isolated home cannot restart an already-enabled user's daemon.
    const prepareHome = path.join(stage, `.prepare-${crypto.randomUUID()}`)
    fs.mkdirSync(prepareHome)
    try {
      const prepared = spawnSync(nodePath, [path.join(stage, 'inference_proxy.mjs'), 'prepare', prepareHome, agents.join(',')], {
        env: { ...process.env, HOME: prepareHome, AGENT_INSIGHT_HOME: prepareHome, AGENT_INSIGHT_API_KEY: '' },
        timeout: 15000, windowsHide: true, encoding: 'utf8',
      })
      if (prepared.status !== 0) throw new Error('Inference runtime preparation failed')
      const result = JSON.parse(prepared.stdout)
      if (result.prepared !== true || result.enabled !== false) throw new Error('Inference runtime preparation was not isolated')
    } finally {
      if (!inside(stage, fs.realpathSync(prepareHome)) || fs.lstatSync(prepareHome).isSymbolicLink()) throw new Error('Unsafe preparation cleanup path')
      fs.rmSync(prepareHome, { recursive: true, force: true })
    }
    const target = path.join(versions, manifest.release)
    if (exists(target)) {
      if (fs.lstatSync(target).isSymbolicLink()) throw new Error('Release directory must not be a link')
      validateRelease(target, manifest)
    } else fs.renameSync(stage, target)
    for (const entry of stable) {
      replaceFile(entry.file, entry.next)
      changed.push(entry)
    }
    publishInferenceRuntime(home, { release: manifest.release, nodePath })
    return { prepared: true, release: manifest.release, directory: target, modelConfigurationChanged: false }
  } catch (error) {
    const failures = []
    for (const entry of changed.reverse()) {
      try {
        if (!fs.readFileSync(entry.file).equals(entry.next)) throw new Error('Runtime entry changed concurrently')
        if (entry.before === null) {
          fs.unlinkSync(entry.file)
          if (entry.legacyLink) fs.symlinkSync(entry.legacyLink, entry.file)
        } else replaceFile(entry.file, entry.before)
      } catch (rollback) { failures.push(rollback.message) }
    }
    if (failures.length) throw new Error(`${error.message}; runtime entry rollback failed: ${failures.join('; ')}`)
    throw error
  } finally {
    fs.closeSync(lockFd)
    if (fs.readFileSync(lock, 'utf8') === owner) fs.unlinkSync(lock)
  }
}

let isMain = false
try { isMain = Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) } catch {}
if (isMain) {
  try {
    const [command, insightDir, ...inputArgs] = process.argv.slice(2)
    if (!insightDir || !['resolve', 'run', 'run-encoded', 'install-prepared'].includes(command)) throw new Error('Usage: inference_runtime.mjs resolve|run|run-encoded|install-prepared <insight-directory> [arguments]')
    if (command === 'install-prepared') {
      if (inputArgs.length !== 2) throw new Error('Expected release metadata and Agent selection')
      const manifest = JSON.parse(fs.readFileSync(inputArgs[0], 'utf8').replace(/^\uFEFF/, ''))
      process.stdout.write(JSON.stringify(installPreparedInferenceRuntime(insightDir, path.dirname(inputArgs[0]), manifest, { agents: inputArgs[1].split(',') })) + '\n')
    } else {
      let args = inputArgs
      if (command === 'run-encoded') {
        if (inputArgs.length !== 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(inputArgs[0])) throw new Error('Invalid encoded inference arguments')
        args = JSON.parse(Buffer.from(inputArgs[0], 'base64').toString('utf8'))
        if (!Array.isArray(args) || !args.every(value => typeof value === 'string')) throw new Error('Encoded inference arguments must be an array of strings')
      }
      const runtime = resolveInferenceRuntime(insightDir)
      if (command === 'resolve') process.stdout.write(JSON.stringify(runtime) + '\n')
      else {
        if (!['prepare', 'configure', 'configure-global', 'install', 'sync', 'status'].includes(args[0])) throw new Error('Unsupported inference proxy command')
        const compatible = nodePath => spawnSync(nodePath, ['-e', 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'], { timeout: 3000, windowsHide: true, stdio: 'ignore' }).status === 0
        let nodePath = runtime.nodePath
        if (!compatible(nodePath)) {
          if (runtime.source === 'legacy' && compatible(process.execPath)) nodePath = process.execPath
          else throw new Error('Selected inference runtime requires an available Node.js 20 or later; reinstall the runtime')
        }
        const result = spawnSync(nodePath, [runtime.entryPath, args[0], insightDir, ...args.slice(1)], { stdio: 'inherit', windowsHide: true })
        if (result.error) throw result.error
        process.exitCode = result.status ?? 1
      }
    }
  } catch (error) { process.stderr.write(`Inference runtime: ${error.message}\n`); process.exitCode = 1 }
}
